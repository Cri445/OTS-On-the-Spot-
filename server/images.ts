import { randomBytes } from 'node:crypto';
import { HttpError, iso, nowIso, type Ctx } from './util';

// Profile pictures and venue photos. They live in the database next to everything
// else, so there is one file to back up and no upload folder to protect.

export type ImageKind = 'avatar' | 'venue';

/** What members may upload. */
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
/** What the app's own drawings for the sample content are stored as. Never accepted from an upload. */
export const DRAWING_TYPE = 'image/svg+xml';
/** The app shrinks a photo to 1600 pixels before sending it, which comes to a fraction of this. */
export const MAX_BYTES: Record<ImageKind, number> = { avatar: 1_000_000, venue: 1_500_000 };
/**
 * A venue photo is stored before the activity it is for exists. This is how
 * many of one person's photos may be waiting like that: two full sets of
 * eight. Whatever is still waiting after a day is cleared out (see below).
 */
const MAX_WAITING_PHOTOS = 16;
/** All the venue photos of one person together: some 150 photos the size the app sends. */
const MAX_PHOTO_BYTES_PER_PERSON = 50_000_000;

/** Work out the real type from the file's first bytes — never trust the declared one. */
export function sniffImage(b: Uint8Array): string | null {
  const starts = (sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}

export const imageUrl = (id: string | null | undefined): string | null => (id ? `/api/images/${id}` : null);

/** Store an uploaded image and return its id. */
export function saveImage(ctx: Ctx, ownerId: number, kind: ImageKind, body: unknown): string {
  if (!Buffer.isBuffer(body) || body.length === 0) throw new HttpError(415, 'Upload a JPEG, PNG or WebP image.', 'bad_image');
  if (body.length > MAX_BYTES[kind]) throw new HttpError(413, 'That image is too large.', 'too_large');
  const mime = sniffImage(body);
  if (!mime) throw new HttpError(415, 'Upload a JPEG, PNG or WebP image.', 'bad_image');
  // Accounts are free, and pictures sit in the same file as everything else: without these two limits one
  // account could fill the disk. A profile picture needs neither, there is only ever one (see setAvatar).
  if (kind === 'venue') {
    const waiting = ctx.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM images WHERE owner_id = ? AND kind = 'venue'
         AND id NOT IN (SELECT p.value FROM activities a, json_each(a.photos) p WHERE a.host_id = ?)`,
      ownerId, ownerId,
    )!.n;
    if (waiting >= MAX_WAITING_PHOTOS) {
      throw new HttpError(409, "You have added a lot of photos that aren't on an activity yet. Publish the activity they are for, or try again tomorrow.", 'too_many');
    }
    const stored = ctx.db.get<{ n: number }>(`SELECT COALESCE(SUM(LENGTH(bytes)), 0) AS n FROM images WHERE owner_id = ? AND kind = 'venue'`, ownerId)!.n;
    if (stored + body.length > MAX_PHOTO_BYTES_PER_PERSON) throw new HttpError(409, 'You have reached the photo limit. Remove some photos first.', 'too_many');
  }
  const id = randomBytes(16).toString('hex');
  ctx.db.run('INSERT INTO images (id, owner_id, kind, mime, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, ownerId, kind, mime, body, nowIso(ctx));
  return id;
}

/**
 * Store a picture that comes with the app (for a sample venue or person) and
 * return its id: a drawing, given as SVG text, or a photograph, given as bytes.
 * This is the only way an SVG gets into the table: an SVG from a stranger can
 * carry script, so uploads stay limited to the photo formats. Saving the same
 * picture for the same person again reuses the stored one, so sample content
 * can be put on the map any number of times without piling up copies.
 */
export function saveSeedImage(ctx: Ctx, ownerId: number, kind: ImageKind, picture: string | Uint8Array): string {
  const drawing = typeof picture === 'string';
  const bytes = drawing ? new TextEncoder().encode(picture) : picture;
  const mime = drawing ? DRAWING_TYPE : sniffImage(bytes);
  if (!mime) throw new Error('A sample photograph has to be a JPEG, PNG or WebP image.');
  const stored = ctx.db.get<{ id: string }>('SELECT id FROM images WHERE owner_id = ? AND kind = ? AND mime = ? AND bytes = ?', ownerId, kind, mime, bytes);
  if (stored) return stored.id;
  const id = randomBytes(16).toString('hex');
  ctx.db.run('INSERT INTO images (id, owner_id, kind, mime, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, ownerId, kind, mime, bytes, nowIso(ctx));
  return id;
}

export function loadImage(ctx: Ctx, id: string): { mime: string; bytes: Uint8Array } | undefined {
  if (!/^[0-9a-f]{32}$/.test(id)) return undefined;
  return ctx.db.get<{ mime: string; bytes: Uint8Array }>('SELECT mime, bytes FROM images WHERE id = ?', id);
}

/**
 * Make this picture (or none) the person's profile picture, and delete every
 * other one they uploaded: not just the one their profile showed a moment ago,
 * which two uploads arriving together would each take for the same picture and
 * leave the rest behind. The app's own drawings stay in the table; a demo
 * persona is given hers back.
 */
export function setAvatar(ctx: Ctx, userId: number, id: string | null): void {
  ctx.db.tx(() => {
    ctx.db.run('UPDATE users SET avatar_image = ? WHERE id = ?', id, userId);
    ctx.db.run(`DELETE FROM images WHERE owner_id = ? AND kind = 'avatar' AND id IS NOT ? AND mime <> ?`, userId, id, DRAWING_TYPE);
  });
}

/**
 * Make sure every photo being added is a venue photo this person uploaded.
 * Photos the activity already shows (`alreadyOn`) need no second check: they
 * may be kept, dropped or put in a new order. Returns the list without duplicates.
 */
export function checkVenuePhotos(ctx: Ctx, ownerId: number, ids: string[], alreadyOn: string[] = []): string[] {
  const unique = [...new Set(ids)];
  for (const id of unique) {
    if (alreadyOn.includes(id)) continue;
    const ok = ctx.db.get(`SELECT 1 FROM images WHERE id = ? AND owner_id = ? AND kind = 'venue'`, id, ownerId);
    if (!ok) throw new HttpError(400, 'One of the photos could not be found. Upload it again.', 'validation');
  }
  return unique;
}

/** Venue photos that were uploaded but never attached to an activity (or later removed from one) are deleted after a day. */
export function sweepOrphanImages(ctx: Ctx): void {
  const cutoff = iso(new Date(ctx.now().getTime() - 86_400_000));
  ctx.db.run(
    `DELETE FROM images WHERE kind = 'venue' AND created_at < ?
       AND NOT EXISTS (SELECT 1 FROM activities a, json_each(a.photos) p WHERE p.value = images.id)`,
    cutoff,
  );
}

/**
 * Put text on the clipboard, and say whether that worked. Browsers refuse in
 * more places than one would think: a page that is not in front, a frame
 * without the permission, a site on plain http.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

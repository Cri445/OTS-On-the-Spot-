// Shapes of the JSON the API sends to the web app.
import type { CategoryId, TagId, VibeId } from './catalog';

export type Security = 'open' | 'verified';
export type GroupStatus = 'open' | 'holding' | 'confirmed' | 'cancelled';
export type PayMode = 'split' | 'leader';

export interface PublicUser {
  id: number;
  displayName: string;
  avatarColor: string;
  /** Their profile picture, if they have uploaded one. */
  avatarUrl: string | null;
  verified: boolean;
}

export interface Me extends PublicUser {
  email: string;
  bio: string;
  legalName: string | null;
  isAdmin: boolean;
  twoFactorEnabled: boolean;
}

/** What anyone can see about a member. */
export interface PublicProfile {
  user: PublicUser;
  bio: string;
  memberSince: string;
  activities: ActivitySummary[];
}

export interface Photo {
  id: string;
  url: string;
}

export interface PaymentMethodOption {
  id: string;
  label: string;
  hint: string;
}

/** A stretch of the map, by its edges in degrees. */
export interface MapArea {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** A place the demo map can jump to; sample activities are waiting there. */
export interface DemoCity {
  id: string;
  name: string;
  lat: number;
  lng: number;
  /** The stretch of map that holds every sample activity of the city, so a jump there can show them all. */
  area?: MapArea;
}

export type DemoPersonaId = 'you' | 'host' | 'friend' | 'friend2' | 'teen';

/** A ready-made person a visitor of the demo can become with one tap, to see the app from their side. */
export interface DemoPersona {
  id: DemoPersonaId;
  name: string;
  /** One short line: what this person is good for trying out. */
  blurb: string;
  avatarUrl: string | null;
}

export interface AppConfig {
  demoMode: boolean;
  /** Which parts only pretend: no money moves, no document is checked. True for the built-in stand-ins, with or without demo mode. */
  simulated: { payments: boolean; identity: boolean };
  /**
   * The currency the amounts in this answer are in: the listing fees and the price limits. Every activity
   * is priced in the currency of the country its pin is in; this one is used where no country is found.
   */
  currency: string;
  commissionBps: number;
  /** In `currency`. What a listing costs in another currency goes by the table in shared/money.ts. */
  listingFeeCents: { standard: number; featured: number };
  refundCutoffMinutes: number;
  groupHoldMinutes: number;
  maxGroupSize: number;
  minPriceCents: number;
  maxPriceCents: number;
  minAccountAge: number;
  mapCenter: { lat: number; lng: number; zoom: number };
  tileUrl: string;
  tileAttribution: string;
  geocoderUrl: string;
  paymentMethods: PaymentMethodOption[];
  /** Cities with sample activities. Empty outside demo mode. */
  demoCities: DemoCity[];
  /** People a visitor can log in as through POST /api/demo/login-as. Empty outside demo mode. */
  demoPersonas: DemoPersona[];
}

export interface ActivitySummary {
  id: number;
  title: string;
  category: CategoryId;
  vibe: VibeId;
  tags: TagId[];
  lat: number;
  lng: number;
  /** True when the host hides the exact spot and this viewer hasn't joined yet. */
  approximate: boolean;
  address: string | null;
  startsAt: string;
  endsAt: string;
  capacity: number;
  spotsLeft: number;
  /** In the smallest unit of `currency`. */
  priceCents: number;
  /** ISO 4217 code of the money this activity is priced, paid and paid out in: that of the country its pin is in. */
  currency: string;
  /** The country the pin lies in by the server's own outlines, as its ISO 3166 two-letter code. Null out at sea. */
  country: string | null;
  /**
   * The clock of the place at the start, in minutes east of UTC. Where it is not the reader's own clock, the
   * times of the activity are written on this one and marked as the time there. Null where the clock that was
   * written down with the activity cannot be the one kept at its pin (it was posted from far away, or before
   * clocks were kept): then nothing is known, and its times are written on the reader's clock as they always were.
   */
  utcOffsetMinutes: number | null;
  security: Security;
  /** Guests must be at least this old on the day, checked against their verified ID. */
  minAge: number | null;
  featured: boolean;
  status: 'active' | 'cancelled';
  /** The first venue photo, if the host has added any. */
  coverUrl: string | null;
  host: PublicUser;
}

export interface TicketDTO {
  id: number;
  code: string;
  status: 'active' | 'cancelled';
  priceCents: number;
  /** The currency the ticket was paid in. */
  currency: string;
  checkedInAt: string | null;
  createdAt: string;
  groupCode: string | null;
  refundable: boolean;
  activity: ActivitySummary;
}

export interface ActivityDetail extends ActivitySummary {
  description: string;
  hideExact: boolean;
  goingCount: number;
  /** Names are only shared with the host and with people who are going. */
  going: { displayName: string; avatarColor: string; avatarUrl: string | null }[] | null;
  photos: Photo[];
  refundableUntil: string;
  viewer: {
    isHost: boolean;
    /** Verified, but not old enough for this activity's age limit. */
    tooYoung: boolean;
    ticket: TicketDTO | null;
    group: { code: string; status: GroupStatus; size: number } | null;
  };
}

export interface GroupMemberDTO {
  user: PublicUser;
  isLeader: boolean;
  paid: boolean;
  issues: string[];
}

export interface GroupDTO {
  code: string;
  status: GroupStatus;
  payMode: PayMode | null;
  holdExpiresAt: string | null;
  activity: ActivitySummary;
  members: GroupMemberDTO[];
  /** Reasons the leader can't lock the spots in yet. Empty means ready. */
  blockers: string[];
  shareCents: number;
  totalCents: number;
  /** The currency of the share and the total: the activity's. */
  currency: string;
  viewer: { isMember: boolean; isLeader: boolean; paid: boolean };
}

export interface GroupListItem {
  code: string;
  status: GroupStatus;
  size: number;
  isLeader: boolean;
  activity: ActivitySummary;
}

export interface Attendee {
  ticketId: number;
  code: string;
  displayName: string;
  avatarColor: string;
  avatarUrl: string | null;
  verified: boolean;
  /** Only present when the activity requires verified ID. */
  legalName: string | null;
  groupCode: string | null;
  priceCents: number;
  currency: string;
  checkedInAt: string | null;
  joinedAt: string;
}

export interface HostingItem extends ActivitySummary {
  sold: number;
  checkedIn: number;
  /** Both in the activity's currency. */
  grossCents: number;
  netCents: number;
}

export interface LedgerEntry {
  id: number;
  kind: string;
  amountCents: number;
  currency: string;
  affectsBalance: boolean;
  memo: string;
  activityId: number | null;
  createdAt: string;
}

/** A host's money in one currency. Amounts of different currencies are never added up. */
export interface WalletBalance {
  currency: string;
  availableCents: number;
  pendingCents: number;
  paidOutCents: number;
  earnedCents: number;
}

export interface WalletDTO {
  /**
   * One set of figures for every currency the person has earned in, the one with the latest earning first.
   * Never empty: somebody who has earned nothing yet gets one set of zeros in the app's own currency.
   */
  balances: WalletBalance[];
  entries: LedgerEntry[];
}

/** What the platform has made in one currency. */
export interface AdminMoney {
  currency: string;
  listingFeesCents: number;
  commissionCents: number;
  ticketVolumeCents: number;
  payoutsCents: number;
}

export interface AdminStats {
  /** One set of figures for every currency with revenue, sales or payouts, the one with the latest entry first. Never empty. */
  money: AdminMoney[];
  users: number;
  verifiedUsers: number;
  activities: number;
  upcomingActivities: number;
  ticketsSold: number;
  recent: LedgerEntry[];
}

export interface ActivityInput {
  title: string;
  description: string;
  category: CategoryId;
  vibe: VibeId;
  tags: TagId[];
  lat: number;
  lng: number;
  address: string;
  hideExact: boolean;
  startsAt: string;
  endsAt: string;
  capacity: number;
  /** In the smallest unit of the currency of the country the pin is in. */
  priceCents: number;
  security: Security;
  minAge: number | null;
  /**
   * The country the address search named for the pin, as its two-letter code. A hint only: the server
   * believes it where its own outlines put the pin in or near that country, and works the currency out itself.
   */
  country?: string;
  /**
   * The currency the host's screen showed for the pin. The server never takes a currency from a request;
   * it compares this one with its own and refuses with "currency_changed" when they differ, so that nobody
   * pays a fee or sets a price in other money than they were shown.
   */
  expectedCurrency?: string;
  /** Minutes east of UTC at the place and start time, so ages are counted on the local day. */
  utcOffsetMinutes?: number;
  /** Ids of venue photos; the first is the cover. */
  photos: string[];
}

/** What GET /place answers for a point on the map: the country it lies in and what is charged there. */
export interface PlaceDTO {
  /** ISO 3166 two-letter code. Null on the open sea. */
  country: string | null;
  /** ISO 4217 code of the currency an activity at this point is priced in. */
  currency: string;
  /** What it costs to list an activity here, in that currency. */
  listingFeeCents: { standard: number; featured: number };
  /** The lowest and the highest price a paid activity here can have, in that currency. */
  minPriceCents: number;
  maxPriceCents: number;
}

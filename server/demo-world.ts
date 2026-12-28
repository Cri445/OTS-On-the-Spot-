import type { CategoryId, TagId, VibeId } from '../shared/catalog';
import { zoneMoment, zoneOffsetMinutes } from '../shared/clock';
import { currencyOfCountry, fromUsd } from '../shared/money';
import type { ActivityInput, Security } from '../shared/types';
import { scene, type SceneId } from './art';
import { insertActivity, type ActivityRow } from './activities';
import { insertTicket } from './booking';
import { MAX_UPCOMING_SAMPLES, ensureSampleUser, sampleGuests } from './demo';
import { CONTINENTS, WORLD_CITIES, type ContinentId, type WorldCity } from './demo-world-cities';
import { DRAWING_TYPE, saveSeedImage, sniffImage } from './images';
import { iso, nowIso, type Ctx } from './util';

/*
 * Sample activities all over the world, for demo mode.
 *
 * The four demo cities have their samples at real places that were looked up
 * one by one (demo.ts, demo-places.ts). Everywhere else there is this: a
 * world of made-up activities, generated afresh for every new demo, in cities
 * on every continent people live on. A visitor who zooms out finds something
 * going on wherever they look.
 *
 * Nothing is known about these cities but where their centre is, so nothing
 * is claimed about them:
 *
 *  - a pin is a point within a kilometre of the centre, and its exact spot is
 *    hidden until a guest has joined, so the map shows a rough area only;
 *  - the address line says what it is, a sample meeting point;
 *  - no title or description names a business, a venue, a brand or a real
 *    person. The city's name is only ever used for the place;
 *  - nothing here is about alcohol, and nothing carries the "Drinks" tag:
 *    whether a drink may be served, and from what age, differs too much from
 *    one country to the next for a made-up host to get right. Dance parties
 *    are left out where dancing in mixed company is against the law, and
 *    picnics and the like where it is winter;
 *  - a picture is used only where it shows the activity and not a place: a
 *    game board, a football, a microphone. Where the app has no such
 *    photograph it shows one of its own drawings, and where it has neither,
 *    the cover the app draws for any activity without a photo.
 *
 * The generator (generateWorld) only works out what to put where. It takes
 * its random numbers from whoever calls it: Math.random for a visitor, so
 * every new demo is a different world, and a seeded source in the tests, so
 * the same seed always gives the same world. ensureDemoWorld puts a world on
 * the map and tops it up as its activities end.
 */

/** How many activities the world has when it is new or has just been filled up. */
export const WORLD_SIZE = { least: 150, most: 200 };
/** No pin is further from the centre of its city than this. */
export const PIN_REACH_KM = 1;
/** The cities of the table keep this far from the demo cities, and from wherever the map has been set to open. */
export const CLEAR_OF_DEMO_CITY_KM = 60;
/** The address line of every world activity: what a guest reads after joining. It claims no more than is known. */
export const worldAddress = (city: WorldCity): string => `Sample meeting point near the centre of ${city.name}`;

/** The money a sample activity is priced in: that of the country its city is in. */
export const worldCurrency = (countryCode: string): string => currencyOfCountry(countryCode) ?? 'USD';

/**
 * The price of a sample activity in the money of the country it is in, from
 * what it would cost in US cents: a friendly number from OTS's own table of
 * prices (shared/money.ts), in the smallest unit of that money. Two dollars
 * are 300 yen, two francs, 3,000 naira. Every price of the world passes
 * through here and nowhere else.
 */
export function priceFor(usdCents: number, countryCode: string): number {
  return fromUsd(usdCents, worldCurrency(countryCode));
}

// ---- Random numbers ----------------------------------------------------------

/** A source of random numbers that works like Math.random: from 0 up to, but not including, 1. */
export type Random = () => number;

/** The same numbers every time for the same seed (the mulberry32 generator). */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** A whole number from `from` to `to`, both included. */
const whole = (random: Random, from: number, to: number): number => from + Math.floor(random() * (to - from + 1));
const pick = <T,>(random: Random, list: readonly T[]): T => list[Math.floor(random() * list.length)];

function shuffled<T>(random: Random, list: readonly T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ---- Hosts -------------------------------------------------------------------

/**
 * The sample members who host the world's activities, six to a continent.
 * They host nothing else, which is how a world activity is told from every
 * other one. First names only, and nobody's in particular.
 */
export const WORLD_HOSTS: readonly { name: string; bio: string; continent: ContinentId }[] = [
  { continent: 'AF', name: 'Amara', bio: 'Says every plan is better with ten more people in it.' },
  { continent: 'AF', name: 'Kwame', bio: 'Weekend footballer, weekday optimist. Brings the ball.' },
  { continent: 'AF', name: 'Zainab', bio: 'Cooks for six out of habit, even when two are coming.' },
  { continent: 'AF', name: 'Thabo', bio: 'Will find a reason to put a speaker on a roof.' },
  { continent: 'AF', name: 'Nia', bio: 'Early runs, late dinners, long walks in between.' },
  { continent: 'AF', name: 'Tunde', bio: 'Collects board games and people who argue about the rules.' },
  { continent: 'AS', name: 'Mei', bio: 'Paints badly on purpose and has a lovely time doing it.' },
  { continent: 'AS', name: 'Arjun', bio: 'Knows where the good street food is and will not stop talking about it.' },
  { continent: 'AS', name: 'Yuki', bio: 'Quiet until the karaoke starts.' },
  { continent: 'AS', name: 'Linh', bio: 'Learning a third language by getting everything wrong first.' },
  { continent: 'AS', name: 'Farah', bio: 'Hosts dinners with one rule: nobody leaves hungry.' },
  { continent: 'AS', name: 'Jin', bio: 'Fixes bikes, rides them, talks about them.' },
  { continent: 'EU', name: 'Elsa', bio: 'Picnics in any weather that is not actually a storm.' },
  { continent: 'EU', name: 'Mateo', bio: 'Plays guitar well enough to start a jam, not well enough to end one.' },
  { continent: 'EU', name: 'Freya', bio: 'Keeps a spare yoga mat by the door for whoever turns up.' },
  { continent: 'EU', name: 'Anton', bio: 'Chess in the park, and coffee after losing.' },
  { continent: 'EU', name: 'Clara', bio: 'Believes a film is better outdoors, under a blanket.' },
  { continent: 'EU', name: 'Marek', bio: 'Organises the game, forgets the score.' },
  { continent: 'NA', name: 'Jade', bio: 'Dances first, asks what the song was later.' },
  { continent: 'NA', name: 'Marcus', bio: 'Half court, full effort.' },
  { continent: 'NA', name: 'Camila', bio: 'Bakes on Sundays and gives most of it away.' },
  { continent: 'NA', name: 'Dylan', bio: 'Carries a camera on every walk and stops too often.' },
  { continent: 'NA', name: 'Naomi', bio: 'Runs slowly, talks the whole way.' },
  { continent: 'NA', name: 'Diego', bio: 'Trivia host. The geography round is not his fault.' },
  { continent: 'SA', name: 'Thiago', bio: 'Never met a net he did not want to play over.' },
  { continent: 'SA', name: 'Valentina', bio: 'Teaches dancing to people with two left feet.' },
  { continent: 'SA', name: 'Rafael', bio: 'Brings the projector, the sheet and too much popcorn.' },
  { continent: 'SA', name: 'Luana', bio: 'Sings in a choir and wants you to as well.' },
  { continent: 'SA', name: 'Emilia', bio: 'Swaps books, plants and clothes. Keeps the stories.' },
  { continent: 'SA', name: 'Joaquin', bio: 'Up before the sun, mostly by choice.' },
  { continent: 'OC', name: 'Kiri', bio: 'Knows every quiet lawn in town.' },
  { continent: 'OC', name: 'Jack', bio: 'Has a telescope and opinions about street lights.' },
  { continent: 'OC', name: 'Mia', bio: 'Dog person. The dog is the social one.' },
  { continent: 'OC', name: 'Tane', bio: 'Coaches beginners and remembers being one.' },
  { continent: 'OC', name: 'Ruby', bio: 'Makes zines, mocktails and a mess.' },
  { continent: 'OC', name: 'Leilani', bio: 'Brings the blanket, the fruit and the speaker.' },
];

// ---- What goes on ------------------------------------------------------------

/** Who is let in: anyone, ID-verified guests, or ID-verified guests of an age. */
type Door = 'open' | 'verified' | 16 | 18;

/** The picture of an activity: a photograph that comes with the app (with the drawing of the same name to fall back on), or a drawing. */
type Picture = { photo: SceneId } | { drawing: SceneId };

/** One kind of activity. In a text "{city}" stands for the name of the city it is put in, and "{age}" for the age asked for at the door. */
export interface WorldTemplate {
  id: string;
  title: string;
  description: string;
  category: CategoryId;
  vibe: VibeId;
  tags: TagId[];
  /** The hours of the day it may start at, by the clock of the place. */
  hours: number[];
  /** How long it lasts, in hours. */
  lasts: number;
  /** What it may cost, in US cents. 0 is free. */
  usd: number[];
  spots: number[];
  door: Door;
  /** Needs a mild day or evening outdoors: not put on where it is winter. */
  mild?: boolean;
  picture?: Picture;
}

export const WORLD_TEMPLATES: readonly WorldTemplate[] = [
  // Parties
  {
    id: 'rooftop', title: 'Rooftop party near the centre of {city}',
    description: 'A roof terrace, a speaker and a view over {city}. Music until late, snacks on the table and room to dance once the sun is down. It is a home, so ID-verified guests only, {age} and up, and you get the address once you are in.',
    category: 'party', vibe: 'lively', tags: ['outdoor', 'dancing', 'big-crowd'], hours: [20, 21], lasts: 5, usd: [800, 1000, 1200, 1500], spots: [25, 30, 40], door: 18, mild: true,
    picture: { drawing: 'rooftop-party' },
  },
  {
    id: 'courtyard-dance', title: 'Courtyard dance night in {city}',
    description: 'Two friends behind the decks, one courtyard, music until late. Bring shoes you can dance in. Everyone is on the door list by name, so it is ID-verified guests only and {age} and up; the way in is shared with guests.',
    category: 'party', vibe: 'lively', tags: ['outdoor', 'dancing', 'big-crowd', 'live-music'], hours: [21, 22], lasts: 5, usd: [1000, 1200, 1500], spots: [40, 50, 60], door: 18, mild: true,
    picture: { photo: 'techno-courtyard' },
  },
  {
    id: 'mocktails', title: 'Mocktail evening at mine in {city}',
    description: 'Six recipes, a crate of fruit and a blender that has seen things. Alcohol-free on purpose, loud on purpose. It is my home, so ID-verified guests only.',
    category: 'party', vibe: 'lively', tags: ['indoor', 'alcohol-free', 'small-group', 'dancing'], hours: [19, 20], lasts: 4, usd: [500, 800], spots: [12, 16], door: 'verified',
  },
  {
    id: 'silent-disco', title: 'Silent disco in a park in {city}',
    description: 'Thirty pairs of headphones, three channels and one lawn. Nobody outside hears a thing. Headphones are included; bring a blanket for the breaks.',
    category: 'party', vibe: 'lively', tags: ['outdoor', 'dancing', 'gear-provided', 'alcohol-free'], hours: [19, 20], lasts: 3, usd: [600, 900], spots: [30], door: 'open', mild: true,
  },
  // Sports
  {
    id: 'five-a-side', title: 'Five-a-side football in {city}, two players short',
    description: 'We are two short for a proper game on a public pitch. Bibs and a ball are provided, all levels are welcome and trainers are fine.',
    category: 'sports', vibe: 'active', tags: ['outdoor', 'gear-provided', 'beginner-friendly'], hours: [17, 18, 19], lasts: 1.5, usd: [300, 400, 500], spots: [10], door: 'open',
    picture: { photo: 'football' },
  },
  {
    id: 'morning-run', title: 'Easy 5 km morning run in {city}',
    description: 'Conversational pace on a loop that starts and ends near the centre of {city}, and something warm to drink afterwards. Nobody gets left behind: we go back for the last runner.',
    category: 'sports', vibe: 'active', tags: ['outdoor', 'beginner-friendly', 'alcohol-free'], hours: [6, 7], lasts: 1, usd: [0], spots: [20, 30], door: 'open',
    picture: { drawing: 'run-club' },
  },
  {
    id: 'volleyball', title: 'Volleyball pickup in {city}, rotating teams',
    description: 'The net is up and the ball is pumped. Rotating teams of four: jump in whenever a set ends.',
    category: 'sports', vibe: 'active', tags: ['outdoor', 'beginner-friendly'], hours: [16, 17, 18], lasts: 2, usd: [300, 400], spots: [12], door: 'open', mild: true,
    picture: { photo: 'beach-volleyball' },
  },
  {
    id: 'tennis', title: 'Doubles tennis in {city}: two players wanted',
    description: 'A public court is booked and two of us are warmed up. Intermediate level, friendly, but we do keep score. There are spare rackets in the bag.',
    category: 'sports', vibe: 'active', tags: ['outdoor', 'competitive', 'small-group'], hours: [8, 9, 17, 18], lasts: 1.5, usd: [400, 600], spots: [2], door: 'open', mild: true,
    picture: { photo: 'tennis' },
  },
  {
    id: 'bouldering', title: 'Bouldering for beginners in {city}',
    description: 'I show you the basics on an indoor wall, you fall off a lot, and it is great. Shoes and chalk are included in the price.',
    category: 'sports', vibe: 'active', tags: ['indoor', 'beginner-friendly', 'gear-provided'], hours: [18, 19], lasts: 2, usd: [1200, 1400], spots: [6, 8], door: 'open',
    picture: { photo: 'bouldering' },
  },
  {
    id: 'basketball', title: 'Pickup basketball in {city}, half court',
    description: 'Three against three on a public court, and the winners stay on. Bring water; I bring the ball and a pump.',
    category: 'sports', vibe: 'active', tags: ['outdoor', 'competitive'], hours: [17, 18, 19], lasts: 2, usd: [0], spots: [9], door: 'open', mild: true,
  },
  {
    id: 'table-tennis', title: 'Table tennis round robin in {city}',
    description: 'Two outdoor tables in a park, a bag of bats and more balls than we can lose. Everyone plays everyone, in short sets.',
    category: 'sports', vibe: 'active', tags: ['outdoor', 'competitive', 'gear-provided', 'beginner-friendly'], hours: [16, 17, 18], lasts: 2, usd: [200, 300], spots: [8], door: 'open', mild: true,
  },
  {
    id: 'bike-ride', title: 'Sunday-pace bike ride around {city}',
    description: 'An easy 20 km on quiet roads, with one stop for a snack. Bring your own bike and a helmet; I carry a pump and a spare tube.',
    category: 'sports', vibe: 'active', tags: ['outdoor', 'byo', 'beginner-friendly'], hours: [8, 9, 16], lasts: 2, usd: [300, 400], spots: [12], door: 'open', mild: true,
  },
  {
    id: 'badminton', title: 'Badminton doubles in {city}, all levels',
    description: 'A hall with four courts for two hours. Rackets and shuttles are here; we mix the pairs after every game.',
    category: 'sports', vibe: 'active', tags: ['indoor', 'gear-provided', 'beginner-friendly'], hours: [18, 19, 20], lasts: 2, usd: [400, 600], spots: [8, 12], door: 'open',
  },
  // Outdoors
  {
    id: 'yoga', title: 'Slow yoga in a park in {city}',
    description: 'An hour of gentle stretching under the trees, for all levels. Bring a mat or a towel; I have three spare. Tea from the flask afterwards.',
    category: 'outdoors', vibe: 'calm', tags: ['outdoor', 'beginner-friendly', 'alcohol-free', 'byo'], hours: [7, 8, 18], lasts: 1, usd: [400, 500, 600], spots: [12, 16], door: 'open', mild: true,
    picture: { drawing: 'yoga-park' },
  },
  {
    id: 'picnic', title: 'Big-blanket picnic in {city}',
    description: 'Blankets, a speaker and far too much fruit. Bring a snack to share, and a friend if you like.',
    category: 'outdoors', vibe: 'calm', tags: ['outdoor', 'byo'], hours: [12, 13, 17], lasts: 3, usd: [0], spots: [15, 20], door: 'open', mild: true,
    picture: { drawing: 'picnic' },
  },
  {
    id: 'morning-walk', title: 'Slow morning walk through {city}',
    description: 'About six kilometres at an easy pace through the centre of {city} and its green corners, with a stop for something to drink. Dogs on a lead are welcome.',
    category: 'outdoors', vibe: 'calm', tags: ['outdoor', 'beginner-friendly', 'pet-friendly', 'alcohol-free'], hours: [7, 8, 9], lasts: 2, usd: [0], spots: [15], door: 'open',
  },
  {
    id: 'stargazing', title: 'Stargazing with a telescope in {city}',
    description: 'One telescope, two pairs of binoculars and a list of what is up tonight. We meet in a park, away from the brightest lights. Bring something warm.',
    category: 'outdoors', vibe: 'calm', tags: ['outdoor', 'beginner-friendly', 'small-group', 'gear-provided'], hours: [20, 21], lasts: 2, usd: [300, 500], spots: [10], door: 'open',
  },
  // Games
  {
    id: 'board-games', title: 'Board games night in {city}',
    description: 'A shelf of strategy games, a stack of card games and room at the table. We explain the rules as we go. Tea and snacks are on the table.',
    category: 'games', vibe: 'calm', tags: ['indoor', 'small-group', 'beginner-friendly', 'alcohol-free'], hours: [18, 19], lasts: 3, usd: [300, 400], spots: [6, 8], door: 'open',
    picture: { photo: 'board-games' },
  },
  {
    id: 'bowling', title: 'Easy-going bowling night in {city}',
    description: 'Two lanes are reserved and the shoes are included. Nobody here is good at this, which is the whole point.',
    category: 'games', vibe: 'calm', tags: ['indoor', 'beginner-friendly', 'gear-provided'], hours: [19, 20], lasts: 2, usd: [800, 900], spots: [8], door: 'open',
    picture: { photo: 'bowling' },
  },
  {
    id: 'chess', title: 'Chess in a park in {city}, all levels',
    description: 'Six boards, two clocks and a flask of tea. Play a quick game or a slow one; beginners get a head start.',
    category: 'games', vibe: 'calm', tags: ['outdoor', 'beginner-friendly', 'alcohol-free'], hours: [10, 11, 16, 17], lasts: 2, usd: [0], spots: [12], door: 'open', mild: true,
  },
  {
    id: 'trivia', title: 'Trivia night at mine in {city}',
    description: 'Six rounds, teams of three, and a prize that is mostly a joke. We know sport and music and nothing about geography. It is my living room, so ID-verified guests only.',
    category: 'games', vibe: 'lively', tags: ['indoor', 'competitive', 'small-group'], hours: [19, 20], lasts: 2.5, usd: [300, 400], spots: [9], door: 'verified',
  },
  // Food
  {
    id: 'pasta', title: 'Fresh pasta from scratch, at mine in {city}',
    description: 'We roll, cut and eat fresh pasta together in my kitchen. Aprons are provided. It is a small table in my own home, so ID-verified guests only.',
    category: 'food', vibe: 'calm', tags: ['indoor', 'food-included', 'small-group'], hours: [18, 19], lasts: 3, usd: [1500, 1800, 2000], spots: [6], door: 'verified',
    picture: { photo: 'pasta-dinner' },
  },
  {
    id: 'street-food', title: 'Street-food walk in {city}: five stops, five bites',
    description: 'I have tried every stall near the centre of {city}, so you do not have to guess. One tasting at every stop is included. Come hungry.',
    category: 'food', vibe: 'lively', tags: ['outdoor', 'food-included', 'small-group'], hours: [12, 13, 18, 19], lasts: 2, usd: [1200, 1500], spots: [8, 10], door: 'open',
    picture: { drawing: 'street-food' },
  },
  {
    id: 'potluck', title: 'Potluck brunch in {city}: bring a dish',
    description: 'Everyone brings one dish; I bring the table, the plates and the coffee. Tell me what you are making, so we do not end up with six salads. It is my home, so ID-verified guests only.',
    category: 'food', vibe: 'calm', tags: ['indoor', 'byo', 'small-group'], hours: [10, 11], lasts: 2.5, usd: [0], spots: [8, 10], door: 'verified',
  },
  // Music
  {
    id: 'karaoke', title: 'Karaoke night in {city}: bring your worst voice',
    description: 'A private room for twenty and a song book as thick as a brick. Duets are strongly encouraged. It is {age} and up, checked by ID.',
    category: 'music', vibe: 'lively', tags: ['indoor', 'big-crowd'], hours: [20, 21], lasts: 3, usd: [600, 800], spots: [20, 25], door: 16,
    picture: { photo: 'karaoke' },
  },
  {
    id: 'jam', title: 'Jam session in {city}: bring an instrument',
    description: 'A drum kit and two amps are set up in a rehearsal room. Blues, funk, whatever happens. Listeners are welcome too.',
    category: 'music', vibe: 'lively', tags: ['indoor', 'live-music', 'byo'], hours: [19, 20], lasts: 3, usd: [300, 500], spots: [10], door: 'open',
    picture: { drawing: 'jam-session' },
  },
  {
    id: 'living-room-concert', title: 'Living-room concert in {city}: two acoustic sets',
    description: 'Two local songwriters, forty minutes each, in a living room with good chairs and bad lighting. It is a home, so ID-verified guests only.',
    category: 'music', vibe: 'calm', tags: ['indoor', 'live-music', 'small-group'], hours: [19, 20], lasts: 2.5, usd: [1000, 1200], spots: [20], door: 'verified',
  },
  {
    id: 'choir', title: 'Open choir evening in {city}, no audition',
    description: 'We learn one song in three parts in two hours. No sheet music is needed and nobody has to sing alone.',
    category: 'music', vibe: 'calm', tags: ['indoor', 'beginner-friendly', 'alcohol-free'], hours: [18, 19], lasts: 2, usd: [300, 400], spots: [25], door: 'open',
  },
  {
    id: 'partner-dance', title: 'Partner dancing for two left feet in {city}',
    description: 'An hour of basic steps, then an hour of trying them to music. Come alone or with someone: we swap partners all evening.',
    category: 'music', vibe: 'lively', tags: ['indoor', 'dancing', 'beginner-friendly'], hours: [19, 20], lasts: 2, usd: [500, 800], spots: [20], door: 'open',
  },
  // Arts and culture
  {
    id: 'paint-along', title: 'Paint-along evening in {city}',
    description: 'Paints, brushes and small canvases are on the table. We all paint the same still life and compare the damage afterwards.',
    category: 'arts', vibe: 'calm', tags: ['indoor', 'beginner-friendly', 'gear-provided', 'small-group'], hours: [18, 19], lasts: 2, usd: [800, 1000], spots: [10, 12], door: 'open',
    picture: { photo: 'life-drawing' },
  },
  {
    id: 'film-night', title: 'Outdoor film night in {city}: bring a blanket',
    description: 'A projector, a big sheet and a film worth watching twice. Popcorn is on the house. Bring a blanket or a folding chair; we start when it gets dark.',
    category: 'arts', vibe: 'calm', tags: ['outdoor', 'byo', 'step-free'], hours: [20, 21], lasts: 2.5, usd: [400, 600], spots: [30], door: 'open', mild: true,
    picture: { drawing: 'cinema-night' },
  },
  {
    id: 'photo-walk', title: 'Photo walk through {city} in the evening light',
    description: 'Phones and cameras are both welcome. We walk for ninety minutes, stop where the light is good and share our best pictures at the end.',
    category: 'arts', vibe: 'calm', tags: ['outdoor', 'beginner-friendly', 'small-group'], hours: [16, 17], lasts: 1.5, usd: [300, 500], spots: [10], door: 'open',
  },
  {
    id: 'open-mic', title: 'Open-mic evening in a courtyard in {city}',
    description: 'Five minutes each: a song, a poem, a story, a joke that may not land. Listeners are as welcome as performers.',
    category: 'arts', vibe: 'lively', tags: ['outdoor', 'live-music'], hours: [19, 20], lasts: 2.5, usd: [300], spots: [30], door: 'open', mild: true,
  },
  {
    id: 'zines', title: 'Zine-making afternoon in {city}',
    description: 'Scissors, glue, a long-arm stapler and a stack of old magazines. You leave with eight pages that are entirely your fault.',
    category: 'arts', vibe: 'calm', tags: ['indoor', 'gear-provided', 'beginner-friendly', 'small-group'], hours: [14, 15], lasts: 2.5, usd: [300, 500], spots: [10], door: 'open',
  },
  // Learning
  {
    id: 'language-exchange', title: 'Language exchange in {city}: English and yours',
    description: 'Half an hour in each language at small tables, with no teachers. Come to practise, stay for the snacks.',
    category: 'learning', vibe: 'calm', tags: ['indoor', 'alcohol-free', 'beginner-friendly'], hours: [18, 19], lasts: 2, usd: [0], spots: [15], door: 'open',
    picture: { drawing: 'language-cafe' },
  },
  {
    id: 'bike-repair', title: 'Bike repair basics in {city}: bring your bike',
    description: 'Punctures, brakes and gears in two hours, on your own bike. Tools and patches are here; bring a spare tube if you have one.',
    category: 'learning', vibe: 'calm', tags: ['outdoor', 'byo', 'gear-provided', 'beginner-friendly', 'small-group'], hours: [10, 11, 17], lasts: 2, usd: [500, 800], spots: [6], door: 'open', mild: true,
  },
  {
    id: 'bread', title: 'Bread-baking morning at mine in {city}',
    description: 'Each of us shapes a loaf, and while they bake we talk about starters. You take your loaf home. It is my kitchen, so ID-verified guests only.',
    category: 'learning', vibe: 'calm', tags: ['indoor', 'food-included', 'small-group', 'beginner-friendly'], hours: [9, 10], lasts: 3, usd: [1200, 1500], spots: [6], door: 'verified',
  },
  {
    id: 'book-swap', title: 'Book swap in {city}: bring one, take one',
    description: 'Bring a book you loved, tell us why in two minutes, and go home with another.',
    category: 'learning', vibe: 'calm', tags: ['indoor', 'small-group', 'alcohol-free', 'byo'], hours: [17, 18], lasts: 2, usd: [0], spots: [12], door: 'open',
  },
  // Something else
  {
    id: 'litter-pick', title: 'Litter pick and lemonade in {city}',
    description: 'An hour of picking litter in a park, then lemonade on the grass. Gloves, bags and grabbers are provided.',
    category: 'other', vibe: 'active', tags: ['outdoor', 'gear-provided', 'alcohol-free', 'beginner-friendly'], hours: [9, 10, 16], lasts: 2, usd: [0], spots: [20], door: 'open', mild: true,
  },
  {
    id: 'dog-walk', title: 'Dog walk meet-up in {city}',
    description: 'Dogs of all sizes, on a lead until we reach the big lawn. No dog? Come anyway.',
    category: 'other', vibe: 'calm', tags: ['outdoor', 'pet-friendly', 'alcohol-free'], hours: [8, 9, 17], lasts: 1.5, usd: [0], spots: [15], door: 'open',
  },
  {
    id: 'clothes-swap', title: 'Clothes swap in {city}: bring five, take five',
    description: 'Bring five pieces you no longer wear, clean and whole, and take five home. What is left goes to charity.',
    category: 'other', vibe: 'calm', tags: ['indoor', 'byo'], hours: [14, 15], lasts: 2, usd: [200, 300], spots: [20], door: 'open',
  },
  {
    id: 'speed-friending', title: 'Speed-friending evening in {city}',
    description: 'Eight rounds of five minutes, with a question card on every table. Nobody is selling anything and nobody is on a date.',
    category: 'other', vibe: 'lively', tags: ['indoor', 'alcohol-free', 'beginner-friendly'], hours: [18, 19], lasts: 2, usd: [300, 500], spots: [20], door: 'open',
  },
];

// ---- Where and when ----------------------------------------------------------

const KM_PER_DEGREE = 111.32;
const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** How far two points are from each other over the surface of the Earth, in km. */
export function kmApart(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const h = Math.sin(radians(b.lat - a.lat) / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(radians(b.lng - a.lng) / 2) ** 2;
  return ((2 * KM_PER_DEGREE * 180) / Math.PI) * Math.asin(Math.sqrt(h));
}

/**
 * How far the clock of a place is ahead of UTC, in minutes, worked out from
 * its longitude alone: the sun moves 15 degrees an hour, so every 15 degrees
 * east is an hour later. That is the time the sun keeps there, rounded to the
 * hour. The clock on the wall can be an hour or two off it (summer time, a
 * country that keeps one time across many degrees), and across the date line
 * it is a day off. It stands in where the clock itself is not known.
 */
export const utcOffsetAt = (lng: number): number => Math.round(lng / 15) * 60 + 0;

/**
 * How far the clock on the wall in a city is ahead of UTC at a moment, in
 * minutes: that of its time zone, summer time included, as the runtime knows
 * it (Intl, in Node and in the browser the demo runs in). A city without a
 * zone, or with one the runtime has not heard of, gets the time of the sun.
 */
export function clockOfCity(city: { lng: number; zone?: string }, at: Date): number {
  return zoneOffsetMinutes(city.zone, at.getTime()) ?? utcOffsetAt(city.lng);
}

/**
 * Whether it is winter in a place: far enough from the equator for winters to
 * be cold, in the cold half of the year there. A rule of thumb from latitude
 * and month, good enough to keep the picnics out of the snow.
 */
export function isWinterAt(place: { lat: number }, when: Date): boolean {
  if (Math.abs(place.lat) < 35) return false;
  const month = when.getUTCMonth() + 1;
  return place.lat > 0 ? month >= 11 || month <= 3 : month >= 5 && month <= 9;
}

/** Activities start on one of this many days, counted from today in the place itself. */
const DAYS_AHEAD = 7;
/** Nothing starts sooner than this after it was put on the map. */
const HEAD_START_MS = 20 * 60_000;

/**
 * When something that starts at `hour` on the `day`th day from today begins,
 * by the clock on the wall in the city and by its calendar. Where summer time
 * begins or ends within the week, the hour is still the hour of that day.
 */
function startAt(now: Date, city: WorldCity, day: number, hour: number, minute: number): Date {
  // What the clock in the city shows now, read as if it were UTC.
  const there = new Date(now.getTime() + clockOfCity(city, now) * 60_000);
  const on = (days: number): number => {
    const wall = Date.UTC(there.getUTCFullYear(), there.getUTCMonth(), there.getUTCDate() + days, hour, minute);
    return zoneMoment(city.zone, wall) ?? wall - utcOffsetAt(city.lng) * 60_000;
  };
  // Today's morning run may be over by now where the city is: that one is tomorrow's.
  const start = on(day);
  return new Date(start < now.getTime() + HEAD_START_MS ? on(day + 1) : start);
}

/**
 * Where the pins of one city go: on a ring around its centre, as far from each
 * other as they can be. The map shows a hidden address up to 350 m from where
 * it is, so two pins need a kilometre between them to never end up on top of
 * each other.
 */
function spotsAround(random: Random, city: WorldCity, count: number): { lat: number; lng: number }[] {
  const turn = random() * 2 * Math.PI;
  return Array.from({ length: count }, (_, k) => {
    const distance = count === 1 ? random() * PIN_REACH_KM : PIN_REACH_KM * (0.75 + 0.25 * random());
    const angle = turn + (k * 2 * Math.PI) / count + (count === 1 ? 0 : radians(10) * (2 * random() - 1));
    const north = distance * Math.cos(angle);
    const east = distance * Math.sin(angle);
    const round = (n: number): number => Math.round(n * 1e5) / 1e5;
    return { lat: round(city.lat + north / KM_PER_DEGREE), lng: round(city.lng + east / (KM_PER_DEGREE * Math.cos(radians(city.lat)))) };
  });
}

// ---- The generator -----------------------------------------------------------

/** One activity of the world, ready to be put on the map. */
export interface WorldActivity {
  city: WorldCity;
  /** The kind of activity it is: the id of its template. */
  template: string;
  /** Who hosts it: a place in WORLD_HOSTS. */
  host: number;
  input: Omit<ActivityInput, 'photos'>;
  featured: boolean;
  /** How many sample guests are going already. */
  going: number;
  /** The picture it gets: the scene of that name, as the photograph that comes with the app or as the app's own drawing. */
  picture: { scene: SceneId; drawn: boolean } | null;
}

export interface WorldOptions {
  random: Random;
  now: Date;
  /** How many activities to make. Left out: a whole new world, of a size between WORLD_SIZE.least and WORLD_SIZE.most. */
  activities?: number;
  /** The cities there are to choose from. Left out: the whole table. */
  cities?: readonly WorldCity[];
  /** The cities that have activities on already. They get no more, and their continents count as that much fuller. */
  inUse?: readonly WorldCity[];
  /** The youngest age an activity may ask for: the youngest age on the platform. */
  youngest?: number;
}

/**
 * Countries where no sample dance party is put on the map: dancing in mixed
 * company is against the law there, as far as known. (Iran.) Everything else
 * on the list of templates is ordinary enough to be made up for any city.
 */
const NO_DANCE_PARTIES: readonly string[] = ['IR'];

/** At most this many sample guests are put on one activity: a few, enough to look lived in. */
const MOST_GOING = 6;
/** This share of the activities has sample guests when it is put on the map. */
const SHARE_WITH_GUESTS = 0.4;
/** One activity in this many is featured. */
const ONE_FEATURED_IN = 25;

/**
 * Which cities get activities. Every pick goes to the continent that has the
 * smallest share of its cities in use, so a new world is spread over the
 * continents the way the table is, with every one of them in it, and a world
 * that is topped up gets its new cities where it has thinned out most.
 */
function pickCities(random: Random, cities: readonly WorldCity[], inUse: readonly WorldCity[], count: number): WorldCity[] {
  const continents = Object.keys(CONTINENTS) as ContinentId[];
  const taken = new Set(inUse.map((city) => city.name));
  const free = new Map(continents.map((id) => [id, shuffled(random, cities.filter((city) => city.continent === id && !taken.has(city.name)))]));
  const size = new Map(continents.map((id) => [id, cities.filter((city) => city.continent === id).length]));
  const used = new Map(continents.map((id) => [id, inUse.filter((city) => city.continent === id).length]));
  const share = (id: ContinentId): number => used.get(id)! / Math.max(1, size.get(id)!);
  const picked: WorldCity[] = [];
  while (picked.length < count) {
    const open = continents.filter((id) => free.get(id)!.length > 0);
    if (open.length === 0) break;
    const next = open.reduce((best, id) => (share(id) < share(best) ? id : best));
    picked.push(free.get(next)!.pop()!);
    used.set(next, used.get(next)! + 1);
  }
  return picked;
}

/** How many activities each of `cities` cities gets: one to three, `total` between them. */
function shareOut(random: Random, total: number, cities: number): number[] {
  // One each, and the rest one at a time to any city that has room for it. With two to a city on average that leaves about as many cities with one as with two or three.
  const counts = new Array<number>(cities).fill(1);
  for (let spare = Math.min(total, 3 * cities) - cities; spare > 0; spare--) {
    counts[pick(random, counts.flatMap((n, at) => (n < 3 ? [at] : [])))]++;
  }
  return counts;
}

/**
 * Make up a world: which activity goes on where, when, for whom and for how
 * much. Nothing is stored and nothing is looked up: the same random numbers
 * and the same moment give the same world.
 */
export function generateWorld({ random, now, activities, cities = WORLD_CITIES, inUse = [], youngest = 16 }: WorldOptions): WorldActivity[] {
  const total = activities ?? whole(random, WORLD_SIZE.least, WORLD_SIZE.most);
  const room = cities.length - inUse.length;
  // Two to a city on average. With few cities left to take, up to three each.
  const cityCount = Math.min(room, Math.max(Math.ceil(total / 3), Math.round(total / 2)));
  if (total <= 0 || cityCount <= 0) return [];
  const where = pickCities(random, cities, inUse, cityCount);
  const counts = shareOut(random, total, where.length);

  // Templates are dealt like cards, so every kind of activity turns up about as often as any other.
  let deck: WorldTemplate[] = [];
  const deal = (fits: (card: WorldTemplate) => boolean): WorldTemplate => {
    if (!deck.some(fits)) deck = [...deck, ...shuffled(random, WORLD_TEMPLATES)];
    return deck.splice(deck.findIndex(fits), 1)[0];
  };

  const world: WorldActivity[] = [];
  where.forEach((city, n) => {
    const hosts = WORLD_HOSTS.flatMap((host, i) => (host.continent === city.continent ? [i] : []));
    // One host to a city: whoever looks at the host's profile finds a handful of activities in two or three places, not thirty all over the world.
    const host = pick(random, hosts);
    const here = new Set<string>();
    const winter = isWinterAt(city, now);
    const fits = (card: WorldTemplate): boolean =>
      !here.has(card.id) && !(card.mild && winter) && !(card.tags.includes('dancing') && NO_DANCE_PARTIES.includes(city.country));
    const spots = spotsAround(random, city, counts[n]);
    for (const spot of spots) {
      const t = deal(fits);
      here.add(t.id);
      const start = startAt(now, city, whole(random, 0, DAYS_AHEAD - 1), pick(random, t.hours), pick(random, [0, 30]));
      const capacity = pick(random, t.spots);
      const fill = random() < SHARE_WITH_GUESTS ? 0.1 + 0.4 * random() : 0;
      const security: Security = t.door === 'open' ? 'open' : 'verified';
      const minAge = typeof t.door === 'number' ? Math.max(t.door, youngest) : null;
      const text = (words: string): string => words.replaceAll('{city}', city.name).replaceAll('{age}', String(minAge));
      world.push({
        city,
        template: t.id,
        host,
        input: {
          title: text(t.title),
          description: text(t.description),
          category: t.category,
          vibe: t.vibe,
          tags: [...t.tags],
          lat: spot.lat,
          lng: spot.lng,
          // The country the city is in, as the address search would name it for a member.
          country: city.country,
          address: worldAddress(city),
          hideExact: true,
          startsAt: iso(start),
          endsAt: iso(new Date(start.getTime() + t.lasts * 3_600_000)),
          capacity,
          priceCents: priceFor(pick(random, t.usd), city.country),
          security,
          minAge,
          // The clock of the city at the start. The app writes the hour on it for whoever looks from elsewhere.
          utcOffsetMinutes: clockOfCity(city, start),
        },
        featured: random() < 1 / ONE_FEATURED_IN,
        // Never sold out before the visitor arrives.
        going: Math.max(0, Math.min(Math.round(capacity * fill), capacity - 1, MOST_GOING)),
        picture: !t.picture ? null : 'photo' in t.picture ? { scene: t.picture.photo, drawn: false } : { scene: t.picture.drawing, drawn: true },
      });
    }
  });
  return world;
}

// ---- Putting a world on the map ------------------------------------------------

/** Sample guests kept without a ticket on every activity, so there is always someone left to bring along as a friend. */
const SPARE_GUESTS = 4;
/** An activity this close to the centre of a city of the table is one of that city's. */
const SAME_CITY_KM = PIN_REACH_KM + 0.5;

/** The world's hosts, made sure of. Their ids, in the order of WORLD_HOSTS. */
function worldHosts(ctx: Ctx): number[] {
  return WORLD_HOSTS.map((host, i) => ensureSampleUser(ctx, { name: host.name, bio: host.bio, verified: true, avatarSeed: 200 + i }, i));
}

/**
 * Stores a picture that comes with the app once, whoever shows it. The four
 * cities keep a copy for every host; with a host for every few cities of the
 * world that would be the same photograph a dozen times over, in a database
 * the browser demo saves whole after every change. So a copy that a sample
 * member keeps already is used again, and what is new is kept by `ownerId`.
 */
function pictureStore(ctx: Ctx, ownerId: number): (picture: string | Uint8Array) => string {
  // Only what sample members keep: a member who happened to upload the same picture may take theirs away again.
  // Type and size are read once for all of them. The pictures themselves are only compared where both match.
  let kept: { id: string; mime: string; size: number }[] | undefined;
  return (picture) => {
    const bytes = typeof picture === 'string' ? new TextEncoder().encode(picture) : picture;
    const mime = typeof picture === 'string' ? DRAWING_TYPE : sniffImage(bytes);
    kept ??= ctx.db.all<{ id: string; mime: string; size: number }>(
      `SELECT i.id, i.mime, LENGTH(i.bytes) AS size FROM images i JOIN users u ON u.id = i.owner_id WHERE u.is_demo = 1 AND i.kind = 'venue' ORDER BY i.created_at, i.id`,
    );
    const same = kept.find((k) => k.mime === mime && k.size === bytes.length && ctx.db.get('SELECT 1 FROM images WHERE id = ? AND bytes = ?', k.id, bytes));
    if (same) return same.id;
    const id = saveSeedImage(ctx, ownerId, 'venue', picture);
    kept.push({ id, mime: mime!, size: bytes.length });
    return id;
  };
}

export interface DemoWorldOptions {
  /** Where the random numbers come from. Left out: Math.random, a different world every time. */
  random?: Random;
}

/**
 * In demo mode: make sure there is a world of sample activities on the map.
 * A new demo gets a whole one. Later calls fill it up again once enough of it
 * is over: new activities for the week ahead, in cities that have none left.
 * Safe to call at any time; it adds nothing while the world is full enough.
 * Returns how many activities it put on the map.
 */
export function ensureDemoWorld(ctx: Ctx, { random = Math.random }: DemoWorldOptions = {}): number {
  if (!ctx.config.demoMode) return 0;
  return ctx.db.tx(() => {
    const hosts = worldHosts(ctx);
    const marks = hosts.map(() => '?').join(', ');
    const on = ctx.db.all<{ lat: number; lng: number }>(`SELECT lat, lng FROM activities WHERE host_id IN (${marks}) AND status = 'active' AND ends_at > ?`, ...hosts, nowIso(ctx));
    if (on.length >= WORLD_SIZE.least) return 0;

    // The world shares the map with the samples of the demo cities and with those a visitor drops: all of them together keep to one limit.
    const samples = ctx.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM activities a JOIN users u ON u.id = a.host_id WHERE u.is_demo = 1 AND a.status = 'active' AND a.ends_at > ?`,
      nowIso(ctx),
    )!.n;
    const wanted = Math.min(whole(random, WORLD_SIZE.least, WORLD_SIZE.most) - on.length, MAX_UPCOMING_SAMPLES - samples);
    if (wanted <= 0) return 0;

    // The table keeps clear of the demo cities. A server can be set to open its map anywhere, and its home samples need the same room.
    const kept = [ctx.config.mapCenter, ...ctx.config.demoCities];
    const cities = WORLD_CITIES.filter((city) => kept.every((place) => kmApart(city, place) > CLEAR_OF_DEMO_CITY_KM));
    const inUse = cities.filter((city) => on.some((spot) => kmApart(city, spot) <= SAME_CITY_KM));
    const world = generateWorld({ random, now: ctx.now(), activities: wanted, cities, inUse, youngest: ctx.config.minAccountAge });

    const guests = sampleGuests(ctx);
    const store = pictureStore(ctx, hosts[0]);
    const pictures = new Map<string, string>();
    world.forEach((w, i) => {
      const hostId = hosts[w.host];
      const photos: string[] = [];
      if (w.picture) {
        const { scene: name, drawn } = w.picture;
        const key = `${name} ${drawn}`;
        if (!pictures.has(key)) pictures.set(key, store((drawn ? undefined : ctx.photos?.(name)) ?? scene(name)));
        photos.push(pictures.get(key)!);
      }
      // The currency the price was worked out in, so that the two can never part ways.
      const id = insertActivity(ctx, hostId, { ...w.input, photos }, w.featured, worldCurrency(w.city.country));
      if (w.going === 0) return;
      const pool = guests.filter((g) => w.input.security !== 'verified' || g.verified);
      const going = Math.min(w.going, pool.length - SPARE_GUESTS);
      const a = ctx.db.get<ActivityRow>('SELECT * FROM activities WHERE id = ?', id)!;
      for (let n = 0; n < going; n++) insertTicket(ctx, a, pool[(n + i * 5) % pool.length].id, 'active', null, null);
    });
    return world.length;
  });
}

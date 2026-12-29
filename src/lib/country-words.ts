import { countryName } from '../../shared/money';

/*
 * A country in the middle of an English sentence. A list of countries gives bare names, "United States",
 * "Netherlands", and a sentence built from one read "Your pin is in United States". English says "the" before a
 * name that is a description (a union, a republic, a group of islands) and before a handful of others.
 */

/** Names that are descriptions: "the United Kingdom", "the Czech Republic", "the Cayman Islands", "the Isle of Man". */
const DESCRIBES = /^(United|Isle of) | (States|Kingdom|Emirates|Republic|Islands|Territory|Territories)$/;

/** Countries that take "the" by custom, by their code: the Netherlands and its Caribbean part, the Philippines, the Bahamas, the Maldives, the Seychelles, the Comoros, the Gambia. */
const BY_CUSTOM = new Set(['NL', 'BQ', 'PH', 'BS', 'MV', 'SC', 'KM', 'GM']);

/** "the United States" for US, "Switzerland" for CH: the English name as it stands after "in". */
export function countryInSentence(iso2: string): string {
  // A code written small has no name in the browser's list.
  const code = iso2.toUpperCase();
  const name = countryName(code, 'en');
  // Somebody else's list may say "The Bahamas" already.
  if (/^the /i.test(name)) return `the ${name.slice(4)}`;
  return BY_CUSTOM.has(code) || DESCRIBES.test(name) ? `the ${name}` : name;
}

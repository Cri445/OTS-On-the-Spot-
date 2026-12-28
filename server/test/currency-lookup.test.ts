import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { COUNTRY_SHAPES, SHAPES_ALPHABET } from '../../shared/country-shapes';
import { countryAt, currencyAt, isNearCountry, placeAt } from '../../shared/currencies';
import {
  COUNTRIES, CURRENCIES, comparableAmount, countryName, currencyDecimals, currencyName, currencyOfCountry, formatMoney, formatMoneyExact, fromUsd, highestWithin, localAmount, parseAmount, plainAmount,
} from '../../shared/money';

// ------------------------------------------------- which country a point is in

/** Places whose country is not in doubt: name, latitude, longitude, country, currency. */
const PLACES: [string, number, number, string, string][] = [
  // The four demo cities.
  ['New York, Union Square', 40.7359, -73.9911, 'US', 'USD'],
  ['Zürich', 47.385, 8.522, 'CH', 'CHF'],
  ['Berlin', 52.52, 13.405, 'DE', 'EUR'],
  ['London', 51.53, -0.123, 'GB', 'GBP'],
  // City centres on the water, where a simplified coast runs through the streets.
  ['New York, Battery Park', 40.7033, -74.017, 'US', 'USD'],
  ['Copenhagen', 55.6761, 12.5683, 'DK', 'DKK'],
  ['Stockholm', 59.3293, 18.0686, 'SE', 'SEK'],
  ['Venice', 45.4371, 12.3326, 'IT', 'EUR'],
  ['Istanbul, Sultanahmet', 41.0054, 28.9768, 'TR', 'TRY'],
  ['Hong Kong, Central', 22.2819, 114.1582, 'HK', 'HKD'],
  ['Macau', 22.1987, 113.5439, 'MO', 'MOP'],
  ['Sydney Opera House', -33.8568, 151.2153, 'AU', 'AUD'],
  ['Rio de Janeiro, Copacabana', -22.9711, -43.1822, 'BR', 'BRL'],
  ['Cape Town, waterfront', -33.9036, 18.4207, 'ZA', 'ZAR'],
  ['Mumbai, Colaba', 18.9067, 72.8147, 'IN', 'INR'],
  ['Lagos Island', 6.4541, 3.3947, 'NG', 'NGN'],
  ['Dubai Marina', 25.0805, 55.1403, 'AE', 'AED'],
  ['Helsinki', 60.1699, 24.9384, 'FI', 'EUR'],
  ['Vancouver', 49.2827, -123.1207, 'CA', 'CAD'],
  ['Auckland', -36.8485, 174.7633, 'NZ', 'NZD'],
  ['Reykjavik', 64.1466, -21.9426, 'IS', 'ISK'],
  // Islands.
  ['Honolulu, Waikiki', 21.2767, -157.8275, 'US', 'USD'],
  ['Malé', 4.1755, 73.5093, 'MV', 'MVR'],
  ['Ibiza town', 38.9067, 1.4206, 'ES', 'EUR'],
  ['Mykonos', 37.4467, 25.3289, 'GR', 'EUR'],
  ['Suva', -18.1416, 178.4419, 'FJ', 'FJD'],
  ['Taveuni, east of the date line', -16.85, -179.97, 'FJ', 'FJD'],
  // Every continent, away from any border.
  ['Tokyo', 35.6812, 139.7671, 'JP', 'JPY'],
  ['Seoul', 37.5665, 126.978, 'KR', 'KRW'],
  ['Bangkok', 13.7563, 100.5018, 'TH', 'THB'],
  ['Nairobi', -1.2921, 36.8219, 'KE', 'KES'],
  ['Cairo', 30.0444, 31.2357, 'EG', 'EGP'],
  ['Buenos Aires', -34.6037, -58.3816, 'AR', 'ARS'],
  ['Mexico City', 19.4326, -99.1332, 'MX', 'MXN'],
  ['Anchorage', 61.2181, -149.9003, 'US', 'USD'],
  ['Vienna', 48.2082, 16.3738, 'AT', 'EUR'],
  // Pairs of cities that face each other across a border.
  ['Basel, the cathedral', 47.5564, 7.5925, 'CH', 'CHF'],
  ['Basel, the main station', 47.5476, 7.5896, 'CH', 'CHF'],
  ['Saint-Louis, by Basel', 47.5903, 7.565, 'FR', 'EUR'],
  ['Lörrach, by Basel', 47.6156, 7.6614, 'DE', 'EUR'],
  ['Geneva', 46.2044, 6.1432, 'CH', 'CHF'],
  ['Geneva airport', 46.2381, 6.109, 'CH', 'CHF'],
  ['Annemasse, by Geneva', 46.1944, 6.2344, 'FR', 'EUR'],
  ['Strasbourg, the cathedral', 48.5818, 7.7509, 'FR', 'EUR'],
  ['Kehl, across from Strasbourg', 48.5714, 7.8153, 'DE', 'EUR'],
  ['Detroit', 42.3314, -83.0458, 'US', 'USD'],
  ['Windsor, across from Detroit', 42.3149, -83.0364, 'CA', 'CAD'],
  ['San Diego', 32.7157, -117.1611, 'US', 'USD'],
  ['San Ysidro, the last of San Diego', 32.5556, -117.047, 'US', 'USD'],
  ['Tijuana', 32.5149, -117.0382, 'MX', 'MXN'],
  ['El Paso', 31.7619, -106.485, 'US', 'USD'],
  ['Ciudad Juárez', 31.7385, -106.487, 'MX', 'MXN'],
  ['Singapore', 1.2903, 103.852, 'SG', 'SGD'],
  ['Singapore, Woodlands', 1.436, 103.786, 'SG', 'SGD'],
  ['Johor Bahru', 1.4655, 103.7578, 'MY', 'MYR'],
  ['Malmö', 55.605, 13.0038, 'SE', 'SEK'],
  ['Helsingør', 56.0361, 12.6136, 'DK', 'DKK'],
  ['Helsingborg', 56.0465, 12.6945, 'SE', 'SEK'],
  ['Shenzhen', 22.5431, 114.0579, 'CN', 'CNY'],
  ['Niagara Falls, New York', 43.0962, -79.0377, 'US', 'USD'],
  ['Niagara Falls, Ontario', 43.0896, -79.0849, 'CA', 'CAD'],
  ['Kinshasa', -4.325, 15.3222, 'CD', 'CDF'],
  ['Brazzaville', -4.2634, 15.2429, 'CG', 'XAF'],
  ['Vientiane', 17.9757, 102.6331, 'LA', 'LAK'],
  ['Nong Khai, across from Vientiane', 17.8783, 102.742, 'TH', 'THB'],
  ['Bratislava', 48.1486, 17.1077, 'SK', 'EUR'],
  ['Dover', 51.1279, 1.3134, 'GB', 'GBP'],
  ['Calais', 50.9513, 1.8587, 'FR', 'EUR'],
  ['Corfu town', 39.6243, 19.9217, 'GR', 'EUR'],
  ['Sarandë, across from Corfu', 39.8756, 20.0053, 'AL', 'ALL'],
  ['Kos town', 36.8938, 27.2877, 'GR', 'EUR'],
  ['Bodrum, across from Kos', 37.0344, 27.4305, 'TR', 'TRY'],
  // Small countries and territories with money of their own or of a neighbour.
  ['Monaco', 43.7384, 7.4246, 'MC', 'EUR'],
  ['Vaduz', 47.141, 9.5209, 'LI', 'CHF'],
  ['Gibraltar', 36.1408, -5.3536, 'GI', 'GIP'],
  ['La Línea, by Gibraltar', 36.1681, -5.3478, 'ES', 'EUR'],
  ['Ceuta', 35.8894, -5.3213, 'ES', 'EUR'],
  ['Pristina', 42.6629, 21.1655, 'XK', 'EUR'],
  ['Kralendijk, Bonaire', 12.15, -68.27, 'BQ', 'USD'],
  ['Cayenne', 4.9224, -52.3135, 'GF', 'EUR'],
  ['Longyearbyen', 78.2232, 15.6267, 'SJ', 'NOK'],
];

test('currency: a point on the map gives its country and the money used there', () => {
  assert.ok(PLACES.length >= 40);
  const wrong = PLACES.filter(([, lat, lng, country, currency]) => {
    const found = currencyAt(lat, lng);
    return found.country !== country || found.currency !== currency;
  }).map(([name, lat, lng, country]) => `${name}: ${JSON.stringify(currencyAt(lat, lng))}, not ${country}`);
  assert.deepEqual(wrong, []);
});

test('currency: the open sea and Antarctica have no country, and take the currency they are given', () => {
  assert.deepEqual(currencyAt(30, -40), { country: null, currency: 'USD' });
  assert.deepEqual(currencyAt(0, -140, 'EUR'), { country: null, currency: 'EUR' });
  assert.equal(currencyAt(-80, 20, 'CHF').currency, 'CHF', 'Antarctica has no money of its own');
  assert.equal(countryAt(Number.NaN, 0), null);
  assert.equal(countryAt(95, 0), null);
});

test('currency: a point just off the drawn coast still finds its country, and one far out does not', () => {
  // On the water of the harbour, a pier's length from the shore.
  assert.equal(countryAt(40.7, -74.03), 'US', 'New York harbour');
  assert.equal(countryAt(55.69, 12.62), 'DK', 'Copenhagen harbour');
  assert.equal(countryAt(-33.85, 151.23), 'AU', 'Sydney harbour');
  // Twenty kilometres out is still the nearest country, a hundred is nobody's.
  assert.equal(countryAt(40.4, -73.8), 'US');
  assert.equal(countryAt(39.5, -72.5), null);
});

/*
 * How exact it is at a border. The outlines come from Natural Earth at
 * 1:10 million and are themselves off by up to a kilometre, so a town centre
 * that lies a few hundred metres from the line can come out as the neighbour.
 * These are such centres: the look-up may get them wrong by itself, and must
 * get them right once the address search has named the country.
 */
const ON_THE_LINE: [string, number, number, string][] = [
  ['Konstanz, old town', 47.6603, 9.1758, 'DE'],
  ['Ferney-Voltaire, by Geneva airport', 46.2558, 6.1081, 'FR'],
  ['Görlitz, old town', 51.1528, 14.9872, 'DE'],
  ['Słubice, across from Frankfurt (Oder)', 52.35, 14.56, 'PL'],
  ['Irun', 43.339, -1.789, 'ES'],
  ['Narva', 59.3772, 28.1903, 'EE'],
];

test('currency: within a kilometre of a border the country named by the address search settles it', () => {
  for (const [name, lat, lng, country] of ON_THE_LINE) {
    const alone = countryAt(lat, lng);
    assert.ok(alone !== null && isNearCountry(country, lat, lng, 1.5), `${name} should lie within 1.5 km of ${country} (found in ${alone})`);
    assert.equal(placeAt(lat, lng, country).country, country, name);
    assert.equal(placeAt(lat, lng, country.toLowerCase()).country, country, `${name}, said in small letters`);
  }
});

test('currency: a country that is only claimed is not believed', () => {
  // New York is not within ten kilometres of Switzerland, whatever the request says.
  assert.deepEqual(placeAt(40.7359, -73.9911, 'CH'), { country: 'US', currency: 'USD' });
  // Zürich is 24 km from Germany: too far for the benefit of the doubt.
  assert.deepEqual(placeAt(47.385, 8.522, 'DE'), { country: 'CH', currency: 'CHF' });
  // Basel's cathedral is two kilometres from Germany: there the search is taken at its word.
  assert.deepEqual(placeAt(47.5564, 7.5925, 'DE'), { country: 'DE', currency: 'EUR' });
  // Not a country at all.
  assert.deepEqual(placeAt(47.385, 8.522, 'ZZ'), { country: 'CH', currency: 'CHF' });
  assert.deepEqual(placeAt(47.385, 8.522, ''), { country: 'CH', currency: 'CHF' });
  assert.equal(isNearCountry('ZZ', 47.385, 8.522), false);
});

test('currency: the outlines stay small enough to travel inside the one-file demo', () => {
  assert.ok(COUNTRY_SHAPES.length < 350_000, `country-shapes.ts holds ${COUNTRY_SHAPES.length} characters`);
  // The file is written by a script and read by the server as it is: world-atlas is not needed to run.
  const lookup = readFileSync(new URL('../../shared/currencies.ts', import.meta.url), 'utf8');
  assert.ok(!/world-atlas|topojson/.test(lookup.replace(/\/\*[\s\S]*?\*\//g, '')));
});

test('currency: the outlines are written in characters a script inside a page takes as they are', () => {
  // The one-file demo carries them between script tags, in a quoted string: nothing may end the string, the tag or a comment.
  assert.equal(new Set(SHAPES_ALPHABET).size, 85);
  assert.ok(!/['"`\\<&$\s]/.test(SHAPES_ALPHABET), 'a character of the alphabet would need escaping');
  assert.equal(COUNTRY_SHAPES.length % 5, 0);
  const strangers = new Set([...COUNTRY_SHAPES].filter((c) => !SHAPES_ALPHABET.includes(c)));
  assert.deepEqual([...strangers], []);
});

// ------------------------------------------------------------ the money tables

test('currency: every country has a currency, and every currency a price', () => {
  assert.ok(COUNTRIES.length > 240);
  for (const country of COUNTRIES) {
    const currency = currencyOfCountry(country);
    assert.ok(currency && CURRENCIES.includes(currency), `${country} pays in ${currency}, which has no price`);
  }
  assert.equal(currencyOfCountry('ch'), 'CHF');
  assert.equal(currencyOfCountry('JP'), 'JPY');
  assert.equal(currencyOfCountry('ZZ'), null);
  assert.equal(currencyOfCountry('AQ'), null);
});

test('currency: a buck or two is a friendly amount in every currency', () => {
  const fees = (currency: string) => [fromUsd(100, currency), fromUsd(200, currency)];
  assert.deepEqual(fees('USD'), [100, 200]);
  assert.deepEqual(fees('EUR'), [100, 200]);
  assert.deepEqual(fees('GBP'), [100, 200]);
  assert.deepEqual(fees('CHF'), [100, 200]);
  assert.deepEqual(fees('JPY'), [150, 300], 'the yen has no smaller unit');
  assert.deepEqual(fees('KRW'), [1500, 3000]);
  assert.deepEqual(fees('CAD'), [150, 300]);
  assert.deepEqual(fees('KWD'), [300, 600], 'a dinar has a thousand fils');
  // Two digits that count, in whole units of the currency: nobody is asked for 11.73 or for 1,347 yen.
  for (const currency of CURRENCIES) {
    for (const usd of [100, 200, 300, 400, 500, 600, 800, 900, 1000, 1200, 1400, 1500, 1600, 1800, 50_000]) {
      const amount = fromUsd(usd, currency);
      assert.ok(Number.isInteger(amount) && amount > 0, `${usd} US cents in ${currency} is ${amount}`);
      const digits = String(amount).replace(/0+$/, '');
      assert.ok(digits.length <= 2, `${usd} US cents in ${currency} came to ${amount}`);
    }
  }
});

test('currency: an amount in one currency is priced in another through the table', () => {
  assert.equal(localAmount(1234, 'USD', 'USD'), 1234, 'an amount that already is in the currency stays as it is');
  assert.equal(localAmount(100, 'EUR', 'JPY'), 150);
  assert.equal(localAmount(150, 'JPY', 'USD'), 100);
  assert.equal(localAmount(900, 'USD', 'CAD'), 1400, '13.50 becomes 14');
  assert.equal(localAmount(0, 'USD', 'JPY'), 0);
  // For comparing, nothing is rounded.
  assert.equal(comparableAmount(2000, 'USD', 'JPY'), 3000);
  assert.equal(comparableAmount(3000, 'JPY', 'CHF'), 2000);
  assert.equal(comparableAmount(600, 'KWD', 'USD'), 200);
});

test('currency: the highest price within a limit is worked out exactly, in the largest numbers and the smallest', () => {
  // Twenty dollars are 3,000 yen, twenty francs, six dinars and twenty million rials by the table.
  assert.deepEqual([highestWithin(2000, 'USD', 'JPY'), highestWithin(3000, 'JPY', 'CHF'), highestWithin(6000, 'KWD', 'USD'), highestWithin(2000, 'USD', 'IRR')], [3000, 2000, 2000, 2_000_000_000]);
  assert.deepEqual([highestWithin(2000, 'USD', 'USD'), highestWithin(3099, 'JPY', 'USD'), highestWithin(3100, 'JPY', 'USD')], [2000, 2066, 2066]);
  // One hundredth of a rial short of twenty dollars is not twenty dollars, francs or pounds, nor 3,000 yen.
  assert.deepEqual(['USD', 'CHF', 'GBP', 'JPY'].map((to) => highestWithin(2_000_000_000, 'IRR', to)), [2000, 2000, 2000, 3000]);
  assert.deepEqual(['USD', 'CHF', 'GBP', 'JPY'].map((to) => highestWithin(1_999_999_999, 'IRR', to)), [1999, 1999, 1999, 2999]);
  assert.deepEqual([highestWithin(149, 'JPY', 'USD'), highestWithin(150, 'JPY', 'USD'), highestWithin(1, 'KWD', 'IRR')], [99, 100, 333_333]);
  // Against exact arithmetic on the table, for every pair of a handful of currencies and limits on and beside round ones.
  const table: Record<string, [number, number]> = { USD: [10, 100], CHF: [10, 100], JPY: [1500, 1], KWD: [3, 1000], IRR: [10_000_000, 100], XOF: [6000, 1], BHD: [4, 1000], INR: [900, 100], AUD: [15, 100], ILS: [35, 100] };
  for (const [from, [fromTenths, fromMinor]] of Object.entries(table)) {
    for (const [to, [toTenths, toMinor]] of Object.entries(table)) {
      for (const usd of [1, 13, 20, 99, 500]) {
        const round = fromUsd(usd * 100, from);
        for (const limit of [round - 1, round, round + 1]) {
          const highest = BigInt(highestWithin(limit, from, to));
          const within = (price: bigint) => price * BigInt(fromTenths * fromMinor) <= BigInt(limit) * BigInt(toTenths * toMinor);
          assert.ok(within(highest) && !within(highest + 1n), `${limit} ${from} in ${to}: ${highest}`);
        }
      }
    }
  }
  // What is no limit lets nothing through, and no number is too large to be one.
  assert.deepEqual([highestWithin(-5, 'USD', 'JPY'), highestWithin(Number.NaN, 'USD', 'JPY'), highestWithin(20.9, 'USD', 'USD'), highestWithin(1e308, 'USD', 'IRR'), highestWithin(Infinity, 'USD', 'JPY')], [-1, -1, 20, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]);
});

test('currency: amounts are written with the decimals their currency has', () => {
  assert.deepEqual([currencyDecimals('USD'), currencyDecimals('JPY'), currencyDecimals('KWD'), currencyDecimals('XOF')], [2, 0, 3, 0]);
  assert.equal(formatMoney(1200, 'USD', 'en-US'), '$12');
  assert.equal(formatMoney(1250, 'USD', 'en-US'), '$12.50');
  assert.equal(formatMoney(1800, 'JPY', 'en-US'), '¥1,800');
  assert.equal(formatMoney(1200, 'CHF', 'en-US').replace(/\s/g, ' '), 'CHF 12');
  assert.equal(formatMoney(1200, 'EUR', 'en-US'), '€12');
  assert.equal(formatMoney(1200, 'GBP', 'en-US'), '£12');
  assert.equal(formatMoney(300, 'KWD', 'en-US').replace(/\s/g, ' '), 'KWD 0.300');
  assert.equal(formatMoney(3000, 'KWD', 'en-US').replace(/\s/g, ' '), 'KWD 3');
  assert.equal(formatMoneyExact(1200, 'USD', 'en-US'), '$12.00');
  assert.equal(formatMoneyExact(1800, 'JPY', 'en-US'), '¥1,800');
  assert.deepEqual([plainAmount(1250, 'USD'), plainAmount(1800, 'JPY'), plainAmount(300, 'KWD')], ['12.50', '1800', '0.300']);
});

test('currency: no two currencies are written alike, in any language tried: the two CFA francs go by their codes', () => {
  // What the eye tells apart of an amount: its sign, without the digits, the spaces and the marks between them.
  const signIn = (currency: string, locale: string) =>
    formatMoney(123_400, currency, locale)
      .replace(/[\p{Nd}\p{Z}\p{Cf}.,'\u2019\u066b\u066c]/gu, '')
      .toLowerCase();
  // West and Central Africa were both "F CFA 5,000" and "FCFA 5,000" in most languages: two monies, one look.
  const said = (cents: number, currency: string, locale: string) => formatMoney(cents, currency, locale).replace(/\s/g, ' ');
  assert.deepEqual([said(5000, 'XOF', 'en-US'), said(5000, 'XAF', 'en-US')], ['XOF 5,000', 'XAF 5,000']);
  assert.deepEqual([said(5000, 'XOF', 'fr-FR'), said(5000, 'XAF', 'fr-FR')], ['5 000 XOF', '5 000 XAF']);
  assert.equal(formatMoneyExact(5000, 'XOF', 'en-US').replace(/\s/g, ' '), 'XOF 5,000');
  // In words they always differed, and still do.
  assert.deepEqual([currencyName('XOF', 'en'), currencyName('XAF', 'en')], ['West African CFA francs', 'Central African CFA francs']);
  // The many dollars, pesos, francs, pounds and rupees keep the signs a reader of each language knows them by.
  const kept = { USD: '$', CAD: 'CA$', AUD: 'A$', NZD: 'NZ$', HKD: 'HK$', MXN: 'MX$', XCD: 'EC$', TWD: 'NT$', ARS: 'ARS', CLP: 'CLP', COP: 'COP', CHF: 'CHF', CDF: 'CDF', XPF: 'CFPF', GBP: '£', EGP: 'EGP', INR: '₹', PKR: 'PKR', IDR: 'IDR' };
  for (const [currency, sign] of Object.entries(kept)) assert.equal(signIn(currency, 'en-US'), sign.toLowerCase(), `${currency} in en-US`);
  assert.deepEqual([said(1200, 'CAD', 'en-CA'), said(1200, 'USD', 'en-CA'), said(1200, 'AUD', 'en-AU'), said(1200, 'USD', 'en-AU')], ['$12', 'US$12', '$12', 'USD 12']);

  // Every currency OTS prices in against every other, where the app's visitors read: nothing is written like anything else.
  const LOCALES = [
    'en-US', 'en-GB', 'en-CA', 'en-AU', 'en-NZ', 'en-SG', 'en-HK', 'en-ZA', 'en-NG', 'en-KE', 'en-IN', 'en-PK', 'en-PH', 'en-JM', 'en-GH', 'en-CM', 'es-ES', 'es-MX', 'es-AR', 'es-CO', 'es-CL',
    'es-UY', 'es-DO', 'es-CU', 'es-US', 'fr-FR', 'fr-CH', 'fr-CA', 'fr-SN', 'fr-CI', 'fr-CM', 'fr-GA', 'fr-CD', 'fr-CG', 'fr-BI', 'fr-RW', 'fr-DJ', 'fr-KM', 'fr-GN', 'fr-PF', 'pt-BR', 'pt-PT',
    'pt-GW', 'de-DE', 'de-CH', 'it-IT', 'nl-NL', 'sv-SE', 'nb-NO', 'da-DK', 'is-IS', 'pl-PL', 'tr-TR', 'ru-RU', 'ar-EG', 'ar-SA', 'ar-LB', 'ar-SD', 'fa-IR', 'ur-PK', 'hi-IN', 'bn-BD', 'ne-NP',
    'si-LK', 'th-TH', 'vi-VN', 'id-ID', 'fil-PH', 'zh-CN', 'zh-TW', 'zh-HK', 'ja-JP', 'ko-KR', 'sw-KE', 'sw-CD', 'ha-NG', 'wo-SN', 'ln-CD',
  ];
  for (const locale of LOCALES) {
    const bySign = new Map<string, string[]>();
    for (const currency of CURRENCIES) bySign.set(signIn(currency, locale), [...(bySign.get(signIn(currency, locale)) ?? []), currency]);
    const alike = [...bySign].filter(([, codes]) => codes.length > 1).map(([sign, codes]) => `${codes.join(' and ')} are both "${sign}"`);
    assert.deepEqual(alike, [], `in ${locale}`);
  }
});

test('currency: a currency and a country are named the way they stand in a sentence', () => {
  assert.deepEqual(['USD', 'CHF', 'JPY', 'EUR', 'GBP'].map((c) => currencyName(c, 'en')), ['US dollars', 'Swiss francs', 'Japanese yen', 'euros', 'British pounds']);
  assert.deepEqual(['CH', 'JP', 'US'].map((c) => countryName(c, 'en')), ['Switzerland', 'Japan', 'United States']);
  // A code nobody has a word for is named by itself.
  assert.equal(currencyName('not a code', 'en'), 'not a code');
});

test('currency: a typed price is read in the decimals its currency has', () => {
  assert.equal(parseAmount('12', 'USD'), 1200);
  assert.equal(parseAmount('12.5', 'USD'), 1250);
  assert.equal(parseAmount('12,50', 'EUR'), 1250);
  assert.equal(parseAmount(' 19.99 ', 'CHF'), 1999);
  assert.equal(parseAmount('', 'USD'), 0, 'empty means free');
  assert.equal(parseAmount('12.345', 'USD'), null);
  assert.equal(parseAmount('1800', 'JPY'), 1800);
  assert.equal(parseAmount('1800.5', 'JPY'), null, 'there is no half yen');
  assert.equal(parseAmount('0.3', 'KWD'), 300);
  assert.equal(parseAmount('0.305', 'KWD'), 305);
  assert.equal(parseAmount('twelve', 'USD'), null);
  assert.equal(parseAmount('-5', 'USD'), null);
});

test('currency: a typed price may set its thousands apart, and is refused where it could be read two ways', () => {
  // A yen has nothing smaller, so a mark before three digits can only set thousands apart.
  assert.deepEqual(['1,800', '1.800', '1 800', "1'800", '1\u00a0800', '1\u202f800'].map((typed) => parseAmount(typed, 'JPY')), [1800, 1800, 1800, 1800, 1800, 1800]);
  assert.equal(parseAmount('15,000', 'KRW'), 15_000);
  assert.equal(parseAmount('150.000', 'VND'), 150_000);
  // Two different marks say which is which, and so does one mark used twice.
  assert.equal(parseAmount('1,800.50', 'USD'), 180_050);
  assert.equal(parseAmount('1.800,50', 'EUR'), 180_050);
  assert.equal(parseAmount('1,800,000', 'IDR'), 180_000_000);
  assert.equal(parseAmount("1'800.50", 'CHF'), 180_050);
  assert.equal(parseAmount('1 234 567,89', 'EUR'), 123_456_789);
  // Twelve dollars and a slip of the finger, or twelve thousand? Not guessed at. In dinars it is 1.8, as it always was.
  assert.equal(parseAmount('1,800', 'USD'), null);
  assert.equal(parseAmount('150.000', 'IDR'), null);
  assert.equal(parseAmount('1,800', 'KWD'), 1800);
  // A space is no decimal point, and marks that fit no way of writing a number are no amount.
  for (const typed of ['12 50', '18,00', '1,8000', '1,,800', '1.800.50', '12..5', '.5', '1e3', '0x10', '$12', '12 yen']) {
    assert.equal(parseAmount(typed, 'JPY'), null, `"${typed}" was read as yen`);
  }
  assert.equal(parseAmount('12 50', 'USD'), null);
  // While somebody is still typing: "12." is twelve so far.
  assert.equal(parseAmount('12.', 'USD'), 1200);
  assert.equal(parseAmount('1800.', 'JPY'), 1800);
});

test('currency: a typed price may be in the digits of another keyboard', () => {
  // The wide digits an East Asian keyboard types, and Arabic and Persian ones.
  assert.equal(parseAmount('\uff11\uff18\uff10\uff10', 'JPY'), 1800);
  assert.equal(parseAmount('\uff11\uff12\uff0e\uff15', 'USD'), 1250);
  assert.equal(parseAmount('\u0661\u0662\u066b\u0665', 'EGP'), 1250);
  assert.equal(parseAmount('\u06f1\u06f8\u06f0\u06f0', 'JPY'), 1800);
});

/*
 * All money is handled as whole numbers of a currency's smallest unit: cents,
 * rappen, pence. The yen has no smaller unit, so 1500 means 1500 yen; a few
 * dinars and rials have a thousand. Never use floats for amounts.
 *
 * Every activity is priced in the currency of the country its pin is in (see
 * shared/currencies.ts for the look-up). This file knows the currencies
 * themselves: which country uses which, how many decimals each has, and what
 * OTS charges in each.
 */

/** The platform's cut of one ticket, in the smallest unit of the ticket's currency. `bps` is basis points (500 = 5%). */
export function commissionCents(priceCents: number, bps: number): number {
  return Math.round((priceCents * bps) / 10_000);
}

/** What the host keeps from one ticket after the platform's cut. */
export function hostNetCents(priceCents: number, bps: number): number {
  return priceCents - commissionCents(priceCents, bps);
}

// ---- Which country pays in what ---------------------------------------------

/** ISO 3166 country code and the ISO 4217 code of the money used there, in pairs. */
const COUNTRY_CURRENCIES = `
  AD EUR AE AED AF AFN AG XCD AI XCD AL ALL AM AMD AO AOA AR ARS AS USD AT EUR AU AUD AW AWG AX EUR AZ AZN
  BA BAM BB BBD BD BDT BE EUR BF XOF BG EUR BH BHD BI BIF BJ XOF BL EUR BM BMD BN BND BO BOB BQ USD BR BRL
  BS BSD BT BTN BV NOK BW BWP BY BYN BZ BZD CA CAD CC AUD CD CDF CF XAF CG XAF CH CHF CI XOF CK NZD CL CLP
  CM XAF CN CNY CO COP CR CRC CU CUP CV CVE CW XCG CX AUD CY EUR CZ CZK DE EUR DJ DJF DK DKK DM XCD DO DOP
  DZ DZD EC USD EE EUR EG EGP EH MAD ER ERN ES EUR ET ETB FI EUR FJ FJD FK FKP FM USD FO DKK FR EUR GA XAF
  GB GBP GD XCD GE GEL GF EUR GG GBP GH GHS GI GIP GL DKK GM GMD GN GNF GP EUR GQ XAF GR EUR GS GBP GT GTQ
  GU USD GW XOF GY GYD HK HKD HM AUD HN HNL HR EUR HT HTG HU HUF ID IDR IE EUR IL ILS IM GBP IN INR IO USD
  IQ IQD IR IRR IS ISK IT EUR JE GBP JM JMD JO JOD JP JPY KE KES KG KGS KH KHR KI AUD KM KMF KN XCD KP KPW
  KR KRW KW KWD KY KYD KZ KZT LA LAK LB LBP LC XCD LI CHF LK LKR LR LRD LS LSL LT EUR LU EUR LV EUR LY LYD
  MA MAD MC EUR MD MDL ME EUR MF EUR MG MGA MH USD MK MKD ML XOF MM MMK MN MNT MO MOP MP USD MQ EUR MR MRU
  MS XCD MT EUR MU MUR MV MVR MW MWK MX MXN MY MYR MZ MZN NA NAD NC XPF NE XOF NF AUD NG NGN NI NIO NL EUR
  NO NOK NP NPR NR AUD NU NZD NZ NZD OM OMR PA USD PE PEN PF XPF PG PGK PH PHP PK PKR PL PLN PM EUR PN NZD
  PR USD PS ILS PT EUR PW USD PY PYG QA QAR RE EUR RO RON RS RSD RU RUB RW RWF SA SAR SB SBD SC SCR SD SDG
  SE SEK SG SGD SH SHP SI EUR SJ NOK SK EUR SL SLE SM EUR SN XOF SO SOS SR SRD SS SSP ST STN SV USD SX XCG
  SY SYP SZ SZL TC USD TD XAF TF EUR TG XOF TH THB TJ TJS TK NZD TL USD TM TMT TN TND TO TOP TR TRY TT TTD
  TV AUD TW TWD TZ TZS UA UAH UG UGX UM USD US USD UY UYU UZ UZS VA EUR VC XCD VE VES VG USD VI USD VN VND
  VU VUV WF XPF WS WST XK EUR YE YER YT EUR ZA ZAR ZM ZMW ZW ZWG`;

const pairs = (table: string): [string, string][] => {
  const words = table.trim().split(/\s+/);
  return words.flatMap((word, i) => (i % 2 === 0 ? [[word, words[i + 1]] as [string, string]] : []));
};

const CURRENCY_OF = new Map(pairs(COUNTRY_CURRENCIES));

/** Every country and territory the app knows, by its two-letter code. Antarctica has no money of its own and is not among them. */
export const COUNTRIES: readonly string[] = [...CURRENCY_OF.keys()];

/** The currency used in a country, by its ISO 3166 two-letter code in either case. Null where the code is unknown. */
export function currencyOfCountry(iso2: string): string | null {
  return CURRENCY_OF.get(iso2.toUpperCase()) ?? null;
}

// ---- What OTS charges in each currency --------------------------------------

/*
 * For every currency: what OTS asks where it would ask one US dollar. These
 * are OTS's own prices per currency, picked to be friendly numbers. They are
 * not exchange rates, they are not updated, and nothing is ever converted
 * with them: a ticket bought in francs is paid, refunded and paid out in
 * francs. They are used for three things only: the listing fee and the price
 * limits in each currency, the prices of the demo's sample activities, and
 * comparing prices across currencies for the "Up to ..." filter on the map.
 */
const ONE_DOLLAR = `
  AED 4 AFN 70 ALL 100 AMD 400 AOA 900 ARS 1500 AUD 1.5 AWG 2 AZN 2 BAM 2 BBD 2 BDT 120 BHD 0.4 BIF 3000 BMD 1
  BND 1.5 BOB 7 BRL 5 BSD 1 BTN 90 BWP 14 BYN 3 BZD 2 CAD 1.5 CDF 3000 CHF 1 CLP 1000 CNY 7 COP 4000 CRC 500
  CUP 25 CVE 100 CZK 25 DJF 180 DKK 7 DOP 60 DZD 130 EGP 50 ERN 15 ETB 150 EUR 1 FJD 2 FKP 1 GBP 1 GEL 3 GHS 12
  GIP 1 GMD 70 GNF 9000 GTQ 8 GYD 200 HKD 8 HNL 25 HTG 130 HUF 350 IDR 15000 ILS 3.5 INR 90 IQD 1300
  IRR 1000000 ISK 130 JMD 160 JOD 0.7 JPY 150 KES 130 KGS 90 KHR 4000 KMF 450 KPW 900 KRW 1500 KWD 0.3 KYD 0.8
  KZT 500 LAK 20000 LBP 90000 LKR 300 LRD 200 LSL 18 LYD 5 MAD 10 MDL 17 MGA 4500 MKD 55 MMK 2000 MNT 3500
  MOP 8 MRU 40 MUR 45 MVR 15 MWK 1700 MXN 20 MYR 4.5 MZN 65 NAD 18 NGN 1500 NIO 35 NOK 10 NPR 140 NZD 1.5
  OMR 0.4 PEN 4 PGK 4 PHP 60 PKR 300 PLN 4 PYG 7500 QAR 4 RON 5 RSD 100 RUB 100 RWF 1500 SAR 4 SBD 8 SCR 15
  SDG 600 SEK 10 SGD 1.5 SHP 1 SLE 25 SOS 600 SRD 40 SSP 4500 STN 20 SYP 12000 SZL 18 THB 35 TJS 10 TMT 3.5
  TND 3 TOP 2.5 TRY 50 TTD 7 TWD 30 TZS 2500 UAH 40 UGX 3500 USD 1 UYU 40 UZS 12000 VES 300 VND 25000 VUV 120
  WST 3 XAF 600 XCD 3 XCG 2 XOF 600 XPF 100 YER 250 ZAR 18 ZMW 25 ZWG 30`;

const DOLLAR_IN = new Map(pairs(ONE_DOLLAR).map(([code, amount]) => [code, Number(amount)]));

/** Currencies without a smaller unit, and those with a thousand of them (ISO 4217). All others have a hundred. */
const NO_DECIMALS = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);
const THREE_DECIMALS = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);

/** Every currency the app prices in. */
export const CURRENCIES: readonly string[] = [...DOLLAR_IN.keys()];

/** How many decimals a currency is written with: 2 for most, 0 for the yen, 3 for the Kuwaiti dinar. */
export function currencyDecimals(currency: string): number {
  return NO_DECIMALS.has(currency) ? 0 : THREE_DECIMALS.has(currency) ? 3 : 2;
}

/** How many of its smallest units make one of a currency: 100 cents to the dollar, 1 to the yen. */
export const minorPerMajor = (currency: string): number => 10 ** currencyDecimals(currency);

/** A currency the table does not know is priced like the dollar, so a server set to one still works. */
const dollarIn = (currency: string): number => DOLLAR_IN.get(currency) ?? 1;

/** Two digits that count, and never finer than the currency goes: 13.5 becomes 14, 1350 becomes 1400, 0.3 stays. */
function friendly(major: number, currency: string): number {
  if (!(major > 0)) return 0;
  const magnitude = 10 ** (Math.floor(Math.log10(major)) - 1);
  // The small nudge keeps 22.5 from being read as 22.499999 and rounded down.
  const rounded = Math.round(major / magnitude + 1e-9) * magnitude;
  return Math.max(1, Math.round(rounded * minorPerMajor(currency)));
}

/**
 * What OTS asks in `to` where it would ask `amount` in `from`, both in their
 * smallest units and the answer a friendly number: one dollar is one euro,
 * 150 yen, 1500 won. An amount that already is in the currency stays as it is.
 */
export function localAmount(amount: number, from: string, to: string): number {
  if (from === to) return amount;
  return friendly(((amount / minorPerMajor(from)) * dollarIn(to)) / dollarIn(from), to);
}

/** What OTS asks in a currency where it would ask this many US cents. See `localAmount`. */
export function fromUsd(usdCents: number, currency: string): number {
  return localAmount(usdCents, 'USD', currency);
}

/**
 * The same worth in another currency by OTS's table, not rounded to anything
 * friendly. Only for telling which of two prices is higher; never for an
 * amount that is charged or shown.
 */
export function comparableAmount(amount: number, from: string, to: string): number {
  if (from === to) return amount;
  return (amount * dollarIn(to) * minorPerMajor(to)) / (dollarIn(from) * minorPerMajor(from));
}

/**
 * The highest amount of `to` that is worth no more than `amount` of `from` by OTS's table, both in their smallest
 * units. For the "Up to ..." filter: a price in `to` is within the limit when it is not above this. Worked out in
 * whole numbers, so that a limit one hundredth of a rial short of twenty dollars does not let twenty dollars
 * through. An amount that is no whole number of smallest units counts as the whole number below it, and nothing
 * is within a limit below zero.
 */
export function highestWithin(amount: number, from: string, to: string): number {
  if (!(amount >= 0)) return -1;
  if (!Number.isFinite(amount)) return Number.MAX_SAFE_INTEGER;
  // The table has tenths at the finest (0.3 dinars to the dollar): in thousandths every entry is a whole number.
  const worth = (currency: string) => BigInt(Math.round(dollarIn(currency) * 1000)) * BigInt(minorPerMajor(currency));
  const highest = from === to ? BigInt(Math.floor(amount)) : (BigInt(Math.floor(amount)) * worth(to)) / worth(from);
  return highest > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(highest);
}

// ---- Writing amounts --------------------------------------------------------

/** The sign a currency is written with in a language, with what the eye does not tell apart taken out: "F CFA" and "FCFA" are both "fcfa". */
const signOf = (currency: string, locale: string | undefined): string =>
  new Intl.NumberFormat(locale, { style: 'currency', currency })
    .formatToParts(1)
    .filter((part) => part.type === 'currency')
    .map((part) => part.value)
    .join('')
    .replace(/[\s.]/g, '')
    .toLowerCase();

const alikeIn = new Map<string, ReadonlySet<string>>();

/**
 * The currencies that are written alike in a language. The two CFA francs are "F CFA" and "FCFA" nearly everywhere:
 * two different monies, of West and of Central Africa, whose activities lie side by side on the map. Looked for
 * among every currency OTS prices in, once per language, so that no other pair goes unnoticed where a language
 * has one.
 */
function writtenAlike(locale: string | undefined): ReadonlySet<string> {
  const key = locale ?? '';
  let found = alikeIn.get(key);
  if (!found) {
    const bySign = new Map<string, string[]>();
    for (const code of CURRENCIES) {
      const sign = signOf(code, locale);
      bySign.set(sign, [...(bySign.get(sign) ?? []), code]);
    }
    found = new Set([...bySign.values()].filter((codes) => codes.length > 1).flat());
    alikeIn.set(key, found);
  }
  return found;
}

/** A currency is written with its sign, and with its code where the sign is another currency's too: "XOF 5,000", "XAF 5,000". */
const written = (currency: string, locale: string | undefined): 'symbol' | 'code' => (writtenAlike(locale).has(currency) ? 'code' : 'symbol');

/** "$12", "$12.50", "CHF 12", "¥1,800": a round amount without its decimals. `locale` is the reader's unless given. */
export function formatMoney(cents: number, currency: string, locale?: string): string {
  const decimals = currencyDecimals(currency);
  const whole = cents % minorPerMajor(currency) === 0;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: written(currency, locale),
    minimumFractionDigits: whole ? 0 : decimals,
    maximumFractionDigits: decimals,
  }).format(cents / minorPerMajor(currency));
}

/** "$12.00": every decimal the currency has, also for a round amount. */
export function formatMoneyExact(cents: number, currency: string, locale?: string): string {
  const decimals = currencyDecimals(currency);
  return new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: written(currency, locale), minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(cents / minorPerMajor(currency));
}

/** An amount as plain digits in the currency's own decimals, for a form field or a spreadsheet: "12.50", "1800", "0.300". */
export function plainAmount(cents: number, currency: string): string {
  return (cents / minorPerMajor(currency)).toFixed(currencyDecimals(currency));
}

/** Digits as other keyboards write them: the wide ones of an East Asian keyboard, Arabic and Persian ones. */
const plainDigits = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) & 0xf))
    .replace(/\u066b/g, '.')
    .replace(/\u066c/g, ',');

/**
 * "12", "12.5" or "12,50" as an amount of the currency's smallest unit. Empty is 0. Null when it is no amount this
 * currency can have.
 *
 * Thousands may be set apart the way people write them, where that can be read one way only: "1 800" and "1'800"
 * anywhere, "1,800" and "1.800" in a currency without a smaller unit, "1,800.50" and "1.800,50" where two marks
 * tell which is which. "12.345" dollars could be twelve dollars and a slip of the finger or twelve thousand: it
 * is not guessed at.
 */
export function parseAmount(text: string, currency: string): number | null {
  let typed = plainDigits(text).trim().replace(/\s/g, ' ');
  if (typed === '') return 0;
  // A space or an apostrophe before every three digits sets thousands apart, and nothing else: "12 50" is no amount.
  const spaced = /^(\d{1,3}(?:[ '\u2019]\d{3})+)([.,]\d*)?$/.exec(typed);
  if (spaced) typed = spaced[1].replace(/\D/g, '') + (spaced[2] ?? '');
  const decimals = currencyDecimals(currency);
  let whole = typed;
  let fraction = '';
  const both = /^(\d{1,3}(?:([.,])\d{3})(?:\2\d{3})*)([.,])(\d*)$/.exec(typed);
  if (both && both[2] !== both[3]) {
    // Two different marks: the first sets thousands apart, the last one is the decimal point.
    whole = both[1].split(both[2]).join('');
    fraction = both[4];
  } else if (/^\d{1,3}([.,])\d{3}(\1\d{3})+$/.test(typed)) {
    // The same mark more than once can only set thousands apart.
    whole = typed.replace(/[.,]/g, '');
  } else if (decimals === 0 && /^\d{1,3}[.,]\d{3}$/.test(typed)) {
    // Where there is no smaller unit, a mark before three digits sets thousands apart: "1,800" yen.
    whole = typed.replace(/[.,]/g, '');
  } else {
    const plain = /^(\d+)(?:[.,](\d*))?$/.exec(typed);
    if (!plain) return null;
    whole = plain[1];
    fraction = plain[2] ?? '';
  }
  if (fraction.length > decimals) return null;
  return Math.round(Number(`${whole}.${fraction || '0'}`) * minorPerMajor(currency));
}

/**
 * "Swiss francs", "Japanese yen", "euros": the name as it stands in a sentence ("guests pay in Swiss francs"), in the
 * reader's language where it has a word for it, and the code where it has none.
 */
export function currencyName(currency: string, locale?: string): string {
  try {
    const parts = new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'name' }).formatToParts(2);
    const name = parts
      .filter((part) => part.type === 'currency')
      .map((part) => part.value)
      .join(' ')
      .trim();
    return name || currency;
  } catch {
    return currency;
  }
}

/** "Switzerland" for CH. */
export function countryName(iso2: string, locale?: string): string {
  try {
    return new Intl.DisplayNames(locale, { type: 'region' }).of(iso2) ?? iso2;
  } catch {
    return iso2;
  }
}

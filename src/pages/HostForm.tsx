import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Banknote, EyeOff, History, LocateFixed, Lock, MapPin, Minus, Plus, Search, ShieldCheck, Star, Users } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router';
import { CATEGORIES, TAGS, VIBES, categoryOf, type CategoryId, type TagId, type VibeId } from '../../shared/catalog';
import { clockAtPlace } from '../../shared/clock';
import { commissionCents, currencyDecimals, currencyName, localAmount, minorPerMajor, parseAmount, plainAmount } from '../../shared/money';
import type { ActivityDetail, Photo, PlaceDTO, Security } from '../../shared/types';
import { ApiError, api, errorMessage, post } from '../api';
import { useApp } from '../app-context';
import { PinMap } from '../components/maps';
import { PaymentSheet } from '../components/PaymentSheet';
import { MAX_PHOTOS, PhotoPicker } from '../components/Photos';
import { CategoryGlyph, VibeGlyph } from '../components/glyphs';
import { Form, LoadState, Spinner, VibeChip, cx } from '../components/ui';
import { formatDateTime, formatStart, plural, type LatLng } from '../lib/format';
import { sandboxed } from '../lib/app-url';
import { countryInSentence } from '../lib/country-words';
import { dropDraft, readDraft, writeDraft } from '../lib/drafts';
import { reverseGeocode, searchAddress, type Place } from '../lib/geocode';
import '../components/money.css';

interface Draft {
  title: string;
  description: string;
  category: CategoryId | '';
  vibe: VibeId | '';
  tags: TagId[];
  date: string;
  time: string;
  durationMin: number;
  pos: LatLng | null;
  /**
   * The country the address search named for the pin, if it named one. Sent along as a hint for the currency:
   * right at a border an address knows better than the outlines the server keeps.
   */
  country: string | null;
  address: string;
  hideExact: boolean;
  capacity: number;
  /** As typed, in the currency of the pin. */
  price: string;
  security: Security;
  minAge: number | null;
  photos: Photo[];
  featured: boolean;
}

const DURATIONS = [30, 60, 90, 120, 180, 240, 300, 360, 480, 720];
const AGE_PRESETS = [16, 18, 21];
const durationLabel = (min: number) => (min < 60 ? `${min} minutes` : min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : plural(min / 60, 'hour'));

const pad = (n: number) => String(n).padStart(2, '0');
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function blankDraft(): Draft {
  // Default to the next half hour that's at least an hour away.
  const half = 30 * 60_000;
  const start = new Date(Math.ceil((Date.now() + 60 * 60_000) / half) * half);
  return {
    title: '', description: '', category: '', vibe: '', tags: [],
    date: localDate(start), time: localTime(start), durationMin: 120,
    pos: null, country: null, address: '', hideExact: false,
    capacity: 10, price: '', security: 'open', minAge: null, photos: [], featured: false,
  };
}

function draftFrom(a: ActivityDetail): Draft {
  const start = new Date(a.startsAt);
  return {
    title: a.title, description: a.description, category: a.category, vibe: a.vibe, tags: a.tags,
    date: localDate(start), time: localTime(start), durationMin: Math.round((Date.parse(a.endsAt) - start.getTime()) / 60_000),
    pos: { lat: a.lat, lng: a.lng }, country: null, address: a.address ?? '', hideExact: a.hideExact,
    capacity: a.capacity, price: a.priceCents ? plainAmount(a.priceCents, a.currency) : '', security: a.security, minAge: a.minAge, photos: a.photos, featured: a.featured,
  };
}

/**
 * What is kept of a form that was not sent (see src/lib/drafts.ts): its fields,
 * and what the form remembers about them on the side.
 */
interface KeptDraft {
  /**
   * The photos are in it only where their addresses outlive the page. The static demo shows a picture from an
   * address that dies with the page (see demo/pictures.ts); there they are left out and have to be added again.
   */
  fields: Omit<Draft, 'photos'> & { photos?: Photo[] };
  customAge: boolean;
  addressIsAuto: boolean;
  /** The money the form had for the pin when it was put away, so it comes back in francs and not in dollars first. */
  money?: PinMoney | null;
  /** The money the price was typed in, while the pin has since moved to a place with other money and the price has not been looked at again. */
  priceTypedIn?: string | null;
  /** Whether photos the host had added or changed could not be kept. */
  photosLeftOut: boolean;
  /** A payment for it was sent off and no answer was seen. It may be on the map already, although the form is still here. */
  maybeSent?: boolean;
  /** While editing: the activity as it was when the changes were typed. */
  basedOn?: string;
}

/** What the server said about a pin: the country it lies in and the currency an activity there is charged in. */
type PinMoney = Pick<PlaceDTO, 'country' | 'currency'>;

const photoIds = (photos: Photo[]) => photos.map((p) => p.id).join();

/** What an edit starts from. Changes typed earlier fit the activity only as long as this is the same. */
const basisOf = (a: ActivityDetail) => JSON.stringify([{ ...draftFrom(a), photos: photoIds(a.photos) }, a.capacity - a.spotsLeft > 0]);

function keptOf(d: Draft, customAge: boolean, addressIsAuto: boolean, money: PinMoney | null, original: ActivityDetail | null, maybeSent: boolean, priceTypedIn: string | null): KeptDraft {
  const { photos, ...rest } = d;
  const carried = photos.every((p) => !p.url.startsWith('blob:'));
  const touched = original ? photoIds(photos) !== photoIds(original.photos) : photos.length > 0;
  return { fields: carried ? d : rest, customAge, addressIsAuto, money, priceTypedIn, photosLeftOut: !carried && touched, maybeSent, basedOn: original ? basisOf(original) : undefined };
}

/** A form as one piece of text, to tell whether anything in it differs from what it started as. */
const asText = (d: Draft, customAge: boolean) => JSON.stringify([{ ...d, photos: photoIds(d.photos) }, customAge]);

/** A form with the draft that was kept of it laid over it. A field the draft does not have stays as the form has it. */
const withKept = (base: Draft, kept: KeptDraft): Draft => ({ ...base, ...kept.fields, photos: kept.fields.photos ?? base.photos });

/** What to type into the price field, in the decimals the currency has: "like 12 or 12.50", "like 1800". */
function priceExample(currency: string): string {
  const unit = minorPerMajor(currency);
  const round = Math.max(1, Math.round(localAmount(1200, 'USD', currency) / unit));
  return currencyDecimals(currency) === 0 ? `a whole number, like ${round}` : `a number, like ${round} or ${plainAmount(round * unit + unit / 2, currency)}`;
}

const samePlace = (a: LatLng, b: LatLng) => a.lat === b.lat && a.lng === b.lng;

/** Host a new activity, or edit one you already host. */
export function HostForm() {
  const params = useParams();
  const editId = params.id ? Number(params.id) : null;
  const { config, money, toast, user } = useApp();
  const navigate = useNavigate();
  // This screen is only shown to somebody who is logged in (see App.tsx).
  const me = user!.id;
  const draftKey = `host:${editId ?? 'new'}`;
  // What was typed here earlier in this tab and never sent. A new activity opens with it; an edit gets it once the activity is loaded.
  const [kept, setKept] = useState(() => (editId === null ? readDraft<KeptDraft>(me, draftKey) : null));
  // The empty form a new activity starts from. Kept, so that what is typed can be told from it.
  const [blank, setBlank] = useState(blankDraft);
  const [d, setDraft] = useState<Draft>(() => (kept ? withKept(blank, kept) : blank));
  const [original, setOriginal] = useState<ActivityDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [customAge, setCustomAge] = useState(kept?.customAge ?? false);
  // Whether there is anything to keep: something was changed by hand, or a draft was brought back.
  const [touched, setTouched] = useState(kept !== null);
  const sent = useRef(false);
  // Set when a payment goes off, cleared when the server answers that it did not go through. In between nobody knows.
  const maybeSent = useRef(kept?.maybeSent ?? false);
  const titleField = useRef<HTMLInputElement>(null);
  // What is typed in the spots field, kept as text so the field can be emptied before a new number goes in.
  const [spots, setSpots] = useState(() => String(d.capacity));
  const set = (patch: Partial<Draft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setError(null);
    setTouched(true);
  };
  const setCapacity = (capacity: number) => {
    set({ capacity });
    setSpots(String(capacity));
  };
  // ---- Which money: the currency follows the pin ----
  // What the server said about the pin last. Until it has, an edit is in the activity's currency and a new one in the app's.
  const [pinMoney, setPinMoney] = useState<PinMoney | null>(() => kept?.money ?? null);
  // The money a price was typed in, from when the currency changes under it until the host has looked at the price
  // again: typed it anew, or said that the number stays. Until then the form says so next to it and sends nothing.
  const [currencyWas, setCurrencyWas] = useState<string | null>(() => kept?.priceTypedIn ?? null);
  // Asked again when the server found the form showing the wrong money.
  const [placeAsked, setPlaceAsked] = useState(0);
  // While the address of a new pin is being looked up, the question about its money waits for the country that comes with it.
  const [namingPin, setNamingPin] = useState(false);
  // The question about a pin that the server has answered last: the country it named belongs to that pin and to no other.
  const [placeAnswered, setPlaceAnswered] = useState<string | null>(null);
  /** The number in the spots field, or null while it is empty or not a whole number from 1 to 500. */
  const spotsTyped = /^\d+$/.test(spots.trim()) && Number(spots) >= 1 && Number(spots) <= 500 ? Number(spots) : null;

  useEffect(() => {
    if (editId === null) return;
    api<{ activity: ActivityDetail }>(`/activities/${editId}`)
      .then(({ activity }) => {
        if (!activity.viewer.isHost) return setLoadError('Only the host can edit this activity.');
        // Changes typed earlier are laid over the activity, unless it is no longer what they were made to.
        const found = readDraft<KeptDraft>(me, draftKey);
        const fits = found?.basedOn === basisOf(activity) ? found : null;
        if (found && !fits) dropDraft(me, draftKey);
        const opened = fits ? withKept(draftFrom(activity), fits) : draftFrom(activity);
        setOriginal(activity);
        setDraft(opened);
        setSpots(String(opened.capacity));
        setCustomAge(fits ? fits.customAge : activity.minAge !== null && !AGE_PRESETS.includes(activity.minAge));
        // An address that was saved is the host's own wording: moving the pin must not replace it.
        addressIsAuto.current = fits ? fits.addressIsAuto : !(activity.address ?? '').trim();
        setPinMoney(fits?.money ?? null);
        setCurrencyWas(fits?.priceTypedIn ?? null);
        setKept(fits);
        setTouched(fits !== null);
      })
      .catch((err) => setLoadError(errorMessage(err)));
  }, [editId, me, draftKey]);

  // Once guests have joined they've agreed to this time, place and price, so those can no longer change.
  const locked = original !== null && original.capacity - original.spotsLeft > 0;
  // An activity keeps the currency it has for as long as its pin stays where it is saved. Anywhere else the server is asked.
  const pinIsSaved = original !== null && d.pos !== null && samePlace(d.pos, original) && d.country === null;
  const asksForMoney = d.pos !== null && !locked && !pinIsSaved;
  const baseCurrency = original?.currency ?? config.currency;
  const currency = asksForMoney ? (pinMoney?.currency ?? baseCurrency) : baseCurrency;
  const placeQuery = asksForMoney && !namingPin ? `lat=${d.pos!.lat}&lng=${d.pos!.lng}${d.country ? `&country=${d.country}` : ''}` : null;
  const shownCurrency = useRef(currency);
  shownCurrency.current = currency;
  const hasPrice = d.price.trim() !== '';
  const hasPriceNow = useRef(hasPrice);
  hasPriceNow.current = hasPrice;
  useEffect(() => {
    if (placeQuery === null) return;
    let stale = false;
    api<{ place: PlaceDTO }>(`/place?${placeQuery}`)
      .then(({ place }) => {
        if (stale) return;
        const before = shownCurrency.current;
        setPinMoney({ country: place.country, currency: place.currency });
        setPlaceAnswered(placeQuery);
        if (place.currency === before) return;
        // 12 dollars are not 12 yen: a price that is already typed has to be looked at again, and the form says so.
        // It was typed in the money the form showed then, however often the pin has moved since; back in a place
        // with that money, it is what was typed.
        setCurrencyWas((was) => {
          const typedIn = hasPriceNow.current ? (was ?? before) : null;
          return typedIn === place.currency ? null : typedIn;
        });
        const where = place.country ? ` in ${countryInSentence(place.country)}` : '';
        toast(`Your pin is${where}: prices here are in ${currencyName(place.currency, 'en')}.`, 'info');
      })
      // Without an answer the form keeps the money it shows. The server works it out again when the form is sent, and says so if it differs.
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [placeQuery, placeAsked, toast]);

  const priceCents = parseAmount(d.price, currency);
  // The price was typed in other money than the pin is in now, and has not been looked at since. Free is free in any money.
  const priceTypedIn = hasPrice && priceCents !== 0 && currencyWas !== null && currencyWas !== currency ? currencyWas : null;

  // The payment sheet names the listing fee, and stands for the price, in the money the form had when it opened.
  // Should that change under it (the pin was still being named when Continue was pressed), the sheet closes on the
  // form, which says what changed: nobody pays a fee that turned from yen into francs under their finger.
  const payingIn = useRef(currency);
  useEffect(() => {
    if (!paying || payingIn.current === currency) {
      payingIn.current = currency;
      return;
    }
    setPaying(false);
    setError(`This place pays in ${currencyName(currency, 'en')}, not ${currencyName(payingIn.current, 'en')}. Check the price, then continue.`);
    payingIn.current = currency;
  }, [paying, currency]);
  const priceLimits = { min: localAmount(config.minPriceCents, config.currency, currency), max: localAmount(config.maxPriceCents, config.currency, currency) };
  const listingFees = {
    standard: localAmount(config.listingFeeCents.standard, config.currency, currency),
    featured: localAmount(config.listingFeeCents.featured, config.currency, currency),
  };
  const fee = priceCents ? commissionCents(priceCents, config.commissionBps) : 0;
  const start = new Date(`${d.date}T${d.time}`);
  const startValid = !Number.isNaN(start.getTime());
  // While editing, the start and end go back exactly as they came unless the host touched them. An activity
  // that is already under way can then still have its description, photos or spots changed.
  const loaded = original ? draftFrom(original) : null;
  const timesKept = loaded !== null && d.date === loaded.date && d.time === loaded.time && d.durationMin === loaded.durationMin;

  // ---- Whose clock: times are typed on the host's own ----
  // That is the clock of the place for whoever posts where they are. What can be known about the clock at the pin
  // without asking anyone (see clockAtPlace) decides whether the form has to say so: the country is the one the
  // server named for this very pin, and where it has not answered yet only the sun speaks.
  const clockCountry = placeQuery !== null ? (placeAnswered === placeQuery ? (pinMoney?.country ?? null) : null) : d.pos && original && samePlace(d.pos, original) ? original.country : null;
  const ownClock = startValid ? -start.getTimezoneOffset() : 0;
  // While the pin and the times are the ones that were saved, the clock that was saved with them is the one there.
  const savedClock = original && timesKept && d.pos && samePlace(d.pos, original) ? (original.utcOffsetMinutes ?? null) : null;
  const pinClock = startValid && d.pos ? clockAtPlace(ownClock, { lng: d.pos.lng, country: clockCountry }, start.getTime(), savedClock) : 'same';
  const startIso = startValid ? start.toISOString() : '';
  // The start as the list will write it: on the clock at the pin where that is known to be another one than the host's.
  const previewStart = !startValid ? '' : typeof pinClock === 'number' ? formatStart({ startsAt: startIso, utcOffsetMinutes: pinClock }) : `${formatStart({ startsAt: startIso })}${pinClock === 'other' ? ' your time' : ''}`;
  const clockNote =
    !startValid || pinClock === 'same'
      ? null
      : typeof pinClock === 'number'
        ? `These are times on your own clock. At the pin it starts ${formatDateTime(startIso, pinClock)}.`
        : 'These are times on your own clock. The pin is in a place that keeps another one, so the hour there is different.';
  const listingFee = d.featured ? listingFees.featured : listingFees.standard;

  // ---- Where: address search, map pin, current location ----
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [searching, setSearching] = useState(false);
  /** The last search got no answer from the address service: that is said, and not that nothing was found. */
  const [searchLost, setSearchLost] = useState(false);
  const addressIsAuto = useRef(kept?.addressIsAuto ?? true);
  // Counts the times a place was chosen, so a slow answer about an earlier pin can be told apart.
  const picks = useRef(0);

  async function runSearch(e: { preventDefault(): void }) {
    e.preventDefault();
    if (query.trim().length < 3) return;
    setSearching(true);
    try {
      setPlaces(await searchAddress(config.geocoderUrl, query));
      setSearchLost(false);
    } catch {
      setPlaces([]);
      setSearchLost(true);
    } finally {
      setSearching(false);
    }
  }

  function choosePlace(p: Place) {
    picks.current++;
    setNamingPin(false);
    addressIsAuto.current = true;
    set({ pos: { lat: p.lat, lng: p.lng }, country: p.country, address: p.label.split(', ').slice(0, 3).join(', ') });
    setPlaces(null);
    setQuery('');
  }

  async function pickOnMap(pos: LatLng) {
    const mine = ++picks.current;
    // The country the search named belonged to the old pin.
    set({ pos, country: null });
    setNamingPin(true);
    // An address service that does not answer must not hold the form up: after a few seconds the pin goes without a name.
    const found = await reverseGeocode(config.geocoderUrl, pos.lat, pos.lng, typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(4000) : undefined);
    if (mine !== picks.current) return;
    setNamingPin(false);
    if (!found) return;
    // The country goes with the pin whoever wrote the address: it is what the currency is told by at a border.
    // The address is filled in for them, unless they've typed their own, and never over something typed while the answer was on its way.
    const address = found.address && addressIsAuto.current ? { address: found.address } : {};
    if (found.country || found.address) set({ ...(found.country ? { country: found.country } : {}), ...address });
  }

  function useMyLocation() {
    navigator.geolocation?.getCurrentPosition(
      (p) => void pickOnMap({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => toast("Couldn't get your location. Drop the pin by hand instead.", 'error'),
      { timeout: 8000 },
    );
  }

  // ---- What was typed is kept until it is sent ----
  // Only a form that differs from what it started as is worth keeping. Walking through the fields with the keyboard
  // touches some of them without changing anything, and a form brought back from that would claim somebody typed it.
  const untyped = loaded ?? blank;
  const changed = touched && asText(d, customAge) !== asText(untyped, untyped.minAge !== null && !AGE_PRESETS.includes(untyped.minAge));
  useEffect(() => {
    if (!touched || sent.current) return;
    if (changed) writeDraft(me, draftKey, keptOf(d, customAge, addressIsAuto.current, asksForMoney ? pinMoney : null, original, maybeSent.current, priceTypedIn));
    else dropDraft(me, draftKey);
  }, [touched, changed, d, customAge, asksForMoney, pinMoney, priceTypedIn, original, me, draftKey]);

  /** The form was sent: there is nothing left to keep, whatever is still on its way to the form. */
  function letGoOfDraft() {
    sent.current = true;
    dropDraft(me, draftKey);
  }

  /** Throw away what was typed: an empty form, or the activity as it is saved. */
  function startOver() {
    const base = original ? draftFrom(original) : blankDraft();
    dropDraft(me, draftKey);
    maybeSent.current = false;
    // An address still being looked up for the old pin has no business in the form that replaces it.
    picks.current++;
    setNamingPin(false);
    if (!original) setBlank(base);
    setDraft(base);
    setSpots(String(base.capacity));
    setCustomAge(base.minAge !== null && !AGE_PRESETS.includes(base.minAge));
    addressIsAuto.current = !base.address.trim();
    setKept(null);
    setPinMoney(null);
    setCurrencyWas(null);
    setTouched(false);
    setError(null);
    // The button that was pressed goes away with the note. Without this the keyboard would be left on nothing at all.
    titleField.current?.focus();
  }

  // ---- Submit ----
  function validate(): string | null {
    if (d.title.trim().length < 3) return 'Give your activity a title.';
    if (!d.category) return 'Pick a category.';
    if (!d.vibe) return 'Pick a vibe: calm, lively or active.';
    if (!startValid) return 'Pick a date and a start time.';
    if (!locked && !timesKept && start.getTime() < Date.now() - 10 * 60_000) return 'The start time is in the past.';
    if (!d.pos) return 'Drop a pin on the map so people can find you.';
    if (d.address.trim().length < 3) return 'Add an address or a meeting point.';
    if (spotsTyped === null) return 'Say how many spots there are: a whole number from 1 to 500.';
    if (priceCents === null) return `Enter the price as ${priceExample(currency)}.`;
    // An amount is never carried into other money by itself: 200 francs are not 200 yen.
    if (priceTypedIn !== null) return `The price was set in ${currencyName(priceTypedIn, 'en')}. Type it in ${currencyName(currency, 'en')}, or press "Keep ${money(priceCents, currency)}" under the price.`;
    if (priceCents !== 0 && (priceCents < priceLimits.min || priceCents > priceLimits.max)) {
      return `Make it free, or charge between ${money(priceLimits.min, currency)} and ${money(priceLimits.max, currency)}.`;
    }
    if (customAge && (d.minAge === null || d.minAge < config.minAccountAge || d.minAge > 99)) {
      return `Set the age limit to ${config.minAccountAge} or more — or choose "No limit".`;
    }
    return null;
  }

  function body() {
    const always = { title: d.title.trim(), description: d.description.trim(), category: d.category, vibe: d.vibe, tags: d.tags, capacity: d.capacity, photos: d.photos.map((p) => p.id) };
    if (locked) return always;
    return {
      ...always,
      lat: d.pos!.lat,
      lng: d.pos!.lng,
      // What the address search said about the country, and the money this form shows. The server decides
      // on the currency by itself, and sends the form back should it have shown another.
      ...(d.country ? { country: d.country } : {}),
      expectedCurrency: currency,
      address: d.address.trim(),
      hideExact: d.hideExact,
      startsAt: timesKept ? original!.startsAt : start.toISOString(),
      endsAt: timesKept ? original!.endsAt : new Date(start.getTime() + d.durationMin * 60_000).toISOString(),
      // Where the host is, the clock is this far ahead of UTC at the start. Ages are counted on that local day.
      // A pin in a country that keeps one clock, and not the host's, is sent with that clock: it is the one there.
      utcOffsetMinutes: typeof pinClock === 'number' ? pinClock : -start.getTimezoneOffset(),
      priceCents,
      security: d.security,
      minAge: d.minAge,
    };
  }

  async function submit() {
    const problem = validate();
    setError(problem);
    if (problem) return;
    if (editId === null) return setPaying(true);
    setSaving(true);
    try {
      await api(`/activities/${editId}`, { method: 'PATCH', body: body() });
      letGoOfDraft();
      toast('Changes saved.');
      navigate(`/a/${editId}`);
    } catch (err) {
      askAgainIfMoneyChanged(err);
      setError(errorMessage(err));
      setSaving(false);
    }
  }

  /**
   * The server found the pin in a country with other money than the form showed: ask it which, and show that.
   * The answer puts the note about the change next to the price, and the price has to be looked at before it is sent again.
   */
  function askAgainIfMoneyChanged(err: unknown): boolean {
    const changed = err instanceof ApiError && err.code === 'currency_changed';
    if (changed) setPlaceAsked((n) => n + 1);
    return changed;
  }

  async function publish(paymentMethod: string) {
    // From here until the answer is in, nobody can tell whether the activity is on the map. Should the page load anew
    // meanwhile, or the answer get lost on the way, the form comes back, and its note must not say it was never sent.
    const keep = () => writeDraft(me, draftKey, keptOf(d, customAge, addressIsAuto.current, asksForMoney ? pinMoney : null, original, maybeSent.current, priceTypedIn));
    maybeSent.current = true;
    keep();
    try {
      const res = await post<{ id: number }>('/activities', { ...body(), featured: d.featured, paymentMethod });
      letGoOfDraft();
      toast("You're on the map!");
      navigate(`/a/${res.id}`);
    } catch (err) {
      // An answer from the server means it did not go through. No answer at all leaves the question open.
      if (!(err instanceof ApiError && err.code === 'network')) {
        maybeSent.current = false;
        keep();
      }
      if (askAgainIfMoneyChanged(err)) {
        // The price and the fee on the payment sheet were in money this place does not pay in, and nothing was charged.
        // Paying again from the sheet would send the same number as an amount of the other money. So the sheet closes
        // on the form, which says what changed and has the host look at the price first.
        setPaying(false);
        setError(errorMessage(err));
        return;
      }
      throw err;
    }
  }

  if (editId !== null && !original) {
    return (
      <div className="page">
        <LoadState loading={!loadError} error={loadError} onRetry={() => window.location.reload()} />
      </div>
    );
  }

  const category = d.category ? categoryOf(d.category) : null;
  // The country is named only where the server has said which one this pin is in.
  const pinCountry = asksForMoney && pinMoney?.country ? countryInSentence(pinMoney.country) : null;
  const ages = AGE_PRESETS.filter((age) => age >= config.minAccountAge);
  const durations = DURATIONS.includes(d.durationMin) ? DURATIONS : [...DURATIONS, d.durationMin].sort((a, b) => a - b);

  return (
    <div className="page page--wide">
      <div className="pagebar">
        <Link to={editId ? `/a/${editId}` : '/'} className="backlink">
          <ArrowLeft size={18} aria-hidden /> {editId ? 'Activity' : 'Map'}
        </Link>
      </div>
      <h1 className="pagetitle">{editId ? 'Edit your activity' : 'Host an activity'}</h1>
      {!editId && <p className="lede">Short on people? Put your plans on the map and let them come to you.</p>}
      {locked && (
        <div className="callout">
          <Lock size={18} aria-hidden />
          <div>
            <strong>Guests have already joined</strong>
            <p>They signed up for this time, place, price and guest rules, so those are locked. You can still change the description, the photos, the tags and the number of spots.</p>
          </div>
        </div>
      )}
      {kept && (
        <div className="callout" role="status">
          <History size={18} aria-hidden />
          <div>
            <strong>{kept.maybeSent ? 'This may be on the map already' : editId ? 'Your changes from earlier are back' : 'Picking up where you left off'}</strong>
            <p>
              {kept.maybeSent ? (
                <>
                  A payment for it went off, and the answer never got here. Look at <Link to="/hosting">what you host</Link> before you pay again.
                </>
              ) : editId ? (
                'These are the changes you typed earlier and did not save.'
              ) : (
                'This is what you typed earlier and did not send.'
              )}
              {kept.photosLeftOut && (editId ? ' What you changed about the photos could not be kept.' : ' The photos could not be kept: add them again.')}{' '}
              <button type="button" className="link" onClick={startOver}>
                {editId ? 'Discard my changes' : 'Start over'}
              </button>
            </p>
          </div>
        </div>
      )}

      <Form className="hostform" onSubmit={submit} noValidate>
        <div className="hostform__main">
          <section className="card">
            <h2>What are you doing?</h2>
            <label className="field">
              <span>Title</span>
              <input ref={titleField} className="input" value={d.title} onChange={(e) => set({ title: e.target.value })} maxLength={80} placeholder="Rooftop party — need 15 more!" />
            </label>
            <div className="field">
              <span id="cat-label">Category</span>
              <div className="tiles" role="radiogroup" aria-labelledby="cat-label">
                {CATEGORIES.map((c) => (
                  <button type="button" key={c.id} role="radio" aria-checked={d.category === c.id} className={cx('tile', d.category === c.id && 'is-on')} onClick={() => set({ category: c.id })}>
                    <CategoryGlyph id={c.id} size={22} />
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
            <label className="field">
              <span>
                Description <small>optional</small>
              </span>
              <textarea className="input" rows={4} value={d.description} onChange={(e) => set({ description: e.target.value })} maxLength={2000} placeholder="What's the plan, what should people bring, who is it for?" />
            </label>
          </section>

          <section className="card">
            <h2>
              Photos <small>optional · free</small>
            </h2>
            <p className="muted">Show people the place. The first photo is the cover — it leads your page and shows in the list on the map. Up to {MAX_PHOTOS}, and you can change them any time.</p>
            <PhotoPicker photos={d.photos} onChange={(photos) => set({ photos })} />
          </section>

          <section className="card">
            <h2>What's the vibe?</h2>
            <p className="muted">People filter the map by this, so they find what they're in the mood for.</p>
            <div className="vibes" role="radiogroup" aria-label="Vibe">
              {VIBES.map((v) => (
                <button type="button" key={v.id} role="radio" aria-checked={d.vibe === v.id} className={cx('vibe', `vibe--${v.id}`, d.vibe === v.id && 'is-on')} onClick={() => set({ vibe: v.id })}>
                  <span className="vibe__icon" aria-hidden>
                    <VibeGlyph id={v.id} size={24} />
                  </span>
                  <strong>{v.label}</strong>
                  <span>{v.blurb}</span>
                </button>
              ))}
            </div>
            <div className="field">
              <span>
                Describe it <small>pick up to 8</small>
              </span>
              <div className="chipwrap">
                {TAGS.map((t) => {
                  const on = d.tags.includes(t.id);
                  return (
                    <button type="button" key={t.id} className={cx('chip', on && 'is-on')} aria-pressed={on} disabled={!on && d.tags.length >= 8} onClick={() => set({ tags: on ? d.tags.filter((x) => x !== t.id) : [...d.tags, t.id] })}>
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          <section className="card">
            <h2>When?</h2>
            <div className="grid3">
              <label className="field">
                <span>Date</span>
                <input className="input" type="date" value={d.date} min={localDate(new Date())} onChange={(e) => set({ date: e.target.value })} disabled={locked} />
              </label>
              <label className="field">
                <span>Starts</span>
                <input className="input" type="time" value={d.time} onChange={(e) => set({ time: e.target.value })} disabled={locked} />
              </label>
              <label className="field">
                <span>Lasts</span>
                <select className="input" value={d.durationMin} onChange={(e) => set({ durationMin: Number(e.target.value) })} disabled={locked}>
                  {durations.map((m) => (
                    <option key={m} value={m}>
                      {durationLabel(m)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {clockNote && <p className="fineprint clocknote">{clockNote}</p>}
          </section>

          <section className="card">
            <h2>Where?</h2>
            {!locked && (
              <>
                <p className="muted">Search for an address, or click the map to drop the pin. Drag the pin to fine-tune.</p>
                <div className="placesearch">
                  <div className="searchrow" role="search">
                    <label className="search">
                      <Search size={18} aria-hidden />
                      <input
                        type="search"
                        placeholder="Search for an address or place"
                        aria-label="Search for an address or place"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void runSearch(e);
                        }}
                      />
                    </label>
                    <button type="button" className="btn btn--ghost" onClick={runSearch} disabled={searching}>
                      {searching ? <Spinner /> : 'Search'}
                    </button>
                    {!sandboxed && (
                      <button type="button" className="btn btn--ghost" onClick={useMyLocation} title="Use my current location" aria-label="Use my current location">
                        <LocateFixed size={18} />
                      </button>
                    )}
                  </div>
                  {places && (
                    <ul className="places">
                      {places.length === 0 && <li className="muted">{searchLost ? "Can't reach the address search right now. Try again, or drop the pin by hand." : 'No matches. Try a different search, or drop the pin by hand.'}</li>}
                      {places.map((p) => (
                        <li key={`${p.lat},${p.lng}`}>
                          <button type="button" onClick={() => choosePlace(p)}>
                            {p.label}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}
            <PinMap pos={d.pos} onPick={locked ? undefined : pickOnMap} className="map-canvas--picker" />
            <label className="field">
              <span>Address or meeting point</span>
              <input
                className="input"
                value={d.address}
                onChange={(e) => {
                  addressIsAuto.current = e.target.value.trim() === '';
                  set({ address: e.target.value });
                }}
                maxLength={200}
                placeholder="12 Mercer St, 4th floor — ring “Maya”"
                disabled={locked}
              />
            </label>
            <label className="checkrow">
              <input type="checkbox" checked={d.hideExact} onChange={(e) => set({ hideExact: e.target.checked })} disabled={locked} />
              <span>
                <strong>
                  <EyeOff size={15} aria-hidden /> Keep the exact address private
                </strong>
                <small>The map shows the rough area only. Guests get the address once they've joined. Good for house parties.</small>
              </span>
            </label>
          </section>

          <section className="card">
            <h2>Guests & price</h2>
            <div className="grid2">
              <div className="field">
                <span id="cap-label">Spots for guests</span>
                <div className="stepper stepper--wide" role="group" aria-labelledby="cap-label">
                  <button type="button" onClick={() => setCapacity(Math.max(1, d.capacity - 1))} disabled={d.capacity <= 1} aria-label="Fewer spots">
                    <Minus size={16} />
                  </button>
                  <input
                    className="stepper__input"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={500}
                    value={spots}
                    aria-labelledby="cap-label"
                    onChange={(e) => {
                      // Nothing is corrected while typing: an empty field has to stay empty until the new number is in.
                      const text = e.target.value;
                      const n = Number(text);
                      setSpots(text);
                      if (/^\d+$/.test(text.trim()) && n >= 1 && n <= 500) set({ capacity: n });
                      else setError(null);
                    }}
                    onBlur={() => {
                      // On leaving the field it shows a number that counts: what was typed brought into range, or else the last good one.
                      const n = Math.round(Number(spots));
                      setCapacity(spots.trim() !== '' && Number.isFinite(n) ? Math.min(500, Math.max(1, n)) : d.capacity);
                    }}
                  />
                  <button type="button" onClick={() => setCapacity(Math.min(500, d.capacity + 1))} disabled={d.capacity >= 500} aria-label="More spots">
                    <Plus size={16} />
                  </button>
                </div>
              </div>
              <label className="field">
                <span>
                  Price per person <small>leave empty for free</small>
                </span>
                <div className="moneyinput">
                  <span aria-hidden>{currency}</span>
                  <input
                    className="input"
                    inputMode={currencyDecimals(currency) === 0 ? 'numeric' : 'decimal'}
                    value={d.price}
                    onChange={(e) => {
                      set({ price: e.target.value });
                      // Whoever types the price again has seen which money it is in.
                      setCurrencyWas(null);
                    }}
                    placeholder="0"
                    disabled={locked}
                    aria-describedby={priceTypedIn !== null ? 'price-money price-fix' : 'price-money'}
                    aria-invalid={priceTypedIn !== null && priceCents === null ? true : undefined}
                  />
                </div>
              </label>
            </div>
            {priceTypedIn !== null ? (
              <div className="moneynote moneynote--changed">
                <Banknote size={16} aria-hidden />
                <div>
                  <p id="price-money" role="status">
                    <strong>The price is now in {currencyName(currency, 'en')}</strong>, not {currencyName(priceTypedIn, 'en')}
                    {pinCountry ? `: your pin is in ${pinCountry}` : ''}. Check the amount.
                  </p>
                  {priceCents === null ? (
                    // What was typed is no amount of this money at all: say so here and now, not only when the form is sent.
                    <p id="price-fix">
                      {d.price.trim()} cannot be a price in {currencyName(currency, 'en')}. Type {priceExample(currency)}.
                    </p>
                  ) : (
                    // The number is a price in this money too, but hardly the one that was meant. What it was, and the two ways on.
                    <>
                      <p id="price-fix">
                        {d.price.trim()} was set in {currencyName(priceTypedIn, 'en')}. Type the price in {currencyName(currency, 'en')}, or keep the number.
                      </p>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => {
                          setCurrencyWas(null);
                          setError(null);
                        }}
                      >
                        Keep {money(priceCents, currency)}
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <p id="price-money" className="moneynote">
                <Banknote size={16} aria-hidden />
                <span>
                  {d.pos === null
                    ? `Prices are in the money of the place. Drop the pin and this follows it; until then it is ${currencyName(currency, 'en')}.`
                    : pinCountry
                      ? `Your pin is in ${pinCountry}, so guests pay in ${currencyName(currency, 'en')}.`
                      : `Guests pay in ${currencyName(currency, 'en')}.`}
                </span>
              </p>
            )}
            {priceCents !== null && priceCents > 0 && (
              <ul className="breakdown" aria-label="What you earn">
                <li>
                  <span>Each guest pays</span>
                  <span>{money(priceCents, currency)}</span>
                </li>
                <li>
                  <span>OTS keeps {config.commissionBps / 100}%</span>
                  <span>− {money(fee, currency)}</span>
                </li>
                <li className="breakdown__total">
                  <span>You get per guest</span>
                  <span>{money(priceCents - fee, currency)}</span>
                </li>
                <li className="muted">
                  <span>If all {plural(d.capacity, 'spot')} fill</span>
                  <span>{money((priceCents - fee) * d.capacity, currency)}</span>
                </li>
              </ul>
            )}

            <div className="field">
              <span id="sec-label">Who can join?</span>
              <div className="choices" role="radiogroup" aria-labelledby="sec-label">
                <button type="button" role="radio" aria-checked={d.security === 'open'} className={cx('choice', d.security === 'open' && 'is-on')} onClick={() => { set({ security: 'open', minAge: null }); setCustomAge(false); }} disabled={locked}>
                  <Users size={20} aria-hidden />
                  <strong>Open</strong>
                  <span>Anyone with an OTS account can join.</span>
                </button>
                <button type="button" role="radio" aria-checked={d.security === 'verified'} className={cx('choice', d.security === 'verified' && 'is-on')} onClick={() => set({ security: 'verified' })} disabled={locked}>
                  <ShieldCheck size={20} aria-hidden />
                  <strong>ID-verified only</strong>
                  <span>Only people who've scanned their ID. You see each guest's legal name, so you know exactly who was there.</span>
                </button>
              </div>
            </div>

            <div className="field">
              <span id="age-label">
                Age limit <small>checked against each guest's scanned ID</small>
              </span>
              <div className="segmented" role="group" aria-labelledby="age-label">
                <button type="button" className={cx(d.minAge === null && !customAge && 'is-on')} aria-pressed={d.minAge === null && !customAge} disabled={locked} onClick={() => { set({ minAge: null }); setCustomAge(false); }}>
                  No limit
                </button>
                {ages.map((age) => (
                  <button type="button" key={age} className={cx(d.minAge === age && !customAge && 'is-on')} aria-pressed={d.minAge === age && !customAge} disabled={locked} onClick={() => { set({ minAge: age, security: 'verified' }); setCustomAge(false); }}>
                    {age}+
                  </button>
                ))}
                <button type="button" className={cx(customAge && 'is-on')} aria-pressed={customAge} disabled={locked} onClick={() => { set({ minAge: d.minAge ?? config.minAccountAge, security: 'verified' }); setCustomAge(true); }}>
                  Other
                </button>
              </div>
              {customAge && (
                <label className="agecustom">
                  Guests must be at least
                  <input className="input" type="number" min={config.minAccountAge} max={99} value={d.minAge ?? ''} disabled={locked} aria-label="Minimum age" onChange={(e) => set({ minAge: e.target.value === '' ? null : Math.round(Number(e.target.value)) })} />
                  years old
                </label>
              )}
              {d.minAge !== null && <p className="fineprint">Anyone younger than {d.minAge} on the day can't join — not on their own and not with a group. An age limit switches on ID-verified guests, because the ID is how the age is checked.</p>}
            </div>
          </section>
        </div>

        <aside className="hostform__side">
          <div className="card summary">
            <span className="eyebrow">Preview</span>
            <div className="summary__preview">
              {d.photos[0] ? (
                <span className="acard__thumb">
                  <img src={d.photos[0].url} alt="" />
                </span>
              ) : (
                <span className={cx('caticon', `caticon--${d.vibe || 'none'}`)} aria-hidden>
                  {category ? <CategoryGlyph id={category.id} size={24} /> : <MapPin size={24} />}
                </span>
              )}
              <div>
                <strong>{d.title.trim() || 'Your activity'}</strong>
                <span className="muted">{startValid ? `${previewStart} · ${durationLabel(d.durationMin)}` : 'Pick a time'}</span>
                <div className="tags">
                  {d.vibe && <VibeChip vibe={d.vibe} />}
                  <span className="tag">{priceCents === null ? 'Price?' : priceCents ? money(priceCents, currency) : 'Free'}</span>
                  <span className="tag">{plural(d.capacity, 'spot')}</span>
                  {d.minAge !== null && <span className="tag tag--age">{d.minAge}+</span>}
                </div>
              </div>
            </div>

            {editId === null && (
              <div className="field">
                <span id="tier-label">Put it on the map</span>
                <div className="choices choices--stack" role="radiogroup" aria-labelledby="tier-label">
                  <button type="button" role="radio" aria-checked={!d.featured} className={cx('choice choice--row', !d.featured && 'is-on')} onClick={() => set({ featured: false })}>
                    <strong>Standard · {money(listingFees.standard, currency)}</strong>
                    <span>A pin on the map until your activity ends.</span>
                  </button>
                  <button type="button" role="radio" aria-checked={d.featured} className={cx('choice choice--row', d.featured && 'is-on')} onClick={() => set({ featured: true })}>
                    <strong>
                      <Star size={14} fill="currentColor" aria-hidden /> Featured · {money(listingFees.featured, currency)}
                    </strong>
                    <span>A highlighted pin, and first in the list.</span>
                  </button>
                </div>
              </div>
            )}

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button className="btn btn--primary btn--block btn--lg" disabled={saving}>
              {saving && <Spinner />}
              {editId === null ? `Continue · ${money(listingFee, currency)}` : 'Save changes'}
            </button>
            {editId === null && <p className="fineprint">You pay the listing fee once. Guests pay you the price you set, minus OTS's {config.commissionBps / 100}%.</p>}
          </div>
        </aside>
      </Form>

      {paying && (
        <PaymentSheet
          title="Put it on the map"
          lines={[{ label: `${d.featured ? 'Featured' : 'Standard'} listing · ${d.title.trim()}`, cents: listingFee }]}
          currency={currency}
          confirmLabel={`Pay ${money(listingFee, currency)} & publish`}
          onPay={publish}
          onClose={() => setPaying(false)}
        />
      )}
    </div>
  );
}

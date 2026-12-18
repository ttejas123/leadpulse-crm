import { useSyncExternalStore } from 'react';

/**
 * Display currency: each person can choose a country, and amounts are then shown converted into
 * that country's currency (marked "≈"), formatted the way that country writes numbers.
 *
 * This is display only. Deals keep the currency they were entered in; edit forms, exports, reports
 * filters and targets still use the real currency. Conversion uses daily reference rates from the
 * European Central Bank (via frankfurter.dev, no key needed), cached for 12 hours, with built-in
 * approximate rates as a fallback when the rates cannot be fetched.
 */

export interface Country {
  code: string;
  name: string;
  currency: string;
  locale: string;
}

export const COUNTRIES: Country[] = [
  { code: 'IN', name: 'India', currency: 'INR', locale: 'en-IN' },
  { code: 'GB', name: 'United Kingdom', currency: 'GBP', locale: 'en-GB' },
  { code: 'US', name: 'United States', currency: 'USD', locale: 'en-US' },
  { code: 'AE', name: 'United Arab Emirates', currency: 'AED', locale: 'en-AE' },
  { code: 'SG', name: 'Singapore', currency: 'SGD', locale: 'en-SG' },
  { code: 'CH', name: 'Switzerland', currency: 'CHF', locale: 'de-CH' },
  { code: 'DE', name: 'Germany', currency: 'EUR', locale: 'de-DE' },
  { code: 'FR', name: 'France', currency: 'EUR', locale: 'fr-FR' },
  { code: 'IE', name: 'Ireland', currency: 'EUR', locale: 'en-IE' },
  { code: 'NL', name: 'Netherlands', currency: 'EUR', locale: 'nl-NL' },
  { code: 'ES', name: 'Spain', currency: 'EUR', locale: 'es-ES' },
  { code: 'AU', name: 'Australia', currency: 'AUD', locale: 'en-AU' },
  { code: 'CA', name: 'Canada', currency: 'CAD', locale: 'en-CA' },
  { code: 'JP', name: 'Japan', currency: 'JPY', locale: 'ja-JP' },
];

/** Units of each currency per 1 US dollar. */
export interface Rates {
  date: string | null;
  source: 'ecb' | 'built-in';
  rates: Record<string, number>;
  fetchedAt?: number;
}

// The UAE dirham is pegged to the US dollar; the ECB does not publish it.
const AED_PER_USD = 3.6725;
/** Rough rates used only until live rates arrive or if they cannot be fetched. */
const BUILT_IN: Rates = {
  date: null,
  source: 'built-in',
  rates: { USD: 1, EUR: 0.86, GBP: 0.75, CHF: 0.8, INR: 89, SGD: 1.29, AED: AED_PER_USD, AUD: 1.52, CAD: 1.38, JPY: 150 },
};

const PREF_KEY = 'leadpulse.display-country.v1';
const RATES_KEY = 'leadpulse.fx-rates.v1';
const RATES_TTL = 12 * 60 * 60 * 1000;
const RATES_URL = 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP,CHF,INR,SGD,AUD,CAD,JPY';

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function loadCountry(): string {
  const c = read<string>(PREF_KEY);
  return typeof c === 'string' && COUNTRIES.some((x) => x.code === c) ? c : '';
}

function loadRates(): Rates {
  const r = read<Rates>(RATES_KEY);
  return r && r.source === 'ecb' && r.rates && typeof r.rates === 'object' ? { ...r, rates: { ...BUILT_IN.rates, ...r.rates } } : BUILT_IN;
}

export interface DisplayState {
  /** '' means "show amounts as entered" (no conversion). */
  country: string;
  rates: Rates;
}

let state: DisplayState = { country: loadCountry(), rates: loadRates() };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const getDisplay = () => state;
export function subscribeDisplay(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function useDisplayCurrency() {
  return useSyncExternalStore(subscribeDisplay, getDisplay, getDisplay);
}

export function setDisplayCountry(code: string) {
  const country = COUNTRIES.some((c) => c.code === code) ? code : '';
  state = { ...state, country };
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(country));
  } catch {
    /* private mode: the choice lasts for this visit */
  }
  emit();
  if (country) void refreshRates();
}

let inflight: Promise<void> | null = null;
/** Fetches today's reference rates unless fresh ones are cached. Failures keep the current rates. */
export function refreshRates(force = false): Promise<void> {
  const r = state.rates;
  if (!force && r.source === 'ecb' && r.fetchedAt && Date.now() - r.fetchedAt < RATES_TTL) return Promise.resolve();
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const res = await fetch(RATES_URL, { credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!res.ok) return;
      const body = (await res.json()) as { date?: unknown; rates?: Record<string, unknown> };
      const rates: Record<string, number> = { USD: 1, AED: AED_PER_USD };
      for (const [k, v] of Object.entries(body.rates ?? {})) if (/^[A-Z]{3}$/.test(k) && typeof v === 'number' && v > 0 && Number.isFinite(v)) rates[k] = v;
      if (Object.keys(rates).length < 4) return;
      const next: Rates = { date: typeof body.date === 'string' ? body.date.slice(0, 10) : null, source: 'ecb', rates: { ...BUILT_IN.rates, ...rates }, fetchedAt: Date.now() };
      state = { ...state, rates: next };
      try {
        localStorage.setItem(RATES_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      emit();
    } catch {
      /* offline or blocked: keep the rates we have */
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** The chosen country, or null when amounts are shown as entered. */
export function displayTarget(): Country | null {
  return COUNTRIES.find((c) => c.code === state.country) ?? null;
}

const digitsCache = new Map<string, number>();
/** Decimal places a currency uses (2 for most, 0 for JPY). */
export function minorDigits(currency: string): number {
  let d = digitsCache.get(currency);
  if (d === undefined) {
    try {
      d = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
    } catch {
      d = 2;
    }
    digitsCache.set(currency, d);
  }
  return d;
}

/** Converts an amount in major units; null when either currency has no rate. */
export function convertMajor(amount: number, from: string, to: string, rates: Rates = state.rates): number | null {
  if (from === to) return amount;
  const rf = rates.rates[from];
  const rt = rates.rates[to];
  if (!rf || !rt) return null;
  return (amount / rf) * rt;
}

export function ratesLabel(r: Rates = state.rates): string {
  if (r.source === 'ecb') {
    const when = r.date ? new Date(`${r.date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : 'today';
    return `European Central Bank reference rates, ${when}`;
  }
  return 'Built-in approximate rates (live rates could not be loaded)';
}

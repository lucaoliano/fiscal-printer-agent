import { MESSAGES } from './messages';

/**
 * Messages shown to people (shop staff, the web app's operator) exist in Italian and English.
 * This module is dependency-free (no Electron, no Node) so the agent core, the main process and the
 * settings window share it. The locale is always passed in explicitly: nothing here reads globals.
 */
export type Locale = 'it' | 'en';

export const LOCALES: readonly Locale[] = ['it', 'en'];

/** Language of the HTTP API when the client does not ask for another one. */
export const DEFAULT_LOCALE: Locale = 'it';

export type MessageKey = keyof typeof MESSAGES;

/** `{name}` placeholders of a template, as a union of names. */
export type Placeholders<S extends string> =
  S extends `${string}{${infer P}}${infer R}` ? P | Placeholders<R> : never;

type ParamNames<K extends MessageKey> = Placeholders<
  (typeof MESSAGES)[K]['it']
>;

/** A parameter is plain text, a number or another message (rendered in the same language). */
export type Param = string | number | MessageRef;

export interface MessageRef {
  readonly key: MessageKey;
  readonly params?: Readonly<Record<string, Param>>;
}

type Args<K extends MessageKey> = [ParamNames<K>] extends [never]
  ? []
  : [params: Record<ParamNames<K>, Param>];

/** A message key with its parameters, to be rendered later (at the edge) in the right language. */
export function msg<K extends MessageKey>(
  key: K,
  ...args: Args<K>
): MessageRef {
  const params = args[0] as Record<string, Param> | undefined;
  return params === undefined ? { key } : { key, params };
}

export function render(locale: Locale, ref: MessageRef): string {
  const template: string = MESSAGES[ref.key][locale];
  // Single pass: text coming from parameters is never expanded again.
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    const value = ref.params?.[name];
    if (value === undefined) return placeholder;
    return typeof value === 'object' ? render(locale, value) : String(value);
  });
}

export function t<K extends MessageKey>(
  locale: Locale,
  key: K,
  ...args: Args<K>
): string {
  return render(locale, msg(key, ...args));
}

/**
 * Base of the errors whose text reaches a person. `message` is the Italian text (logs, journal, default API
 * language); `localize` renders the same message in another language. A plain string stays as it is in every
 * language (text that comes from outside, or from a test).
 */
export class LocalizedError extends Error {
  readonly ref: MessageRef | undefined;

  constructor(message: string | MessageRef, options?: ErrorOptions) {
    super(
      typeof message === 'string' ? message : render(DEFAULT_LOCALE, message),
      options,
    );
    this.ref = typeof message === 'string' ? undefined : message;
  }

  localize(locale: Locale): string {
    return this.ref ? render(locale, this.ref) : this.message;
  }
}

/** Text of any error for a person: localized when the error carries a message key. */
export function errorText(e: unknown, locale: Locale): string | undefined {
  if (e instanceof LocalizedError) return e.localize(locale);
  return e instanceof Error ? e.message : undefined;
}

/**
 * First supported language of a preference list (system languages, most preferred first): Italian when it comes
 * first, English otherwise (also when nothing is supported or the list is empty).
 */
export function resolveSystemLocale(
  candidates: readonly (string | undefined | null)[],
): Locale {
  for (const c of candidates) {
    const primary = primaryTag(c);
    if (primary === 'it') return 'it';
    if (primary === 'en') return 'en';
  }
  return 'en';
}

function primaryTag(tag: string | undefined | null): string {
  return typeof tag === 'string'
    ? (tag.trim().toLowerCase().split(/[-_]/)[0] ?? '')
    : '';
}

const MAX_ACCEPT_LANGUAGE_LENGTH = 512;
const MAX_ACCEPT_LANGUAGE_ENTRIES = 20;

/**
 * Language of an HTTP response from the `Accept-Language` request header. Italian is the default: English only
 * when the best supported language the client asks for (highest q-value, then first listed) is `en`.
 * Never throws: a missing, oversized or malformed header gives Italian.
 */
export function localeFromAcceptLanguage(header: unknown): Locale {
  if (typeof header !== 'string' || header.length > MAX_ACCEPT_LANGUAGE_LENGTH)
    return DEFAULT_LOCALE;
  let best: { locale: Locale; q: number } | null = null;
  const entries = header.split(',', MAX_ACCEPT_LANGUAGE_ENTRIES);
  for (const entry of entries) {
    const [range, ...params] = entry.split(';');
    const primary = primaryTag(range);
    if (primary !== 'it' && primary !== 'en') continue;
    if (!/^[A-Za-z]{2,8}([-_][A-Za-z0-9]{1,8})*$/.test(range.trim())) continue;
    let q = 1;
    let valid = true;
    for (const p of params) {
      const m = /^\s*q\s*=\s*(\d(?:\.\d{0,3})?)\s*$/i.exec(p);
      if (m) {
        q = Number(m[1]);
        if (q > 1) valid = false;
      } else if (p.trim() !== '') valid = false;
    }
    if (!valid || q <= 0) continue;
    if (best === null || q > best.q) best = { locale: primary, q };
  }
  return best?.locale ?? DEFAULT_LOCALE;
}

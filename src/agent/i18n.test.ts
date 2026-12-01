import { CustomFiscalError } from '@lucaoliano/custom-fiscal-printer';
import { describe, expect, it } from 'vitest';
import { printerErrorMessage } from './drivers/custom';
import {
  LOCALES,
  LocalizedError,
  errorText,
  localeFromAcceptLanguage,
  msg,
  render,
  resolveSystemLocale,
  t,
} from './i18n';
import { MESSAGES } from './messages';
import { ValidationError } from './validation';

const placeholders = (s: string) =>
  [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);

describe('catalogo dei messaggi', () => {
  const entries = Object.entries(MESSAGES) as [
    string,
    { it: string; en: string },
  ][];

  it('ogni chiave ha italiano e inglese non vuoti', () => {
    for (const [key, entry] of entries) {
      for (const locale of LOCALES) {
        expect(entry[locale].trim(), `${key} (${locale})`).not.toBe('');
      }
    }
  });

  it('italiano e inglese usano gli stessi segnaposto', () => {
    for (const [key, entry] of entries) {
      expect(placeholders(entry.en).sort(), key).toEqual(
        placeholders(entry.it).sort(),
      );
    }
  });

  it('nessuna parentesi graffa sbilanciata nei testi', () => {
    for (const [key, entry] of entries) {
      for (const locale of LOCALES) {
        const stripped = entry[locale].replace(/\{\w+\}/g, '');
        expect(stripped, `${key} (${locale})`).not.toMatch(/[{}]/);
      }
    }
  });

  it('i testi inglesi non contengono nomi interni', () => {
    for (const [key, entry] of entries) {
      expect(entry.en, key).not.toMatch(
        /NOT_CONFIGURED|UNKNOWN_OUTCOME|undefined|\[object/,
      );
    }
  });
});

describe('render', () => {
  it('sostituisce i parametri e i messaggi annidati nella stessa lingua', () => {
    const ref = msg('validation.unknownField', {
      what: msg('validation.request'),
      field: 'x',
    });
    expect(render('it', ref)).toBe('Richiesta: campo non previsto «x».');
    expect(render('en', ref)).toBe('Request: unexpected field «x».');
  });

  it('non espande i segnaposto contenuti nei valori (testo ostile)', () => {
    const out = t('en', 'validation.unknownField', {
      what: '{field}',
      field: '$& {what} $1',
    });
    expect(out).toBe('{field}: unexpected field «$& {what} $1».');
  });

  it('un errore con chiave si rende in italiano di default e in inglese su richiesta', () => {
    const e = new ValidationError(
      msg('validation.controlChars', { what: 'a' }),
    );
    expect(e.message).toBe('a: contiene caratteri non stampabili.');
    expect(e.localize('en')).toBe('a: contains non-printable characters.');
    expect(errorText(e, 'en')).toBe(e.localize('en'));
  });

  it('un errore con testo semplice resta uguale in ogni lingua', () => {
    const e = new LocalizedError('testo esterno');
    expect(e.localize('en')).toBe('testo esterno');
    expect(errorText(new Error('x'), 'en')).toBe('x');
    expect(errorText('non un errore', 'en')).toBeUndefined();
  });
});

describe('resolveSystemLocale', () => {
  it.each([
    [['it-IT'], 'it'],
    [['it'], 'it'],
    [['IT_it'], 'it'],
    [['en-US'], 'en'],
    [['fr-FR'], 'en'],
    [[], 'en'],
    [[undefined, null, ''], 'en'],
    [['it-IT', 'en-US'], 'it'],
    [['en-US', 'it-IT'], 'en'],
    [['fr-FR', 'it-IT'], 'it'],
    [['italiano'], 'en'],
  ] as const)('%j -> %s', (candidates, expected) => {
    expect(resolveSystemLocale(candidates)).toBe(expected);
  });
});

describe('localeFromAcceptLanguage', () => {
  it.each([
    [undefined, 'it'],
    ['', 'it'],
    ['it', 'it'],
    ['it-IT,it;q=0.9,en;q=0.8', 'it'],
    ['en', 'en'],
    ['EN', 'en'],
    ['en-US', 'en'],
    ['en-US,en;q=0.9', 'en'],
    ['en-US,en;q=0.9,it;q=0.5', 'en'],
    ['it;q=0.5, en;q=0.9', 'en'],
    ['en;q=0.5, it;q=0.9', 'it'],
    ['it, en', 'it'],
    ['fr', 'it'],
    ['fr-FR,fr;q=0.9', 'it'],
    ['fr, en;q=0.8', 'en'],
    ['*', 'it'],
    ['en;q=0', 'it'],
    ['en;q=abc', 'it'],
    ['en;q=1.5', 'it'],
    ['en;q=-1', 'it'],
    ['en;x=1', 'it'],
    [';;;,,,', 'it'],
    ['e n', 'it'],
    ['english', 'it'],
    ['en-', 'it'],
    ['<script>', 'it'],
    ['en\u0000', 'it'],
    ['x'.repeat(600), 'it'],
    [`en,${'x,'.repeat(300)}`, 'it'],
    [['en'], 'it'],
    [42, 'it'],
    [null, 'it'],
  ] as const)('%j -> %s', (header, expected) => {
    expect(localeFromAcceptLanguage(header)).toBe(expected);
  });

  it('con tante voci guarda solo le prime (nessun costo illimitato)', () => {
    const header = `${'fr,'.repeat(30)}en`;
    expect(header.length).toBeLessThan(512);
    expect(localeFromAcceptLanguage(header)).toBe('it');
  });
});

describe('errori del registratore tradotti', () => {
  it('in italiano il testo è identico a quello della libreria, per ogni codice', () => {
    for (let code = 0; code <= 120; code++) {
      for (const extended of [undefined, 7]) {
        const e = new CustomFiscalError(code, 'raw', 'cmd', extended);
        expect(
          render('it', printerErrorMessage(e)),
          `${code}/${extended}`,
        ).toBe(e.message);
      }
    }
  });

  it('in inglese non resta testo italiano di libreria', () => {
    const e = new CustomFiscalError(16, 'raw', 'cmd', 3);
    expect(render('en', printerErrorMessage(e))).toBe(
      'Out of paper [Extended code: 3]',
    );
  });
});

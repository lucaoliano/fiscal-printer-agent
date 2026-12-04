import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOCALES, render, type MessageKey } from '../i18n';
import { createCustomDescriptor, BAUD_RATES } from './custom';
import {
  CUSTOM_DRIVER_ID,
  MAX_IMPORT_BYTES,
  defaultPaymentChoice,
  RxImportError,
  parseRxImport,
  proposalFormValues,
  toImportView,
  type RxImportProposal,
} from './custom-rx-import';

/** Synthetic export (LF, no BOM): fictitious values only. */
const FIXTURE = readFileSync(
  new URL('./fixtures/rx-export-synthetic.xml', import.meta.url),
  'utf8',
);
const FIXTURE_HOST = '192.168.1.50';
const enc = (s: string) => new TextEncoder().encode(s);
const parse = (xml: string) => parseRxImport(enc(xml));

/** Changes the value (`defaultValue`) of the parameter with that id and family. */
function setParam(xml: string, id: number, family: string, value: string) {
  const re = new RegExp(
    `(<id>${id}</id>\\s*<familyCode>${family}</familyCode>[\\s\\S]*?<defaultValue>)[^<]*(</defaultValue>)`,
  );
  expect(re.test(xml)).toBe(true);
  return xml.replace(re, `$1${value}$2`);
}

function errorKey(input: Uint8Array | string): MessageKey {
  try {
    parseRxImport(typeof input === 'string' ? enc(input) : input);
  } catch (e) {
    expect(e).toBeInstanceOf(RxImportError);
    const ref = (e as RxImportError).ref;
    expect(ref).toBeDefined();
    // the error never carries file content
    for (const locale of LOCALES) {
      const text = (e as RxImportError).localize(locale);
      expect(text).not.toContain(FIXTURE_HOST);
    }
    return ref!.key;
  }
  throw new Error('expected an RxImportError');
}

const keys = (p: RxImportProposal) => p.notices.map((n) => n.ref.key);
const warnsAbout = (p: RxImportProposal, key: MessageKey) =>
  p.notices.some((n) => n.ref.key === key);

describe('parseRxImport: synthetic file', () => {
  it('proposes connection and protocol; payment candidates but no payment index', () => {
    const p = parse(FIXTURE);
    expect(p).toMatchObject({
      connectionOptions: ['tcp'],
      host: FIXTURE_HOST,
      port: 9100,
      protocol: 'custom',
    });
    expect(p.cardPaymentId).toBeUndefined();
    expect(p.baudRate).toBeUndefined(); // serial is not an option with channel 5
  });

  it('payment candidates: enabled, index 1..10, collected, not credit; electronic flag shown', () => {
    const p = parse(FIXTURE);
    expect(p.paymentCandidates.map((c) => c.id)).toEqual([1, 2, 3, 8, 9, 10]);
    expect(p.paymentCandidates.find((c) => c.id === 3)).toEqual({
      id: 3,
      description: 'CARTA DI CREDITO',
      electronic: true,
    });
    expect(p.paymentCandidates.find((c) => c.id === 10)?.electronic).toBe(
      false,
    );
    expect(warnsAbout(p, 'import.warn.paymentsQuestion')).toBe(true);
  });

  it('reads by id AND familyCode: the same id in another family is ignored', () => {
    const other = setParam(FIXTURE, 65, '917', '10.99.99.99');
    expect(parse(other).host).toBe(FIXTURE_HOST);
    const changed = setParam(FIXTURE, 65, '911', '192.168.1.77');
    expect(parse(changed).host).toBe('192.168.1.77');
  });

  it('a parameter whose description is not the expected one is not trusted', () => {
    const xml = FIXTURE.replace(
      /(<id>121<\/id>[\s\S]*?<description>)PROTOCOLLO/,
      '$1ALTRO',
    );
    const p = parse(xml);
    expect(p.protocol).toBeUndefined();
    expect(warnsAbout(p, 'import.warn.valueInvalid')).toBe(true);
  });

  it('accepts UTF-8 with BOM, without BOM and with CRLF', () => {
    const base = parse(FIXTURE);
    const crlf = FIXTURE.replace(/\n/g, '\r\n');
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...enc(crlf)]);
    expect(parseRxImport(bom)).toEqual(base);
    expect(parse(crlf)).toEqual(base);
    expect(parse(FIXTURE)).toEqual(base);
  });

  it('accepts a file without the XML declaration and numeric references / predefined entities', () => {
    const noDecl = FIXTURE.replace(/^<\?xml[^>]*\?>\n/, '');
    expect(parse(noDecl).host).toBe(FIXTURE_HOST);
    const withRefs = FIXTURE.replace(
      '|1|CONTANTI|',
      '|1|CONT&#65;NTI &amp; &lt;&gt;&quot;&apos;|',
    );
    expect(
      parse(withRefs).paymentCandidates.find((c) => c.id === 1)?.description,
    ).toBe('CONTANTI & <>"\'');
  });

  it('drops <imageData> without reading it (even with content that would not be valid elsewhere)', () => {
    const big = FIXTURE.replace(
      '<imageDataBPP>1</imageDataBPP>',
      `<imageDataBPP>${'x'.repeat(50_000)}</imageDataBPP>`,
    );
    expect(parse(big).host).toBe(FIXTURE_HOST);
  });

  it('unknown printer model and unknown version: still read, the version is flagged', () => {
    const model = FIXTURE.replace('Modello Prova', 'Modello Sconosciuto 9');
    expect(keys(parse(model))).not.toContain('import.warn.version');
    const version = FIXTURE.replace('version="4"', 'version="9"');
    const p = parse(version);
    expect(keys(p)).toContain('import.warn.version');
    expect(p.host).toBe(FIXTURE_HOST);
    expect(keys(parse(FIXTURE.replace(' version="4"', '')))).toContain(
      'import.warn.version',
    );
  });
});

describe('parseRxImport: hostile files', () => {
  it('empty file and whitespace only', () => {
    expect(errorKey(new Uint8Array())).toBe('import.err.empty');
    expect(errorKey('   \n ')).toBe('import.err.empty');
    expect(errorKey(new Uint8Array([0xef, 0xbb, 0xbf]))).toBe(
      'import.err.empty',
    );
  });

  it('bigger than 2 MB', () => {
    expect(errorKey(new Uint8Array(MAX_IMPORT_BYTES + 1).fill(32))).toBe(
      'import.err.tooLarge',
    );
  });

  it('encoding other than UTF-8 declared', () => {
    for (const encoding of ['iso-8859-1', 'UTF-16', 'windows-1252', 'utf-80']) {
      expect(
        errorKey(FIXTURE.replace('encoding="utf-8"', `encoding="${encoding}"`)),
      ).toBe('import.err.encoding');
    }
    expect(
      parse(FIXTURE.replace('encoding="utf-8"', "encoding='UTF-8'")).host,
    ).toBe(FIXTURE_HOST);
  });

  it('invalid UTF-8 and UTF-16 bytes', () => {
    const bad = new Uint8Array([
      ...enc('<root>'),
      0xc3,
      0x28,
      ...enc('</root>'),
    ]);
    expect(errorKey(bad)).toBe('import.err.encoding');
    const utf16 = new Uint8Array([0xff, 0xfe, 0x3c, 0x00, 0x72, 0x00]);
    expect(errorKey(utf16)).toBe('import.err.binary'); // NUL byte comes first
    expect(errorKey(new Uint8Array([0xff, 0xfe, 0x3c, 0x72]))).toBe(
      'import.err.encoding',
    );
  });

  it('NUL bytes and control characters', () => {
    const nul = new Uint8Array([...enc(FIXTURE), 0]);
    expect(errorKey(nul)).toBe('import.err.binary');
    expect(errorKey(FIXTURE.replace('CONTANTI', 'CONT\u0001ANTI'))).toBe(
      'import.err.binary',
    );
    expect(errorKey(FIXTURE.replace('CONTANTI', 'CONT&#0;ANTI'))).toBe(
      'import.err.binary',
    );
    expect(errorKey(FIXTURE.replace('CONTANTI', 'CONT&#xD800;ANTI'))).toBe(
      'import.err.binary',
    );
  });

  it('DOCTYPE, entity declarations, comments and CDATA: every <! construct', () => {
    const decl = '<?xml version="1.0" encoding="utf-8"?>\n';
    const body = FIXTURE.replace(decl, '');
    for (const prefix of [
      '<!DOCTYPE root>\n',
      '<!DOCTYPE root [<!ENTITY a "b">]>\n',
      '<!ENTITY a "b">\n',
      '<!-- note -->\n',
    ]) {
      expect(errorKey(decl + prefix + body)).toBe('import.err.unsafe');
    }
    expect(errorKey(FIXTURE.replace('CONTANTI', '<![CDATA[CONTANTI]]>'))).toBe(
      'import.err.unsafe',
    );
    expect(errorKey(FIXTURE.replace('</root>', '<!-- x --></root>'))).toBe(
      'import.err.unsafe',
    );
  });

  it('undefined and custom entities, billion-laughs style references', () => {
    expect(errorKey(FIXTURE.replace('CONTANTI', 'CONT&a;'))).toBe(
      'import.err.unsafe',
    );
    expect(errorKey(FIXTURE.replace('CONTANTI', '&lol9;'))).toBe(
      'import.err.unsafe',
    );
    expect(errorKey(FIXTURE.replace('CONTANTI', 'A & B'))).toBe(
      'import.err.unsafe',
    );
    expect(errorKey(FIXTURE.replace('CONTANTI', '&constructor;'))).toBe(
      'import.err.unsafe',
    );
    expect(errorKey(FIXTURE.replace('Modello Prova', '&ent;'))).toBe(
      'import.err.unsafe',
    );
  });

  it('processing instructions other than the leading declaration', () => {
    expect(errorKey(FIXTURE.replace('<root', '<?php echo 1; ?><root'))).toBe(
      'import.err.unsafe',
    );
    expect(errorKey(FIXTURE.replace('</root>', '<?pi x?></root>'))).toBe(
      'import.err.unsafe',
    );
    expect(
      errorKey(
        FIXTURE.replace(
          '<?xml version="1.0" encoding="utf-8"?>',
          '<?xml-stylesheet href="a"?>',
        ),
      ),
    ).toBe('import.err.unsafe');
    // a second XML declaration is a processing instruction too
    expect(
      errorKey(FIXTURE.replace('<root', '<?xml version="1.0"?><root')),
    ).toBe('import.err.unsafe');
  });

  it('too deep and too many elements', () => {
    const deep = `<root>${'<a>'.repeat(40)}${'</a>'.repeat(40)}</root>`;
    expect(errorKey(deep)).toBe('import.err.tooComplex');
    const many = `<root>${'<a/>'.repeat(40_001)}</root>`;
    expect(many.length).toBeLessThan(MAX_IMPORT_BYTES);
    expect(errorKey(many)).toBe('import.err.tooComplex');
    const longText = `<root><a>${'x'.repeat(9000)}</a></root>`;
    expect(errorKey(longText)).toBe('import.err.tooComplex');
  });

  it('malformed XML', () => {
    for (const xml of [
      'not xml',
      '<root>',
      '<root></other>',
      '<root><a></root>',
      '<root/><root/>',
      '<root a="1" a="2"/>',
      '<root a=1/>',
      '<root><a x="<"/></root>',
      '<root></root>text',
      'text<root/>',
      '<root><</root>',
      '<1root/>',
      '<root',
    ]) {
      expect(errorKey(xml)).toBe('import.err.notXml');
    }
  });

  it('well-formed but not an RX Configurator export', () => {
    expect(errorKey('<other><parameter/></other>')).toBe(
      'import.err.notExport',
    );
    expect(errorKey('<root></root>')).toBe('import.err.notExport');
    expect(errorKey('<root><parameter><id>1</id></parameter></root>')).toBe(
      'import.err.notExport',
    );
  });

  it('duplicate ids of the same family; the same id in another family is fine', () => {
    const dup = FIXTURE.replace(
      '</root>',
      `<parameter><id>121</id><familyCode>910</familyCode><description>PROTOCOLLO</description><defaultValue>5</defaultValue></parameter></root>`,
    );
    expect(errorKey(dup)).toBe('import.err.duplicate');
    const table = FIXTURE.replace(
      '  <imageData>',
      `<table><id>16</id><description>#MOD.PAGAM.</description></table><imageData>`,
    );
    expect(errorKey(table)).toBe('import.err.duplicate');
  });

  it('missing ids: each field is left to the operator with a warning', () => {
    const xml = FIXTURE.replace(
      /<parameter>\s*<applicability><\/applicability>\s*<id>(121|122|65|67|217)<\/id>[\s\S]*?<\/parameter>\n/g,
      (m) => (m.includes('<familyCode>917') ? m : ''),
    );
    const p = parse(xml);
    expect(p.protocol).toBeUndefined();
    expect(p.host).toBeUndefined();
    expect(p.port).toBeUndefined();
    expect(p.connectionOptions).toEqual(['tcp', 'serial']);
    expect(keys(p).filter((k) => k === 'import.warn.valueMissing').length).toBe(
      5, // protocol, channel, address, port and (both channels offered) baud rate
    );
  });

  it('wrong types and out-of-bound values: ignored with a warning, never proposed', () => {
    for (const [id, family, value, field] of [
      [121, '910', '7', 'protocol'],
      [121, '910', 'abc', 'protocol'],
      [121, '910', '', 'protocol'],
      [121, '910', 'constructor', 'protocol'],
      [67, '911', '0', 'port'],
      [67, '911', '65536', 'port'],
      [67, '911', '-1', 'port'],
      [67, '911', '91.5', 'port'],
      [67, '911', 'abc', 'port'],
      [65, '911', '300.1.1.1', 'host'],
      [65, '911', '1.2.3', 'host'],
      [65, '911', '0.0.0.0', 'host'],
      [65, '911', 'printer.example', 'host'],
      [65, '911', '1.2.3.4; rm -rf', 'host'],
    ] as const) {
      const p = parse(setParam(FIXTURE, id, family, value));
      expect(p[field], `${id}=${value}`).toBeUndefined();
      expect(warnsAbout(p, 'import.warn.valueInvalid')).toBe(true);
    }
    // baud rate out of bound (serial channel)
    const serial = setParam(FIXTURE, 217, '910', '2');
    for (const value of ['999', 'abc', '', '19200', 'constructor']) {
      const p = parse(setParam(serial, 122, '910', value));
      expect(p.baudRate, value).toBeUndefined();
      expect(warnsAbout(p, 'import.warn.valueInvalid')).toBe(true);
    }
  });
});

describe('protocol', () => {
  const proposalFor = (value: string) =>
    parse(setParam(FIXTURE, 121, '910', value));

  it('4 (CUSTOM) → custom, no protocol note', () => {
    const p = proposalFor('4');
    expect(p.protocol).toBe('custom');
    expect(
      keys(p).filter((k) => String(k).startsWith('import.warn.protocol')),
    ).toEqual([]);
  });

  it('5 (CUSTOM DLL) → custom-dll, no protocol note', () => {
    const p = proposalFor('5');
    expect(p.protocol).toBe('custom-dll');
    expect(
      p.notices
        .map((n) => n.ref.key as string)
        .filter((k) => k.startsWith('import.warn.protocol')),
    ).toEqual([]);
  });

  it.each(['0', '6'])(
    '%s (NONE / XON-XOFF) → no proposal, blocking warning',
    (v) => {
      const p = proposalFor(v);
      expect(p.protocol).toBeUndefined();
      expect(
        p.notices.find((n) => n.ref.key === 'import.warn.protocolUnsupported')
          ?.severity,
      ).toBe('block');
    },
  );
});

describe('channel, Ethernet and serial', () => {
  const withChannel = (v: string) => parse(setParam(FIXTURE, 217, '910', v));

  it('0 (automatic) proposes both channels; with an IP the form starts from Ethernet', () => {
    const p = withChannel('0');
    expect(p.connectionOptions).toEqual(['tcp', 'serial']);
    expect(p.host).toBe(FIXTURE_HOST);
    expect(p.baudRate).toBe(19200);
    expect(proposalFormValues(p).connection).toBe('tcp');
  });

  it('5 → Ethernet, 2 and 6 → serial, 4 (Bluetooth) → none', () => {
    expect(withChannel('5').connectionOptions).toEqual(['tcp']);
    for (const v of ['2', '6']) {
      const p = withChannel(v);
      expect(p.connectionOptions).toEqual(['serial']);
      expect(p.baudRate).toBe(19200);
      expect(p.host).toBeUndefined();
      expect(p.port).toBeUndefined();
    }
    const bt = withChannel('4');
    expect(bt.connectionOptions).toEqual([]);
    expect(warnsAbout(bt, 'import.warn.channelUnsupported')).toBe(true);
    expect(withChannel('9').connectionOptions).toEqual(['tcp', 'serial']);
  });

  it('every baud rate code maps to a rate the driver accepts', () => {
    for (const [code, rate] of [
      ['96', 9600],
      ['192', 19200],
      ['384', 38400],
      ['576', 57600],
      ['1152', 115200],
    ] as const) {
      const p = parse(
        setParam(setParam(FIXTURE, 217, '910', '2'), 122, '910', code),
      );
      expect(p.baudRate).toBe(rate);
      expect(BAUD_RATES).toContain(rate);
    }
  });

  it('active DHCP produces the warning, without the address in it', () => {
    const p = parse(setParam(FIXTURE, 64, '911', '1'));
    expect(warnsAbout(p, 'import.warn.dhcp')).toBe(true);
    expect(keys(parse(FIXTURE))).not.toContain('import.warn.dhcp');
    for (const locale of LOCALES)
      for (const n of p.notices)
        expect(render(locale, n.ref)).not.toContain(FIXTURE_HOST);
    // serial only: the Ethernet DHCP is not relevant
    expect(
      warnsAbout(
        parse(setParam(setParam(FIXTURE, 64, '911', '1'), 217, '910', '2')),
        'import.warn.dhcp',
      ),
    ).toBe(false);
  });
});

describe('payments (table 16)', () => {
  const cardOnly = (xml: string) =>
    xml
      .replace('<row>8|1|BANCOMAT|0|0|1|', '<row>8|0|BANCOMAT|0|0|1|')
      .replace('<row>9|1|PAGAMENTO|0|0|1|', '<row>9|0|PAGAMENTO|0|0|1|');
  const oneCard = cardOnly(FIXTURE);

  it('several electronic candidates: no automatic proposal (the case of the file)', () => {
    const p = parse(FIXTURE);
    expect(p.paymentCandidates.filter((c) => c.electronic)).toHaveLength(3);
    expect(p.cardPaymentId).toBeUndefined();
  });

  it('a single electronic candidate named like a card is proposed', () => {
    const p = parse(oneCard);
    expect(p.cardPaymentId).toBe(3);
    const bancomat = oneCard
      .replace(
        '<row>3|1|CARTA DI CREDITO|0|0|1|',
        '<row>3|1|CARTA DI CREDITO|0|0|0|',
      )
      .replace('<row>8|0|BANCOMAT|0|0|1|', '<row>8|1|BANCOMAT|0|0|1|');
    expect(parse(bancomat).cardPaymentId).toBe(8);
  });

  it('a single electronic candidate with an unrelated name is not proposed', () => {
    const p = parse(oneCard.replace('CARTA DI CREDITO', 'ALTRO'));
    expect(p.cardPaymentId).toBeUndefined();
  });

  it('not collected and credit rows are not candidates, even if electronic', () => {
    const xml = oneCard.replace(
      '<row>3|1|CARTA DI CREDITO|0|0|1|',
      '<row>3|1|CARTA DI CREDITO|1|0|1|',
    );
    const p = parse(xml);
    expect(p.paymentCandidates.map((c) => c.id)).not.toContain(3);
    expect(p.cardPaymentId).toBeUndefined();
    const credit = oneCard.replace(
      '<row>3|1|CARTA DI CREDITO|0|0|1|',
      '<row>3|1|CARTA DI CREDITO|0|1|1|',
    );
    expect(parse(credit).paymentCandidates.map((c) => c.id)).not.toContain(3);
  });

  it('indexes above 10 are never candidates', () => {
    const xml = FIXTURE.replace(
      '<row>11|0||',
      '<row>11|1|ALTRA CARTA|0|0|1|0|0|0|0,00|0,00|0,00</row>\n<row>11|0||',
    ).replace('<row>11|0||0|0|0|0|0|0|0,00|0,00|0,00</row>\n', '');
    const p = parse(xml);
    expect(p.paymentCandidates.map((c) => c.id)).not.toContain(11);
    // id 15 does not even belong to the table
    expect(
      warnsAbout(
        parse(FIXTURE.replace('<row>14|', '<row>15|')),
        'import.warn.paymentsRows',
      ),
    ).toBe(true);
  });

  it('shifted, missing or renamed columns: nothing is proposed, with a warning', () => {
    const shifted = FIXTURE.replace(
      /(<description>)ABILITA(<\/description>)([\s\S]*?)(<description>)DESCR(<\/description>)/,
      '$1DESCR$2$3$4ABILITA$5',
    );
    const missingColumn = FIXTURE.replace(
      /<parameter>\s*<applicability><\/applicability>\s*<id>12<\/id>\s*<description>COMMISSIONE MODPAG[\s\S]*?<\/parameter>\n/,
      '',
    );
    const renamed = FIXTURE.replace('PAGAMENTO ELETTRONICO', 'ELETTRONICO');
    const wrongId = FIXTURE.replace(
      /(<id>)6(<\/id>\s*<description>PAGAMENTO ELETTRONICO)/,
      '$17$2',
    );
    for (const xml of [shifted, missingColumn, renamed, wrongId]) {
      const p = parse(xml);
      expect(p.paymentCandidates).toEqual([]);
      expect(p.cardPaymentId).toBeUndefined();
      expect(warnsAbout(p, 'import.warn.paymentsColumns')).toBe(true);
    }
  });

  it('`|` inside DESCR, wrong row length, repeated or out-of-range ids, bad flags', () => {
    const rows = (replace: string, by: string) => FIXTURE.replace(replace, by);
    for (const xml of [
      rows('|CONTANTI|', '|CONT|ANTI|'),
      rows(
        '<row>2|1|ASSEGNO|0|0|0|0|0|0|0,00|0,00|0,00</row>',
        '<row>2|1|ASSEGNO|0|0|0|0|0|0|0,00|0,00</row>',
      ),
      rows(
        '<row>2|1|ASSEGNO|0|0|0|0|0|0|0,00|0,00|0,00</row>',
        '<row>2|1|ASSEGNO|0|0|0|0|0|0|0,00|0,00|0,00|9</row>',
      ),
      rows('<row>2|1|ASSEGNO', '<row>1|1|ASSEGNO'),
      rows('<row>2|1|ASSEGNO', '<row>0|1|ASSEGNO'),
      rows('<row>2|1|ASSEGNO', '<row>x|1|ASSEGNO'),
      rows('<row>2|1|ASSEGNO', '<row>2|2|ASSEGNO'),
      rows('<row>2|1|ASSEGNO|0|0|0', '<row>2|1|ASSEGNO|0|0|x'),
      rows('<row>14|', '<row>15|'),
      FIXTURE.replace(
        /(<id>16<\/id>[\s\S]*?<\/columns>\s*)<rows>[\s\S]*?<\/rows>/,
        '$1<rows></rows>',
      ),
    ]) {
      const p = parse(xml);
      expect(p.cardPaymentId).toBeUndefined();
      expect(warnsAbout(p, 'import.warn.paymentsRows')).toBe(true);
    }
  });

  it('missing table: warning, manual fields', () => {
    const xml = FIXTURE.replace(
      /<table>\s*<id>16<\/id>[\s\S]*?<\/table>\n/,
      '',
    );
    const p = parse(xml);
    expect(warnsAbout(p, 'import.warn.paymentsMissing')).toBe(true);
  });

  it('warns when cash (row 1) is not enabled', () => {
    expect(keys(parse(FIXTURE))).not.toContain('import.warn.paymentsNoCash');
    const xml = FIXTURE.replace('<row>1|1|CONTANTI', '<row>1|0|CONTANTI');
    expect(warnsAbout(parse(xml), 'import.warn.paymentsNoCash')).toBe(true);
  });

  it('descriptions: control and direction characters are removed, length is limited', () => {
    const xml = FIXTURE.replace(
      '|ASSEGNO|',
      `|AS\u202ESE\u0085GNO${'X'.repeat(80)}|`,
    );
    const d = parse(xml).paymentCandidates.find((c) => c.id === 2)!.description;
    expect(d).not.toMatch(/[\u202E\u0085]/);
    expect(d.length).toBeLessThanOrEqual(44);
  });

  it('the consultant question exists in both languages and is a question', () => {
    const p = parse(FIXTURE);
    const ref = p.notices.find(
      (n) => n.ref.key === 'import.warn.paymentsQuestion',
    )!.ref;
    expect(render('it', ref)).toMatch(/consulente.*\?/);
    expect(render('en', ref)).toMatch(/consultant.*\?/);
  });
});

describe('view and form values', () => {
  it('the view has rendered notices and no XML', () => {
    const p = parse(setParam(FIXTURE, 121, '910', '5'));
    const view = toImportView(p, 'en');
    expect(JSON.stringify(view)).not.toContain('<root');
    expect(view.notices.every((n) => typeof n.text === 'string')).toBe(true);
    // the host is a prefill, never in a notice
    for (const locale of LOCALES)
      for (const n of toImportView(p, locale).notices)
        expect(n.text).not.toContain(FIXTURE_HOST);
    expect(view.host).toBe(FIXTURE_HOST);
  });

  it('the form values are accepted by the existing driver config parser', () => {
    const descriptor = createCustomDescriptor();
    const p = parse(setParam(FIXTURE, 121, '910', '5'));
    const values = proposalFormValues({ ...p, cardPaymentId: 3 });
    expect(values).toEqual({
      connection: 'tcp',
      host: FIXTURE_HOST,
      port: '9100',
      protocol: 'custom-dll',
      cardPaymentId: '3',
    });
    expect(descriptor.parseConfig(values)).toMatchObject({
      connection: { kind: 'tcp', host: FIXTURE_HOST, port: 9100 },
      protocol: 'custom-dll',
      cardPaymentId: 3,
    });
    const serial = parse(setParam(FIXTURE, 217, '910', '6'));
    expect(
      descriptor.parseConfig({
        ...proposalFormValues(serial),
        path: '/dev/ttyACM0',
      }),
    ).toMatchObject({ connection: { kind: 'serial', baudRate: 19200 } });
  });
});

describe('defaultPaymentChoice', () => {
  const list = [
    { id: 1, description: 'CONTANTI', electronic: false },
    { id: 4, description: 'PAGAMENTO GENERICO', electronic: false },
    { id: 10, description: 'PAGAMENTO', electronic: false },
  ];
  it('prefers the named description, ignoring case; falls back to the first candidate only if asked', () => {
    expect(defaultPaymentChoice(list, 'pagamento generico', true)?.id).toBe(4);
    expect(defaultPaymentChoice(list, 'CARTA DI CREDITO', true)?.id).toBe(1);
    expect(defaultPaymentChoice(list, 'PAGAMENTO GENERICO', false)?.id).toBe(4);
    expect(
      defaultPaymentChoice(list, 'CARTA DI CREDITO', false),
    ).toBeUndefined();
    expect(defaultPaymentChoice([], 'X', true)).toBeUndefined();
  });
});

describe('XML attribute limits', () => {
  const declaration = '<?xml version="1.0" encoding="utf-8"?>';
  const refusedKey = (xml: string) => {
    try {
      parse(xml);
      return null;
    } catch (e) {
      return e instanceof RxImportError ? (e.ref?.key ?? null) : 'unexpected';
    }
  };
  it('refuses an element with more than 40 attributes', () => {
    const many = Array.from({ length: 40 }, (_, i) => `a${i}="1"`).join(' ');
    expect(refusedKey(`${declaration}<root version="4" ${many}></root>`)).toBe(
      'import.err.notXml',
    );
  });
  it('refuses a duplicated attribute', () => {
    expect(
      refusedKey(`${declaration}<root version="4" version="4"></root>`),
    ).toBe('import.err.notXml');
  });
  it('accepts 40 attributes (the limit itself, version included)', () => {
    const thirtyNine = Array.from({ length: 39 }, (_, i) => `a${i}="1"`).join(
      ' ',
    );
    expect(
      refusedKey(`${declaration}<root version="4" ${thirtyNine}></root>`),
    ).toBe('import.err.notExport');
  });
});

describe('driver id', () => {
  it('the settings window and the Custom descriptor use the same id', () => {
    expect(createCustomDescriptor().id).toBe(CUSTOM_DRIVER_ID);
  });
});

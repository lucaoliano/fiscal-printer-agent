import { describe, expect, it } from 'vitest';
import {
  applicationMenuTemplate,
  editableContextMenuTemplate,
  isBlockedShortcut,
  type KeyInput,
} from './app-menu';

const NAME = 'Agent stampante fiscale';

describe('applicationMenuTemplate', () => {
  it('Windows e Linux: nessun menu', () => {
    expect(applicationMenuTemplate('win32', NAME, 'it')).toBeNull();
    expect(applicationMenuTemplate('linux', NAME, 'it')).toBeNull();
  });

  it('macOS: solo menu dell’app e Modifica, senza Visualizza, Finestra, Aiuto', () => {
    const t = applicationMenuTemplate('darwin', NAME, 'it')!;
    expect(t.map((m) => m.label)).toEqual([NAME, 'Modifica']);
    const roles = t.flatMap((m) =>
      Array.isArray(m.submenu) ? m.submenu.map((i) => i.role) : [],
    );
    expect(roles).toEqual(
      expect.arrayContaining([
        'about',
        'hide',
        'quit',
        'undo',
        'redo',
        'cut',
        'copy',
        'paste',
        'selectAll',
      ]),
    );
    for (const forbidden of [
      'reload',
      'forceReload',
      'toggleDevTools',
      'minimize',
      'zoomIn',
    ])
      expect(roles).not.toContain(forbidden);
  });
});

describe('menu in inglese', () => {
  it('stesse voci e ruoli, etichette in inglese', () => {
    const it = applicationMenuTemplate('darwin', NAME, 'it')!;
    const en = applicationMenuTemplate('darwin', NAME, 'en')!;
    const shape = (t: typeof it) =>
      t.flatMap((m) =>
        Array.isArray(m.submenu) ? m.submenu.map((i) => i.role ?? i.type) : [],
      );
    expect(shape(en)).toEqual(shape(it));
    expect(en.map((m) => m.label)).toEqual([NAME, 'Edit']);
    const menu = editableContextMenuTemplate(
      { canCut: true, canCopy: true, canPaste: true },
      'en',
    );
    expect(menu.map((i) => i.label).filter(Boolean)).toEqual([
      'Cut',
      'Copy',
      'Paste',
      'Select All',
    ]);
  });
});

describe('editableContextMenuTemplate', () => {
  it('ha le voci di modifica in italiano e rispetta cosa è possibile', () => {
    const t = editableContextMenuTemplate(
      { canCut: false, canCopy: true, canPaste: true },
      'it',
    );
    expect(t.map((i) => i.label).filter(Boolean)).toEqual([
      'Taglia',
      'Copia',
      'Incolla',
      'Seleziona tutto',
    ]);
    expect(t.find((i) => i.role === 'cut')?.enabled).toBe(false);
    expect(t.find((i) => i.role === 'copy')?.enabled).toBe(true);
  });
});

describe('isBlockedShortcut', () => {
  const key = (
    k: string,
    mods: Partial<KeyInput> = {},
    type = 'keyDown',
  ): KeyInput => ({
    type,
    key: k,
    control: false,
    meta: false,
    shift: false,
    ...mods,
  });

  it.each([
    key('F5'),
    key('F12'),
    key('r', { control: true }),
    key('R', { meta: true }),
    key('R', { control: true, shift: true }),
    key('i', { control: true, shift: true }),
    key('I', { meta: true, shift: true }),
    key('j', { control: true, shift: true }),
    key('c', { control: true, shift: true }),
  ])('nell’app installata blocca %o', (input) => {
    expect(isBlockedShortcut(input, true)).toBe(true);
  });

  it.each([
    key('c', { control: true }),
    key('v', { meta: true }),
    key('a', { control: true }),
    key('r'),
    key('i', { shift: true }),
    key('F5', {}, 'keyUp'),
  ])('lascia passare %o', (input) => {
    expect(isBlockedShortcut(input, true)).toBe(false);
  });

  it('in sviluppo non blocca nulla', () => {
    expect(isBlockedShortcut(key('F12'), false)).toBe(false);
    expect(
      isBlockedShortcut(key('i', { control: true, shift: true }), false),
    ).toBe(false);
  });
});

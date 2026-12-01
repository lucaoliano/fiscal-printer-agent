import type { MenuItemConstructorOptions } from 'electron';
import { t, type Locale } from './agent/i18n';

/**
 * Menu dell'applicazione. Un'app da tray non ha File/Visualizza/Aiuto: niente «Ricarica» né strumenti per sviluppatori
 * davanti al personale del negozio.
 * Windows e Linux: nessun menu (`null`). macOS: serve un menu minimo, altrimenti le scorciatoie di modifica
 * (copia, incolla…) non funzionano nei campi.
 */
export function applicationMenuTemplate(
  platform: NodeJS.Platform,
  appName: string,
  locale: Locale,
): MenuItemConstructorOptions[] | null {
  if (platform !== 'darwin') return null;
  return [
    {
      label: appName,
      submenu: [
        { role: 'about', label: t(locale, 'menu.about', { appName }) },
        { type: 'separator' },
        { role: 'hide', label: t(locale, 'menu.hide', { appName }) },
        { role: 'hideOthers', label: t(locale, 'menu.hideOthers') },
        { role: 'unhide', label: t(locale, 'menu.showAll') },
        { type: 'separator' },
        { role: 'quit', label: t(locale, 'menu.quit', { appName }) },
      ],
    },
    {
      label: t(locale, 'menu.edit'),
      submenu: [
        { role: 'undo', label: t(locale, 'menu.undo') },
        { role: 'redo', label: t(locale, 'menu.redo') },
        { type: 'separator' },
        { role: 'cut', label: t(locale, 'menu.cut') },
        { role: 'copy', label: t(locale, 'menu.copy') },
        { role: 'paste', label: t(locale, 'menu.paste') },
        { role: 'selectAll', label: t(locale, 'menu.selectAll') },
      ],
    },
  ];
}

/** Menu del tasto destro nei campi di testo (in Electron su Windows quello nativo non c'è). */
export function editableContextMenuTemplate(
  flags: { canCut: boolean; canCopy: boolean; canPaste: boolean },
  locale: Locale,
): MenuItemConstructorOptions[] {
  return [
    { role: 'cut', label: t(locale, 'menu.cut'), enabled: flags.canCut },
    { role: 'copy', label: t(locale, 'menu.copy'), enabled: flags.canCopy },
    { role: 'paste', label: t(locale, 'menu.paste'), enabled: flags.canPaste },
    { type: 'separator' },
    { role: 'selectAll', label: t(locale, 'menu.selectAll') },
  ];
}

export interface KeyInput {
  type: string;
  key: string;
  control: boolean;
  meta: boolean;
  shift: boolean;
}

/**
 * Scorciatoie di ricarica e di strumenti per sviluppatori (F5, F12, Ctrl/Cmd+R, Ctrl/Cmd+Maiusc+R/I/J/C):
 * nell'app installata vanno bloccate. In sviluppo restano disponibili.
 */
export function isBlockedShortcut(input: KeyInput, packaged: boolean): boolean {
  if (!packaged || input.type !== 'keyDown') return false;
  const key = input.key.toLowerCase();
  if (key === 'f5' || key === 'f12') return true;
  const mod = input.control || input.meta;
  if (!mod) return false;
  if (key === 'r') return true;
  return input.shift && (key === 'i' || key === 'j' || key === 'c');
}

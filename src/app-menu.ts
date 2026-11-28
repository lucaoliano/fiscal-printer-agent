import type { MenuItemConstructorOptions } from 'electron';

/**
 * Menu dell'applicazione. Un'app da tray non ha File/Visualizza/Aiuto: niente «Ricarica» né strumenti per sviluppatori
 * davanti al personale del negozio.
 * Windows e Linux: nessun menu (`null`). macOS: serve un menu minimo, altrimenti le scorciatoie di modifica
 * (copia, incolla…) non funzionano nei campi.
 */
export function applicationMenuTemplate(
  platform: NodeJS.Platform,
  appName: string,
): MenuItemConstructorOptions[] | null {
  if (platform !== 'darwin') return null;
  return [
    {
      label: appName,
      submenu: [
        { role: 'about', label: `Informazioni su ${appName}` },
        { type: 'separator' },
        { role: 'hide', label: `Nascondi ${appName}` },
        { role: 'hideOthers', label: 'Nascondi altre' },
        { role: 'unhide', label: 'Mostra tutte' },
        { type: 'separator' },
        { role: 'quit', label: `Esci da ${appName}` },
      ],
    },
    {
      label: 'Modifica',
      submenu: [
        { role: 'undo', label: 'Annulla' },
        { role: 'redo', label: 'Ripeti' },
        { type: 'separator' },
        { role: 'cut', label: 'Taglia' },
        { role: 'copy', label: 'Copia' },
        { role: 'paste', label: 'Incolla' },
        { role: 'selectAll', label: 'Seleziona tutto' },
      ],
    },
  ];
}

/** Menu del tasto destro nei campi di testo (in Electron su Windows quello nativo non c'è). */
export function editableContextMenuTemplate(flags: {
  canCut: boolean;
  canCopy: boolean;
  canPaste: boolean;
}): MenuItemConstructorOptions[] {
  return [
    { role: 'cut', label: 'Taglia', enabled: flags.canCut },
    { role: 'copy', label: 'Copia', enabled: flags.canCopy },
    { role: 'paste', label: 'Incolla', enabled: flags.canPaste },
    { type: 'separator' },
    { role: 'selectAll', label: 'Seleziona tutto' },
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

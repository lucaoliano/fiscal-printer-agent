import path from 'node:path';

/**
 * Voce di avvio automatico su Windows per un'app installata con Squirrel.
 * L'eseguibile sta in `app-<versione>\`, che cambia a ogni aggiornamento: si avvia quindi `Update.exe`
 * della cartella superiore, che apre sempre la versione corrente.
 */
export function squirrelLoginItem(execPath: string): {
  path: string;
  args: string[];
} {
  const p = path.win32;
  return {
    path: p.resolve(p.dirname(execPath), '..', 'Update.exe'),
    args: ['--processStart', `"${p.basename(execPath)}"`],
  };
}

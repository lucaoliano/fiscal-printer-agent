import { describe, expect, it } from 'vitest';
import { squirrelLoginItem } from './login-item';

describe('squirrelLoginItem', () => {
  it("avvia Update.exe della cartella d'installazione con il nome dell'eseguibile", () => {
    const item = squirrelLoginItem(
      'C:\\Users\\Utente\\AppData\\Local\\fiscal_printer_agent\\app-0.1.0\\Agent stampante fiscale.exe',
    );
    expect(item).toEqual({
      path: 'C:\\Users\\Utente\\AppData\\Local\\fiscal_printer_agent\\Update.exe',
      args: ['--processStart', '"Agent stampante fiscale.exe"'],
    });
  });
});

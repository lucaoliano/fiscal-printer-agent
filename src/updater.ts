import type { AgentActivity, AgentLogger } from './agent/agent';
import { t, type Locale } from './agent/i18n';

/** Intervallo tra due controlli degli aggiornamenti. */
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Attesa prima del primo controllo, per non appesantire l'avvio. */
export const FIRST_CHECK_DELAY_MS = 30 * 1000;

/**
 * Un aggiornamento riavvia l'agent: è sicuro solo se il registratore è fermo e il journal non ha nulla in sospeso.
 * Funzione pura, usata sia dal pulsante «Riavvia e aggiorna» sia dai test.
 */
export function canInstallNow(activity: AgentActivity): boolean {
  return (
    !activity.commandInFlight &&
    activity.runningOperations === 0 &&
    activity.unknownOperations === 0
  );
}

/** Motivo, nella lingua richiesta, per cui adesso non si può riavviare; `null` se si può. */
export function installBlockedReason(
  activity: AgentActivity,
  locale: Locale,
): string | null {
  if (canInstallNow(activity)) return null;
  if (activity.commandInFlight || activity.runningOperations > 0)
    return t(locale, 'updater.busy');
  return t(locale, 'updater.unknownOperations');
}

export interface UpdateSupportInput {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  env: NodeJS.ProcessEnv;
  argv: readonly string[];
}

export interface UpdateSupport {
  enabled: boolean;
  /** Perché è disattivato (per il log). */
  reason?: string;
}

/**
 * Quando gli aggiornamenti automatici sono attivi:
 * solo nell'app installata, su Windows; su macOS solo se la build è firmata e notarizzata
 * (`FISCAL_AGENT_MACOS_SIGNED=1`); mai se `FISCAL_AGENT_DISABLE_UPDATES=1`; mai al primo avvio di Squirrel.
 */
export function updateSupport(input: UpdateSupportInput): UpdateSupport {
  const { platform, isPackaged, env, argv } = input;
  if (env.FISCAL_AGENT_DISABLE_UPDATES === '1')
    return {
      enabled: false,
      reason: 'disattivati con FISCAL_AGENT_DISABLE_UPDATES',
    };
  if (!isPackaged)
    return { enabled: false, reason: 'app non installata (sviluppo)' };
  if (argv.some((a) => a.startsWith('--squirrel-firstrun')))
    return { enabled: false, reason: 'primo avvio dopo l’installazione' };
  if (platform === 'win32') return { enabled: true };
  if (platform === 'darwin') {
    return env.FISCAL_AGENT_MACOS_SIGNED === '1'
      ? { enabled: true }
      : {
          enabled: false,
          reason:
            'macOS: serve una build firmata e notarizzata (FISCAL_AGENT_MACOS_SIGNED=1)',
        };
  }
  return { enabled: false, reason: `piattaforma non supportata: ${platform}` };
}

/** Indirizzo del servizio update.electronjs.org (funziona solo con repository pubblico e release pubblicate). */
export function feedUrl(
  platform: NodeJS.Platform,
  arch: string,
  version: string,
): string {
  return `https://update.electronjs.org/lucaoliano/fiscal-printer-agent/${platform}-${arch}/${version}`;
}

/** La parte di `electron.autoUpdater` che serve: permette di provare il collegamento con un finto. */
export interface AutoUpdaterLike {
  setFeedURL(options: { url: string }): void;
  checkForUpdates(): void;
  quitAndInstall(): void;
  on(event: string, listener: (...args: never[]) => void): unknown;
}

export type UpdateStatus = 'idle' | 'checking' | 'downloading' | 'ready';

export interface UpdaterOptions {
  autoUpdater: AutoUpdaterLike;
  logger: AgentLogger;
  support: UpdateSupport;
  platform: NodeJS.Platform;
  arch: string;
  version: string;
  /** Lingua dei messaggi mostrati all'utente. */
  locale: Locale;
  getActivity: () => AgentActivity;
  /** Chiamata a ogni cambio di stato (per ridisegnare il menu della tray). */
  onChange?: (status: UpdateStatus) => void;
}

export interface Updater {
  readonly status: UpdateStatus;
  /** `true` se i controlli sono attivi (aggiornamenti supportati e feed configurato). */
  readonly supported: boolean;
  /** Riavvia e installa se l'agent è fermo; altrimenti rifiuta con un messaggio per l'utente. */
  installNow(): { ok: true } | { ok: false; message: string };
  /** Controllo su richiesta (voce della tray). Non lancia mai; non fa nulla se un controllo, un download o un aggiornamento pronto c'è già. */
  checkNow(): void;
  stop(): void;
}

/**
 * Collega l'auto-updater di Electron (Squirrel.Windows + update.electronjs.org).
 * Non lancia mai: un errore (repository ancora privato, rete assente) finisce nel log come avviso.
 * L'installazione parte solo su richiesta esplicita e solo se `canInstallNow`; altrimenti l'aggiornamento scaricato
 * viene applicato da Squirrel al prossimo avvio.
 */
export function startUpdater(options: UpdaterOptions): Updater {
  const { autoUpdater, logger, support } = options;
  let status: UpdateStatus = 'idle';
  let firstCheck: ReturnType<typeof setTimeout> | undefined;
  let periodic: ReturnType<typeof setInterval> | undefined;
  let lastError = '';
  let configured = false;

  // Un controllo sicuro: mai con un aggiornamento in corso o già scaricato, mai con un errore che esce.
  // Quello periodico riparte anche da 'checking', così un controllo rimasto appeso non blocca tutto.
  const check = () => {
    if (!configured || status === 'ready' || status === 'downloading') return;
    try {
      autoUpdater.checkForUpdates();
    } catch (e) {
      logger.warn('Controllo aggiornamenti non riuscito', { error: String(e) });
      setStatus('idle');
    }
  };

  const setStatus = (next: UpdateStatus) => {
    status = next;
    options.onChange?.(next);
  };

  const updater: Updater = {
    get status() {
      return status;
    },
    get supported() {
      return configured;
    },
    installNow() {
      if (status !== 'ready')
        return {
          ok: false,
          message: t(options.locale, 'updater.nothingReady'),
        };
      const blocked = installBlockedReason(
        options.getActivity(),
        options.locale,
      );
      if (blocked !== null) {
        logger.info('Riavvio per aggiornamento rimandato: agent occupato');
        return { ok: false, message: blocked };
      }
      logger.info('Riavvio per installare l’aggiornamento');
      try {
        autoUpdater.quitAndInstall();
      } catch (e) {
        logger.warn('Installazione dell’aggiornamento non riuscita', {
          error: String(e),
        });
        return {
          ok: false,
          message: t(options.locale, 'updater.restartFailed'),
        };
      }
      return { ok: true };
    },
    checkNow() {
      if (status === 'idle') check();
    },
    stop() {
      clearTimeout(firstCheck);
      clearInterval(periodic);
    },
  };

  if (!support.enabled) {
    logger.info('Aggiornamenti automatici non attivi', {
      reason: support.reason ?? '',
    });
    return updater;
  }

  autoUpdater.on('error', (e: unknown) => {
    // Normale finché il repository è privato o senza rete: avviso nel log, mai all'utente.
    const message = e instanceof Error ? e.message : String(e);
    if (message !== lastError)
      logger.warn('Controllo aggiornamenti non riuscito', { error: message });
    lastError = message;
    if (status !== 'ready') setStatus('idle');
  });
  autoUpdater.on('checking-for-update', () => {
    if (status === 'idle') setStatus('checking');
  });
  autoUpdater.on('update-available', () => {
    lastError = '';
    logger.info('Aggiornamento disponibile: download in corso');
    setStatus('downloading');
  });
  autoUpdater.on('update-not-available', () => {
    lastError = '';
    if (status !== 'ready') setStatus('idle');
  });
  autoUpdater.on('update-downloaded', () => {
    lastError = '';
    logger.info('Aggiornamento scaricato');
    setStatus('ready');
  });

  try {
    autoUpdater.setFeedURL({
      url: feedUrl(options.platform, options.arch, options.version),
    });
  } catch (e) {
    logger.warn('Aggiornamenti non configurabili', { error: String(e) });
    return updater;
  }

  configured = true;
  firstCheck = setTimeout(check, FIRST_CHECK_DELAY_MS);
  periodic = setInterval(check, CHECK_INTERVAL_MS);
  // I timer non devono tenere vivo il processo.
  firstCheck.unref?.();
  periodic.unref?.();
  return updater;
}

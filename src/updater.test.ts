import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentActivity } from './agent/agent';
import {
  CHECK_INTERVAL_MS,
  FIRST_CHECK_DELAY_MS,
  canInstallNow,
  feedUrl,
  installBlockedReason,
  startUpdater,
  updateSupport,
  type AutoUpdaterLike,
} from './updater';

const IDLE: AgentActivity = {
  commandInFlight: false,
  runningOperations: 0,
  unknownOperations: 0,
};

describe('canInstallNow', () => {
  it('è vero solo con agent fermo e journal pulito', () => {
    expect(canInstallNow(IDLE)).toBe(true);
    expect(canInstallNow({ ...IDLE, commandInFlight: true })).toBe(false);
    expect(canInstallNow({ ...IDLE, runningOperations: 1 })).toBe(false);
    expect(canInstallNow({ ...IDLE, unknownOperations: 1 })).toBe(false);
  });

  it('spiega il rifiuto in italiano', () => {
    expect(installBlockedReason(IDLE, 'it')).toBeNull();
    expect(
      installBlockedReason({ ...IDLE, commandInFlight: true }, 'it'),
    ).toMatch(/lavorando/);
    expect(
      installBlockedReason({ ...IDLE, unknownOperations: 2 }, 'it'),
    ).toMatch(/esito ignoto/);
  });
});

describe('messaggi in inglese', () => {
  it('il rifiuto di riavviare è spiegato in inglese', () => {
    expect(
      installBlockedReason({ ...IDLE, commandInFlight: true }, 'en'),
    ).toMatch(/printer is working/);
    expect(
      installBlockedReason({ ...IDLE, unknownOperations: 2 }, 'en'),
    ).toMatch(/unknown outcome/);
  });
});

describe('updateSupport', () => {
  const base = {
    platform: 'win32' as NodeJS.Platform,
    isPackaged: true,
    env: {},
    argv: ['app.exe'],
  };
  it('attivo su Windows nell’app installata', () => {
    expect(updateSupport(base).enabled).toBe(true);
  });
  it('spento in sviluppo, con la variabile di disattivazione e al primo avvio di Squirrel', () => {
    expect(updateSupport({ ...base, isPackaged: false }).enabled).toBe(false);
    expect(
      updateSupport({ ...base, env: { FISCAL_AGENT_DISABLE_UPDATES: '1' } })
        .enabled,
    ).toBe(false);
    expect(
      updateSupport({ ...base, argv: ['app.exe', '--squirrel-firstrun'] })
        .enabled,
    ).toBe(false);
  });
  it('su macOS solo con il consenso esplicito di build firmata', () => {
    const mac = { ...base, platform: 'darwin' as NodeJS.Platform };
    expect(updateSupport(mac).enabled).toBe(false);
    expect(
      updateSupport({ ...mac, env: { FISCAL_AGENT_MACOS_SIGNED: '1' } })
        .enabled,
    ).toBe(true);
    expect(
      updateSupport({
        ...mac,
        env: {
          FISCAL_AGENT_MACOS_SIGNED: '1',
          FISCAL_AGENT_DISABLE_UPDATES: '1',
        },
      }).enabled,
    ).toBe(false);
  });
  it('spento su Linux', () => {
    expect(
      updateSupport({ ...base, platform: 'linux' as NodeJS.Platform }).enabled,
    ).toBe(false);
  });
});

describe('feedUrl', () => {
  it('usa piattaforma, architettura e versione corrente', () => {
    expect(feedUrl('win32', 'x64', '0.1.0')).toBe(
      'https://update.electronjs.org/lucaoliano/fiscal-printer-agent/win32-x64/0.1.0',
    );
  });
});

class FakeAutoUpdater implements AutoUpdaterLike {
  feed: string | null = null;
  checks = 0;
  installs = 0;
  failCheck = false;
  failFeed = false;
  private readonly handlers = new Map<string, (...a: unknown[]) => void>();
  setFeedURL(o: { url: string }) {
    if (this.failFeed) throw new Error('feed');
    this.feed = o.url;
  }
  checkForUpdates() {
    this.checks++;
    if (this.failCheck) throw new Error('offline');
  }
  quitAndInstall() {
    this.installs++;
  }
  on(event: string, listener: (...a: never[]) => void) {
    this.handlers.set(event, listener as (...a: unknown[]) => void);
    return this;
  }
  emit(event: string, ...args: unknown[]) {
    this.handlers.get(event)?.(...args);
  }
}

describe('startUpdater', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const logs: { level: string; message: string; meta?: unknown }[] = [];
  const logger = {
    info: (message: string, meta?: unknown) =>
      logs.push({ level: 'info', message, meta }),
    warn: (message: string, meta?: unknown) =>
      logs.push({ level: 'warn', message, meta }),
    error: (message: string, meta?: unknown) =>
      logs.push({ level: 'error', message, meta }),
  };

  function setup(
    activity: AgentActivity = IDLE,
    enabled = true,
    fake = new FakeAutoUpdater(),
  ) {
    logs.length = 0;
    const changes: string[] = [];
    const updater = startUpdater({
      autoUpdater: fake,
      logger,
      support: { enabled },
      platform: 'win32',
      arch: 'x64',
      version: '0.1.0',
      locale: 'it',
      getActivity: () => activity,
      onChange: (s) => changes.push(s),
    });
    return { fake, updater, changes };
  }

  it('disattivato: non tocca l’auto-updater e non controlla', () => {
    const { fake } = setup(IDLE, false);
    vi.advanceTimersByTime(CHECK_INTERVAL_MS * 2);
    expect(fake.feed).toBeNull();
    expect(fake.checks).toBe(0);
  });

  it('controlla dopo il ritardo iniziale e poi ogni 6 ore', () => {
    const { fake } = setup();
    expect(fake.feed).toContain('win32-x64/0.1.0');
    expect(fake.checks).toBe(0);
    vi.advanceTimersByTime(FIRST_CHECK_DELAY_MS);
    expect(fake.checks).toBe(1);
    vi.advanceTimersByTime(CHECK_INTERVAL_MS);
    expect(fake.checks).toBe(2);
  });

  it('errori di rete o repository privato: solo un avviso nel log, senza lanciare', () => {
    const fake = new FakeAutoUpdater();
    fake.failCheck = true;
    const { updater } = setup(IDLE, true, fake);
    expect(() => vi.advanceTimersByTime(FIRST_CHECK_DELAY_MS)).not.toThrow();
    fake.emit('error', new Error('404'));
    fake.emit('error', new Error('404'));
    expect(logs.every((l) => l.level !== 'error')).toBe(true);
    expect(logs.filter((l) => l.message.includes('non riuscito')).length).toBe(
      2, // il lancio sincrono e il primo 404 (il secondo uguale non si ripete)
    );
    expect(updater.status).toBe('idle');
  });

  it('un feed non configurabile non lancia e non programma controlli', () => {
    const fake = new FakeAutoUpdater();
    fake.failFeed = true;
    setup(IDLE, true, fake);
    vi.advanceTimersByTime(CHECK_INTERVAL_MS);
    expect(fake.checks).toBe(0);
  });

  it('scaricato: stato ready, nessuna installazione automatica, niente altri controlli', () => {
    const { fake, updater, changes } = setup();
    fake.emit('update-available');
    fake.emit('update-downloaded');
    expect(updater.status).toBe('ready');
    expect(changes).toEqual(['downloading', 'ready']);
    expect(fake.installs).toBe(0);
    vi.advanceTimersByTime(CHECK_INTERVAL_MS * 2);
    expect(fake.checks).toBe(0);
  });

  it('installNow rifiuta se non c’è nulla di scaricato', () => {
    const { fake, updater } = setup();
    expect(updater.installNow().ok).toBe(false);
    expect(fake.installs).toBe(0);
  });

  it.each([
    ['comando in corso', { ...IDLE, commandInFlight: true }],
    ['operazione in corso', { ...IDLE, runningOperations: 1 }],
    ['esito ignoto', { ...IDLE, unknownOperations: 1 }],
  ])(
    'installNow rifiuta con %s e non chiama quitAndInstall',
    (_n, activity) => {
      const { fake, updater } = setup(activity);
      fake.emit('update-downloaded');
      const r = updater.installNow();
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message.length).toBeGreaterThan(10);
      expect(fake.installs).toBe(0);
    },
  );

  it('installNow con agent fermo chiama quitAndInstall una volta', () => {
    const { fake, updater } = setup();
    fake.emit('update-downloaded');
    expect(updater.installNow()).toEqual({ ok: true });
    expect(fake.installs).toBe(1);
  });

  it('legge lo stato dell’agent al momento del clic, non prima', () => {
    let activity: AgentActivity = { ...IDLE, commandInFlight: true };
    const fake = new FakeAutoUpdater();
    const updater = startUpdater({
      autoUpdater: fake,
      logger,
      support: { enabled: true },
      platform: 'win32',
      arch: 'x64',
      version: '0.1.0',
      locale: 'it',
      getActivity: () => activity,
    });
    fake.emit('update-downloaded');
    expect(updater.installNow().ok).toBe(false);
    activity = IDLE;
    expect(updater.installNow().ok).toBe(true);
  });

  it('checkNow controlla subito se fermo e supportato', () => {
    const { fake, updater } = setup();
    expect(updater.supported).toBe(true);
    updater.checkNow();
    expect(fake.checks).toBe(1);
  });

  it('checkNow non fa nulla se disattivato o con feed non configurabile', () => {
    const off = setup(IDLE, false);
    expect(off.updater.supported).toBe(false);
    off.updater.checkNow();
    expect(off.fake.checks).toBe(0);
    const fake = new FakeAutoUpdater();
    fake.failFeed = true;
    const { updater } = setup(IDLE, true, fake);
    updater.checkNow();
    expect(fake.checks).toBe(0);
  });

  it.each([
    ['controllo in corso', ['checking-for-update']],
    ['download in corso', ['update-available']],
    ['aggiornamento pronto', ['update-available', 'update-downloaded']],
  ])('checkNow non fa nulla con %s', (_n, events) => {
    const { fake, updater } = setup();
    for (const e of events) fake.emit(e);
    updater.checkNow();
    expect(fake.checks).toBe(0);
  });

  it('checkNow non lancia se checkForUpdates lancia: avviso nel log, stato idle', () => {
    const fake = new FakeAutoUpdater();
    fake.failCheck = true;
    const { updater } = setup(IDLE, true, fake);
    expect(() => updater.checkNow()).not.toThrow();
    expect(updater.status).toBe('idle');
    expect(logs.some((l) => l.level === 'warn')).toBe(true);
  });

  it('stop ferma i controlli', () => {
    const { fake, updater } = setup();
    updater.stop();
    vi.advanceTimersByTime(CHECK_INTERVAL_MS * 2);
    expect(fake.checks).toBe(0);
  });
});

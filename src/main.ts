import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Tray,
  type IpcMainInvokeEvent,
} from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import started from 'electron-squirrel-startup';
import type { AgentLogger } from './agent/agent';
import { ConfigError } from './agent/driver';
import { resolveSystemLocale, t, type Locale } from './agent/i18n';
import {
  applicationMenuTemplate,
  editableContextMenuTemplate,
  isBlockedShortcut,
} from './app-menu';
import { createCustomDescriptor } from './agent/drivers/custom';
import { RxImportSession } from './rx-import';
import { listSerialPorts } from './agent/ports';
import { DriverRegistry } from './agent/registry';
import { AgentRuntime, type RuntimeState } from './agent/runtime';
import { IPC, isTrustedSenderUrl, parseSaveRequest, type Result } from './ipc';
import { createFileLogger } from './logger';
import { squirrelLoginItem } from './login-item';
import { trayIconRepresentations } from './tray-icon';
import { startUpdater, updateSupport, type Updater } from './updater';

// Avvio con Windows: senza l'agent la cassa non può stampare, quindi parte a ogni accesso.
// Chi non lo vuole lo disattiva da Gestione attività → App di avvio (Windows rispetta quella scelta).
const windowsInstall = process.platform === 'win32' && app.isPackaged;
if (windowsInstall) {
  app.setLoginItemSettings({
    openAtLogin: process.argv[1] !== '--squirrel-uninstall',
    ...squirrelLoginItem(process.execPath),
  });
}

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
}

// Un solo agent per computer: due processi si contenderebbero la porta e il registratore.
const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
}

/** Lingua dell'interfaccia: quella del sistema (italiano se è la preferita, altrimenti inglese). Fissata all'avvio. */
let locale: Locale = 'en';

function systemLocale(): Locale {
  return resolveSystemLocale([
    ...app.getPreferredSystemLanguages(),
    app.getLocale(),
  ]);
}

const appName = () => t(locale, 'app.name');

let runtime: AgentRuntime | null = null;
let settingsWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let logger: AgentLogger | null = null;
const silentLogger: AgentLogger = { info() {}, warn() {}, error() {} };
let updater: Updater | null = null;

const dataDir = process.env.FISCAL_AGENT_DATA_DIR ?? app.getPath('userData');

/** La finestra impostazioni è l'unica pagina autorizzata a parlare con l'IPC. */
function isTrusted(event: IpcMainInvokeEvent): boolean {
  return isTrustedSenderUrl(
    event.senderFrame?.url,
    MAIN_WINDOW_VITE_DEV_SERVER_URL || undefined,
    pathToFileURL(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
    ).href,
  );
}

/** Gli errori di configurazione hanno già un messaggio per l'utente; gli altri si scrivono nel log, senza dettagli nella finestra. */
function fail(e: unknown): { ok: false; message: string } {
  if (e instanceof ConfigError)
    return { ok: false, message: e.localize(locale) };
  if (e instanceof TypeError) return { ok: false, message: e.message };
  logger?.error('Operazione dalle impostazioni non riuscita', {
    error: String(e),
  });
  return {
    ok: false,
    message: t(locale, 'main.operationFailed'),
  };
}

function registerIpc(rt: AgentRuntime): void {
  const guard =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (event: IpcMainInvokeEvent, ...args: A): Promise<R> => {
      if (!isTrusted(event)) throw new Error('Mittente non autorizzato.');
      return fn(...args);
    };

  ipcMain.handle(
    IPC.getState,
    guard(async () => rt.state()),
  );
  ipcMain.handle(
    IPC.save,
    guard(async (raw: unknown): Promise<Result<RuntimeState>> => {
      try {
        const request = parseSaveRequest(raw, locale);
        const current = rt.state().settings;
        await rt.apply({
          driverId: request.driverId,
          driverConfig: request.driverId === null ? null : request.driverConfig,
          http: {
            ...current.http,
            port: request.port,
            allowedOrigins: request.allowedOrigins,
          },
        });
        refreshTray();
        return { ok: true, value: rt.state() };
      } catch (e) {
        return fail(e);
      }
    }),
  );
  ipcMain.handle(
    IPC.regenerateToken,
    guard(async (): Promise<Result<RuntimeState>> => {
      try {
        await rt.regenerateToken();
        return { ok: true, value: rt.state() };
      } catch (e) {
        return fail(e);
      }
    }),
  );
  ipcMain.handle(
    IPC.check,
    guard(() => rt.checkConnection()),
  );
  ipcMain.handle(
    IPC.listPorts,
    guard(() => listSerialPorts()),
  );
  // Chiave casuale a ogni clic, generata qui e non nella finestra: un doppio clic non è mai una ripetizione dello stesso invio.
  ipcMain.handle(
    IPC.testPrint,
    guard(() => rt.testPrint(`settings-test-print-${randomUUID()}`)),
  );
  ipcMain.handle(
    IPC.rtStatus,
    guard(() => rt.rtStatus()),
  );
  // Il file si sceglie e si legge qui: alla finestra arriva solo la proposta, e nessun percorso viaggia sull'IPC.
  const rxImport = new RxImportSession({
    locale,
    logger: logger ?? silentLogger,
  });
  ipcMain.handle(
    IPC.importFile,
    guard(() =>
      rxImport.pickAndImport(async () => {
        const options: Electron.OpenDialogOptions = {
          title: t(locale, 'import.dialogTitle'),
          properties: ['openFile'],
          filters: [
            { name: t(locale, 'import.dialogFilter'), extensions: ['xml'] },
          ],
        };
        const chosen =
          settingsWindow && !settingsWindow.isDestroyed()
            ? await dialog.showOpenDialog(settingsWindow, options)
            : await dialog.showOpenDialog(options);
        return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
      }),
    ),
  );
}

function openSettings(): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  const window = new BrowserWindow({
    width: 600,
    height: 780,
    show: false,
    title: appName(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWindow = window;
  window.once('ready-to-show', () => window.show());
  // La finestra è solo nascosta alla chiusura: l'agent resta attivo nella tray.
  window.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on('closed', () => {
    settingsWindow = null;
    refreshTray();
  });
  // Nessuna navigazione né finestra aggiuntiva: la pagina è locale e resta quella.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  // Nell'app installata: niente ricarica né strumenti per sviluppatori.
  window.webContents.on('before-input-event', (event, input) => {
    if (isBlockedShortcut(input, app.isPackaged)) event.preventDefault();
    // Solo in sviluppo: F12 apre gli strumenti per sviluppatori.
    else if (!app.isPackaged && input.type === 'keyDown' && input.key === 'F12')
      window.webContents.toggleDevTools();
  });
  if (app.isPackaged) {
    window.webContents.on('devtools-opened', () =>
      window.webContents.closeDevTools(),
    );
  }
  // Nei campi di testo: Taglia / Copia / Incolla / Seleziona tutto.
  window.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable) return;
    Menu.buildFromTemplate(
      editableContextMenuTemplate(
        {
          canCut: params.editFlags.canCut,
          canCopy: params.editFlags.canCopy,
          canPaste: params.editFlags.canPaste,
        },
        locale,
      ),
    ).popup({ window });
  });

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    void window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    void window.loadFile(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
    );
  }
}

function refreshTray(): void {
  if (!tray || !runtime) return;
  const s = runtime.state();
  const lines: string[] = [];
  if (s.serverError) lines.push(t(locale, 'tray.serverDown'));
  else if (s.serverPort !== null)
    lines.push(t(locale, 'tray.active', { port: s.serverPort }));
  if (s.settings.driverId === null) lines.push(t(locale, 'tray.noPrinter'));
  else if (s.driverError) lines.push(t(locale, 'tray.printerReconfigure'));
  if (s.unresolvedOperations === 1) lines.push(t(locale, 'tray.unresolvedOne'));
  else if (s.unresolvedOperations > 1)
    lines.push(t(locale, 'tray.unresolved', { count: s.unresolvedOperations }));

  const updateReady = updater?.status === 'ready';
  if (updateReady) lines.push(t(locale, 'tray.updateReady'));

  tray.setToolTip([appName(), ...lines].join('\n'));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: appName(), enabled: false },
      ...lines.map((label) => ({ label, enabled: false })),
      ...(updateReady
        ? [{ label: t(locale, 'tray.restartUpdate'), click: installUpdate }]
        : []),
      ...(updater?.supported && !updateReady
        ? [
            {
              label:
                updater.status === 'idle'
                  ? t(locale, 'tray.checkUpdates')
                  : t(locale, 'tray.checkingUpdates'),
              enabled: updater.status === 'idle',
              click: () => updater?.checkNow(),
            },
          ]
        : []),
      { type: 'separator' },
      { label: t(locale, 'tray.settings'), click: openSettings },
      { type: 'separator' },
      { label: t(locale, 'tray.quit'), click: () => app.quit() },
    ]),
  );
}

function installUpdate(): void {
  const result = updater?.installNow();
  if (result && !result.ok) {
    void dialog.showMessageBox({
      type: 'info',
      title: appName(),
      message: t(locale, 'dialog.updateNotInstalled'),
      detail: result.message,
      buttons: [t(locale, 'dialog.ok')],
    });
  }
}

function createTray(): void {
  const icon = nativeImage.createEmpty();
  for (const r of trayIconRepresentations(process.platform))
    icon.addRepresentation(r);
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.on('click', openSettings);
  refreshTray();
}

app.on('second-instance', () => openSettings());

if (hasLock) {
  void app.whenReady().then(async () => {
    // App da tray: nessuna icona nel dock su macOS.
    app.dock?.hide();

    locale = systemLocale();

    // Nessun menu predefinito di Electron (Ricarica, strumenti per sviluppatori…).
    const template = applicationMenuTemplate(
      process.platform,
      appName(),
      locale,
    );
    Menu.setApplicationMenu(template ? Menu.buildFromTemplate(template) : null);

    const registry = new DriverRegistry();
    registry.register(createCustomDescriptor());
    logger = createFileLogger(dataDir);
    const rt = await AgentRuntime.create({
      dataDir,
      registry,
      logger,
      version: app.getVersion(),
      locale,
    });
    runtime = rt;
    registerIpc(rt);
    await rt.start();

    createTray();
    updater = startUpdater({
      autoUpdater,
      logger,
      support: updateSupport({
        platform: process.platform,
        isPackaged: app.isPackaged,
        env: process.env,
        argv: process.argv,
      }),
      platform: process.platform,
      arch: process.arch,
      version: app.getVersion(),
      locale,
      getActivity: () => rt.agent.activity(),
      onChange: refreshTray,
    });
    refreshTray(); // ora che si sa se gli aggiornamenti sono attivi
    // Al primo avvio, o se qualcosa non va, si apre subito la finestra: altrimenti l'agent resterebbe muto.
    const s = runtime.state();
    if (s.settings.driverId === null || s.driverError || s.serverError)
      openSettings();
  });

  // Un'app da tray non esce quando si chiude l'ultima finestra.
  app.on('window-all-closed', () => {});

  app.on('before-quit', (event) => {
    if (quitting) return;
    quitting = true;
    updater?.stop();
    if (runtime) {
      // Si chiude il canale con la stampante prima di uscire, senza interrompere un'emissione in corso.
      event.preventDefault();
      void runtime.stop().finally(() => app.exit(0));
    }
  });
}

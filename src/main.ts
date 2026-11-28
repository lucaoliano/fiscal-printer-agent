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
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import started from 'electron-squirrel-startup';
import type { AgentLogger } from './agent/agent';
import { ConfigError } from './agent/driver';
import {
  applicationMenuTemplate,
  editableContextMenuTemplate,
  isBlockedShortcut,
} from './app-menu';
import { createCustomDescriptor } from './agent/drivers/custom';
import { listSerialPorts } from './agent/ports';
import { DriverRegistry } from './agent/registry';
import { AgentRuntime, type RuntimeState } from './agent/runtime';
import { IPC, parseSaveRequest, type Result } from './ipc';
import { createFileLogger } from './logger';
import { squirrelLoginItem } from './login-item';
import { TRAY_ICON_DATA_URL } from './tray-icon';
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

const APP_NAME = 'Agent stampante fiscale';

let runtime: AgentRuntime | null = null;
let settingsWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let logger: AgentLogger | null = null;
let updater: Updater | null = null;

const dataDir = process.env.FISCAL_AGENT_DATA_DIR ?? app.getPath('userData');

/** La finestra impostazioni è l'unica pagina autorizzata a parlare con l'IPC. */
function isTrusted(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? '';
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL)
    return url.startsWith(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  return (
    url ===
    pathToFileURL(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
    ).href
  );
}

/** Gli errori di configurazione hanno già un messaggio per l'utente; gli altri si scrivono nel log, senza dettagli nella finestra. */
function fail(e: unknown): { ok: false; message: string } {
  if (e instanceof ConfigError || e instanceof TypeError)
    return { ok: false, message: e.message };
  logger?.error('Operazione dalle impostazioni non riuscita', {
    error: String(e),
  });
  return {
    ok: false,
    message: 'Operazione non riuscita: i dettagli sono nel file agent.log.',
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
        const request = parseSaveRequest(raw);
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
    title: APP_NAME,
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
      editableContextMenuTemplate({
        canCut: params.editFlags.canCut,
        canCopy: params.editFlags.canCopy,
        canPaste: params.editFlags.canPaste,
      }),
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
  if (s.serverError) lines.push('Server non attivo');
  else if (s.serverPort !== null)
    lines.push(`Attivo su 127.0.0.1:${s.serverPort}`);
  if (s.settings.driverId === null) lines.push('Nessuna stampante configurata');
  else if (s.driverError) lines.push('Stampante da riconfigurare');
  if (s.unresolvedOperations > 0)
    lines.push(`${s.unresolvedOperations} operazioni da riconciliare`);

  const updateReady = updater?.status === 'ready';
  if (updateReady)
    lines.push('Aggiornamento pronto: si installa al prossimo avvio');

  tray.setToolTip(['Agent stampante fiscale', ...lines].join('\n'));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Agent stampante fiscale', enabled: false },
      ...lines.map((label) => ({ label, enabled: false })),
      ...(updateReady
        ? [{ label: 'Riavvia e aggiorna', click: installUpdate }]
        : []),
      { type: 'separator' },
      { label: 'Impostazioni…', click: openSettings },
      { type: 'separator' },
      { label: 'Esci', click: () => app.quit() },
    ]),
  );
}

function installUpdate(): void {
  const result = updater?.installNow();
  if (result && !result.ok) {
    void dialog.showMessageBox({
      type: 'info',
      title: 'Agent stampante fiscale',
      message: 'Aggiornamento non installato adesso',
      detail: result.message,
      buttons: ['OK'],
    });
  }
}

function createTray(): void {
  const icon = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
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

    // Nessun menu predefinito di Electron (Ricarica, strumenti per sviluppatori…).
    const template = applicationMenuTemplate(process.platform, APP_NAME);
    Menu.setApplicationMenu(template ? Menu.buildFromTemplate(template) : null);

    const registry = new DriverRegistry();
    registry.register(createCustomDescriptor());
    logger = createFileLogger(dataDir);
    const rt = await AgentRuntime.create({
      dataDir,
      registry,
      logger,
      version: app.getVersion(),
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
      getActivity: () => rt.agent.activity(),
      onChange: refreshTray,
    });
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

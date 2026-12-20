// Blackwall Lab desktop shell. Offline defensive research simulation: loads only the in-process loopback server.
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell, type IpcMainInvokeEvent } from 'electron';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

interface RunningServer { port: number; url: string; token: string; close(): Promise<void> }

const OPEN_EXTERNAL_HOSTS = new Set(['nodejs.org', 'www.nodejs.org']);
let srv: RunningServer | null = null;
let origin = '';
let win: BrowserWindow | null = null;
let quitting = false;

if (process.env.BLACKWALL_USER_DATA_DIR) app.setPath('userData', process.env.BLACKWALL_USER_DATA_DIR);

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
}

const sameOrigin = (url: string): boolean => {
  try { return !!origin && new URL(url).origin === origin; } catch { return false; }
};

function assertSender(e: IpcMainInvokeEvent): void {
  const url = e.senderFrame?.url ?? '';
  if (!sameOrigin(url)) throw new Error('blackwall: IPC rejected (unexpected origin)');
}

function registerIpc(): void {
  ipcMain.handle('blackwall:get-info', (e) => {
    assertSender(e);
    return { version: app.getVersion(), isDesktop: true, dataFolder: 'Blackwall Lab data folder' };
  });
  ipcMain.handle('blackwall:open-data-folder', async (e) => {
    assertSender(e);
    const err = await shell.openPath(app.getPath('userData'));
    return { ok: err === '' };
  });
  ipcMain.handle('blackwall:quit', (e) => {
    assertSender(e);
    app.quit();
    return { ok: true };
  });
}

function hardenSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest((details, cb) => {
    const u = details.url;
    if (u.startsWith('devtools:') || u.startsWith('data:') || u.startsWith('blob:')) return cb({});
    cb({ cancel: !sameOrigin(u) });
  });
  ses.on('will-download', (_e, item) => {
    const safe = basename(item.getFilename()).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'download';
    item.setSaveDialogOptions({ defaultPath: join(app.getPath('documents'), safe), title: 'Save export' });
  });
}

app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (ev) => ev.preventDefault());
  wc.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.protocol === 'https:' && OPEN_EXTERNAL_HOSTS.has(u.hostname)) void shell.openExternal(u.toString());
    } catch { /* ignore */ }
    return { action: 'deny' };
  });
  const block = (ev: { preventDefault(): void }, url: string): void => { if (!sameOrigin(url)) ev.preventDefault(); };
  wc.on('will-navigate', (ev) => block(ev, ev.url));
  wc.on('will-redirect', (ev) => block(ev, ev.url));
  wc.on('will-frame-navigate', (ev) => block(ev, ev.url));
});

function createWindow(url: string): void {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1100, minHeight: 700, show: false, backgroundColor: '#050b18',
    title: 'Blackwall Lab', autoHideMenuBar: true,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
      webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, spellcheck: false,
      preload: join(import.meta.dirname, 'preload.cjs'),
    },
  });
  const w = win;
  const showTimer = setTimeout(() => { if (!w.isDestroyed() && !w.isVisible()) w.show(); }, 20_000);
  w.once('ready-to-show', () => { clearTimeout(showTimer); if (!w.isDestroyed()) w.show(); });
  w.webContents.on('did-fail-load', (_e, errorCode, _desc, _url, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // -3 = ABORTED (e.g. a blocked navigation)
    clearTimeout(showTimer);
    dialog.showErrorBox('Blackwall Lab could not load its window',
      'The local simulation page failed to load. Close other copies of Blackwall Lab and start the app again.');
    quitting = true;
    app.exit(1);
  });
  w.on('closed', () => { clearTimeout(showTimer); win = null; });
  void win.loadURL(url);
}

async function startBackend(): Promise<void> {
  const userData = app.getPath('userData');
  const resources = app.isPackaged ? process.resourcesPath : join(import.meta.dirname, '..', '..');
  const serverDir = join(import.meta.dirname, '..', 'server');
  process.env.BLACKWALL_HOME = userData;
  process.env.BLACKWALL_DESKTOP = '1';
  process.env.BLACKWALL_RELEASE = app.getVersion();
  const webDist = process.env.BLACKWALL_WEB_DIST ?? (app.isPackaged ? join(resources, 'web') : join(resources, 'apps', 'web', 'dist'));
  process.env.BLACKWALL_WEB_DIST = webDist;
  // Spawned as a plain file by a child process: it must live outside the asar archive.
  process.env.BLACKWALL_FIXTURE_CHILD = join(serverDir, 'fixture-child.mjs').replace('app.asar', 'app.asar.unpacked');
  const mod = (await import(pathToFileURL(join(serverDir, 'server.mjs')).href)) as { startServer(o: Record<string, unknown>): Promise<RunningServer> };
  srv = await mod.startServer({ port: 0, desktop: true, webDist, dataDir: join(userData, 'data'), runsDir: join(userData, 'runs') });
  origin = new URL(srv.url).origin;
}

async function shutdown(): Promise<void> {
  const closing = srv ? srv.close().catch(() => undefined) : Promise.resolve();
  await Promise.race([closing, new Promise((r) => setTimeout(r, 5000))]);
  app.exit(0);
}

app.on('before-quit', (e) => {
  e.preventDefault();
  if (quitting) return; // shutdown in progress; it ends with app.exit(), which does not emit before-quit
  quitting = true;
  void shutdown();
});
app.on('window-all-closed', () => app.quit());

void app.whenReady().then(async () => {
  try {
    await startBackend();
  } catch (err) {
    if (!app.isPackaged) console.error(err);
    dialog.showErrorBox('Blackwall Lab could not start',
      'The local simulation server failed to start. Close other copies of Blackwall Lab, make sure the data folder is writable and has free space, then try again.');
    quitting = true;
    app.exit(1);
    return;
  }
  hardenSession();
  registerIpc();
  Menu.setApplicationMenu(app.isPackaged ? null : Menu.buildFromTemplate([{ label: 'View', submenu: [{ role: 'toggleDevTools' }] }]));
  createWindow(srv!.url);
  console.log(`Blackwall Lab desktop ready on ${origin}`);
});

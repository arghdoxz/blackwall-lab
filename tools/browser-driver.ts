import { spawn, type ChildProcess } from 'node:child_process';
import { access, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

type JsonObject = Record<string, unknown>;

export interface BrowserDriver {
  send(method: string, params?: JsonObject): Promise<unknown>;
  evaluate<T>(expression: string): Promise<T>;
  close(): Promise<void>;
}

const STARTUP_TIMEOUT_MS = 15_000;

function browserCandidates(): string[] {
  const candidates = [process.env.BLACKWALL_TEST_BROWSER];
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean) as string[];
    for (const root of roots) {
      candidates.push(join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  }
  return [...new Set(candidates.filter((value): value is string => Boolean(value)))];
}

async function findBrowser(): Promise<string> {
  for (const candidate of browserCandidates()) {
    try {
      await access(candidate);
      return candidate;
    } catch { /* try the next exact standard location */ }
  }
  throw new Error('Chrome or Edge was not found; set BLACKWALL_TEST_BROWSER to its executable.');
}

function getTargets(url: string): Promise<{ type: string; webSocketDebuggerUrl?: string }[]> {
  return fetch(url, { signal: AbortSignal.timeout(1000) }).then(async response => {
    if (!response.ok) throw new Error(`DevTools returned HTTP ${response.status}`);
    const targets = await response.json();
    if (!Array.isArray(targets)) throw new Error('Unexpected DevTools target list');
    return targets.filter((target): target is { type: string; webSocketDebuggerUrl?: string } =>
      typeof target?.type === 'string' && (target.webSocketDebuggerUrl === undefined || typeof target.webSocketDebuggerUrl === 'string'));
  });
}

export async function launchBrowser(workDir: string, graphics: 'disabled' | 'hardware' | 'software' = 'disabled'): Promise<BrowserDriver> {
  const executable = await findBrowser();
  const temporaryRoot = await realpath(tmpdir());
  const profile = await mkdtemp(join(temporaryRoot, 'blackwall-cdp-'));
  let child: ChildProcess | undefined;
  let socket: WebSocket | undefined;
  let closed = false;
  let nextId = 0;
  let browserError = '';
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const rejectPending = (error: Error) => {
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); }
    pending.clear();
  };
  const cleanup = async () => {
    if (closed) return;
    closed = true;
    socket?.close();
    rejectPending(new Error('Browser closed'));
    if (child && child.exitCode === null) {
      child.kill();
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 1500);
        child!.once('exit', () => { clearTimeout(timer); resolve(); });
      });
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    const actualProfile = await realpath(profile);
    if (dirname(actualProfile) !== temporaryRoot || actualProfile !== profile) throw new Error('Unexpected browser profile path');
    await rm(actualProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  };
  try {
    const graphicsArgs = graphics === 'disabled' ? ['--disable-gpu'] : graphics === 'software'
      ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
    child = spawn(executable, ['--headless=new', ...graphicsArgs, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { cwd: workDir, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    child.stderr?.on('data', (chunk: Buffer) => { browserError = (browserError + chunk.toString()).slice(-2500); });
    child.on('error', (error) => { browserError = error.message; });
    const started = Date.now();
    let port: string | undefined;
    while (Date.now() - started < STARTUP_TIMEOUT_MS) {
      if (child.exitCode !== null) throw new Error(`Browser exited during startup (${child.exitCode}). ${browserError}`);
      try { port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]; if (port) break; } catch { /* Chrome has not written the port yet */ }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!port) throw new Error('Timed out waiting for Chrome DevToolsActivePort.');
    const base = `http://127.0.0.1:${port}`;
    let page: Awaited<ReturnType<typeof getTargets>>[number] | undefined;
    while (Date.now() - started < STARTUP_TIMEOUT_MS) {
      try { page = (await getTargets(`${base}/json/list`)).find((target) => target.type === 'page'); if (page?.webSocketDebuggerUrl) break; } catch { /* DevTools endpoint is still starting */ }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!page?.webSocketDebuggerUrl) throw new Error('Timed out waiting for the about:blank page target.');
    const endpoint = new URL(page.webSocketDebuggerUrl);
    if (endpoint.protocol !== 'ws:' || endpoint.hostname !== '127.0.0.1' || endpoint.port !== port) throw new Error('Unexpected browser DevTools address');
    socket = new WebSocket(endpoint);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out connecting to DevTools WebSocket.')), 5000);
      socket!.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      socket!.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Could not connect to DevTools WebSocket.')); }, { once: true });
    });
    socket.addEventListener('close', (event) => rejectPending(new Error(`DevTools WebSocket closed (${event.code}). ${browserError}`)));
    socket.addEventListener('error', () => rejectPending(new Error(`DevTools WebSocket error. ${browserError}`)));
    socket.addEventListener('message', event => {
      const message = JSON.parse(String(event.data));
      if (typeof message.id !== 'number') return;
      const task = pending.get(message.id);
      if (!task) return;
      pending.delete(message.id);
      clearTimeout(task.timer);
      if (message.error) task.reject(new Error(message.error.message)); else task.resolve(message.result);
    });
    const send = (method: string, params: JsonObject = {}) => new Promise<unknown>((resolve, reject) => {
      if (closed || socket?.readyState !== WebSocket.OPEN) return reject(new Error('Browser connection is closed.'));
      const id = ++nextId;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`DevTools command timed out: ${method}`)); }, 8000);
      pending.set(id, { resolve, reject, timer });
      socket!.send(JSON.stringify({ id, method, params }));
    });
    return {
      send,
      async evaluate<T>(expression: string): Promise<T> {
        const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }) as {
          exceptionDetails?: { text?: string; exception?: { description?: string } }; result?: { value?: T };
        };
        if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text ?? 'Browser evaluation failed.');
        return response.result?.value as T;
      },
      close: cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

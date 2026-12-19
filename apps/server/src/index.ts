import { spawn } from 'node:child_process';
import { DEFAULT_PORT, startServer } from './app';

const envPort = process.env.BLACKWALL_PORT;
const wanted = envPort && /^\d+$/.test(envPort) && Number(envPort) <= 65535 ? Number(envPort) : DEFAULT_PORT;

const srv = await startServer({ port: wanted });
if (srv.port !== wanted) console.log(`Port ${wanted} was busy; using a free port instead.`);
console.log(`Blackwall Lab is running at ${srv.url}`);
console.log('Press Ctrl+C to stop. Providers use loopback unless a remote route is enabled for this session.');

if (process.env.BLACKWALL_OPEN === '1') {
  const [cmd, args] =
    process.platform === 'win32' ? ['cmd.exe', ['/c', 'start', '""', srv.url]] : process.platform === 'darwin' ? ['open', [srv.url]] : ['xdg-open', [srv.url]];
  try {
    spawn(cmd, args as string[], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: process.platform === 'win32' }).unref();
  } catch {
    console.log(`Could not open the browser automatically. Open ${srv.url} yourself.`);
  }
}

let closing = false;
const shutdown = (sig: string) => {
  if (closing) return;
  closing = true;
  console.log(`\n${sig} received, stopping...`);
  void srv.close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

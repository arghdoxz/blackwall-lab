import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

export interface StaticResult {
  status: number;
  type: string;
  body: Buffer | string;
  isIndex?: boolean;
}

/** Resolve a URL pathname to a file under dist (no traversal). Missing extension-less paths fall back to index.html (SPA). */
export function serveStatic(distDir: string, pathname: string, token: string): StaticResult {
  const indexFile = join(distDir, 'index.html');
  if (!existsSync(indexFile)) {
    return { status: 503, type: TYPES['.txt']!, body: 'The web UI has not been built yet. Run "npm run build" in the project folder.' };
  }
  const index = (): StaticResult => ({
    status: 200, type: TYPES['.html']!, isIndex: true,
    body: readFileSync(indexFile, 'utf8').replace('__BLACKWALL_SESSION__', token),
  });
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return { status: 400, type: TYPES['.txt']!, body: 'bad request' };
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return { status: 400, type: TYPES['.txt']!, body: 'bad request' };
  const root = resolve(distDir);
  const target = resolve(root, '.' + decoded);
  if (target !== root && !target.startsWith(root + sep)) return { status: 403, type: TYPES['.txt']!, body: 'forbidden' };
  if (decoded === '/' || decoded === '') return index();
  if (existsSync(target) && statSync(target).isFile()) {
    if (target === resolve(indexFile)) return index();
    return { status: 200, type: TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream', body: readFileSync(target) };
  }
  if (extname(decoded)) return { status: 404, type: TYPES['.txt']!, body: 'not found' };
  return index();
}

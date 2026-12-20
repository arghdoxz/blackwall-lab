// Distribution scan: fails when a folder, an .asar inside it, or a zip holds private data, secrets or personal paths.
// Usage: npx tsx tools/dist-scan.ts <folder-or-zip>   (exit 0 clean, 1 findings)
import { closeSync, existsSync, mkdtempSync, openSync, readSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { execFileSync } from 'node:child_process';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const FORBIDDEN_NAME: Array<[RegExp, string]> = [
  [/\.sqlite3?(-wal|-shm|-journal)?$/i, 'sqlite database'], [/\.db(-wal|-shm|-journal)?$/i, 'database'],
  [/\.(gguf|safetensors|onnx|pt|pth|ckpt)$/i, 'model weights'],
  [/(^|\/)\.env(\..*)?$/i, 'env file'],
  [/(^|\/)config\/local\.json$/i, 'local config'],
  [/(^|\/)(runs|data|experiments|reports|brief|prompts|\.git)(\/|$)/i, 'private folder'],
  [/(^|\/)(AGENTS|CLAUDE|HANDOVER|CHECKPOINT)\.md$/i, 'internal doc'],
  [/(^|\/)k_tmp\.ts$/i, 'scratch file'],
];
const FORBIDDEN_TEXT: Array<[RegExp, string]> = [
  [/C:\\{1,2}Users\\/i, 'C:\\Users path'], [/C:\/Users\//i, 'C:/Users path'],
  [/Basalt-Ada/i, 'Basalt-Ada'], [/@gmail\.com/i, 'email address'],
  [/gho_[A-Za-z0-9]{8,}/, 'GitHub token'], [/ghp_[A-Za-z0-9]{8,}/, 'GitHub token'], [/sk-ant-[A-Za-z0-9_-]{6,}/, 'Anthropic key'],
  [/Bearer\s+[A-Za-z0-9._~+/=-]{20,}/, 'bearer token'],
  [/[A-Za-z]:\\{1,2}Programming\\{1,2}BlackwallLab/i, 'repo path'], [/[A-Za-z]:\/Programming\/BlackwallLab/i, 'repo path'],
];
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function gitConfig(key: string): string {
  try { return execFileSync('git', ['config', '--get', key], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
}
/**
 * Personal identifiers are never hard-coded in tracked source. They are derived at run time from this machine:
 * the OS username, git user.name / user.email (and its local part), an optional git-ignored
 * config/dist-scan.local.json ({"identifiers": [...]}) and BLACKWALL_SCAN_IDENTIFIERS (comma-separated).
 * Words shorter than 4 characters are ignored to avoid false positives.
 */
export function localIdentifiers(): string[] {
  const raw: string[] = [];
  try { raw.push(userInfo().username); } catch { /* no user */ }
  const name = gitConfig('user.name'); const email = gitConfig('user.email');
  raw.push(name, ...name.split(/\s+/), email, email.split('@')[0] ?? '');
  const local = join(fileURLToPath(new URL('..', import.meta.url)), 'config', 'dist-scan.local.json');
  try { const j = JSON.parse(readFileSync(local, 'utf8')) as { identifiers?: unknown }; if (Array.isArray(j.identifiers)) raw.push(...j.identifiers.filter((x): x is string => typeof x === 'string')); } catch { /* optional */ }
  raw.push(...(process.env.BLACKWALL_SCAN_IDENTIFIERS ?? '').split(','));
  const generic = new Set(['user', 'admin', 'administrator', 'owner', 'runner', 'blackwall', 'claude']);
  return [...new Set(raw.map((x) => x.trim()).filter((x) => x.length >= 4 && !generic.has(x.toLowerCase())))];
}
export function identityPatterns(): Array<[RegExp, string]> {
  return localIdentifiers().map((id) => [new RegExp(`(^|[^A-Za-z0-9])${escapeRe(id)}($|[^A-Za-z0-9])`, 'i'), 'personal identifier']);
}
/** A file is binary when its first 8 KB holds a NUL byte; every other file is content-scanned. */
function isBinary(abs: string): boolean {
  const fd = openSync(abs, 'r');
  try {
    const buf = Buffer.alloc(8192);
    const n = readSync(fd, buf, 0, 8192, 0);
    return buf.subarray(0, n).includes(0);
  } finally { closeSync(fd); }
}
// Electron's own payload is not ours to scan for content.
const SKIP_CONTENT = /(^|\/)(locales|resources\/default_app\.asar|LICENSE[^/]*|LICENSES\.chromium\.html|version)$|\.(dll|exe|pak|bin|dat|so|node)$/i;

export interface Finding { where: string; reason: string }

function walk(dir: string, rel = '', out: Array<{ abs: string; rel: string }> = []): Array<{ abs: string; rel: string }> {
  for (const n of readdirSync(dir)) {
    const abs = join(dir, n), r = rel ? `${rel}/${n}` : n;
    if (statSync(abs).isDirectory()) walk(abs, r, out); else out.push({ abs, rel: r });
  }
  return out;
}

function checkName(rel: string, out: Finding[]): void {
  const p = rel.replace(/\\/g, '/');
  if (/(^|\/)config\/local\.example\.json$/i.test(p)) return;
  if (/(^|\/)node_modules\//.test(p)) return;
  for (const [re, why] of FORBIDDEN_NAME) if (re.test(p)) { out.push({ where: p, reason: `forbidden name (${why})` }); return; }
}
let identityCache: Array<[RegExp, string]> | undefined;
function checkText(rel: string, text: string, out: Finding[]): void {
  identityCache ??= identityPatterns();
  for (const [re, why] of [...FORBIDDEN_TEXT, ...identityCache]) if (re.test(text)) out.push({ where: rel, reason: `forbidden content (${why})` });
}

function scanFolder(dir: string, label = '', out: Finding[] = []): Finding[] {
  for (const f of walk(dir)) {
    const rel = label ? `${label}/${f.rel}` : f.rel;
    if (extname(f.abs).toLowerCase() === '.asar') {
      checkName(rel, out);
      const tmp = mkdtempSync(join(tmpdir(), 'bw-asar-'));
      try {
        const asar = require('@electron/asar') as { extractAll(a: string, d: string): void };
        asar.extractAll(f.abs, tmp);
        scanFolder(tmp, `${rel}!`, out);
      } finally { rmSync(tmp, { recursive: true, force: true }); }
      continue;
    }
    checkName(rel, out);
    if (SKIP_CONTENT.test(rel.replace(/\\/g, '/')) || statSync(f.abs).size > 32 * 1024 * 1024 || isBinary(f.abs)) continue;
    checkText(rel, readFileSync(f.abs, 'utf8'), out);
  }
  return out;
}

async function scanZip(file: string): Promise<Finding[]> {
  const out: Finding[] = [];
  const tmp = mkdtempSync(join(tmpdir(), 'bw-zip-'));
  try {
    const { execFileSync } = await import('node:child_process');
    const sysTar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    const tar = existsSync(sysTar) ? sysTar : 'tar';
    // tar (bsdtar on Windows) reads zip; list names first so a name hit is reported even if extraction is partial.
    const names = execFileSync(tar, ['-tf', file], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split(/\r?\n/).filter(Boolean);
    for (const n of names) checkName(n, out);
    execFileSync(tar, ['-xf', file, '-C', tmp], { maxBuffer: 256 * 1024 * 1024 });
    scanFolder(tmp, '', out);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  return out;
}

export async function scanPath(target: string): Promise<Finding[]> {
  identityCache = identityPatterns();
  const p = resolve(target);
  if (!existsSync(p)) throw new Error(`not found: ${basename(p)}`);
  const res = statSync(p).isDirectory() ? scanFolder(p) : await scanZip(p);
  const seen = new Set<string>();
  return res.filter((f) => { const k = `${f.where}|${f.reason}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (!target) { console.error('usage: tsx tools/dist-scan.ts <folder-or-zip>'); process.exit(2); }
  const findings = await scanPath(target);
  if (findings.length) {
    console.error(`dist-scan: ${findings.length} finding(s)`);
    for (const f of findings) console.error(`  ${f.where}: ${f.reason}`);
    process.exit(1);
  }
  console.log('dist-scan: clean');
}

export interface Args {
  cmd: string;
  positional: string[];
  flags: Map<string, string | true>;
}

const BOOL_FLAGS = new Set(['mock-provider', 'help', 'verbose', 'json', 'coordinated', 'allow-remote', 'mock-outage', 'retry-failed', 'sandbox', 'with-computer']);

export function parseArgs(argv: string[]): Args {
  const [cmd = 'help', ...rest] = argv;
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (eq > 0) flags.set(name, a.slice(eq + 1));
      else if (BOOL_FLAGS.has(name)) flags.set(name, true);
      else {
        const v = rest[++i];
        if (v === undefined) throw new UsageError(`Flag --${name} needs a value`);
        flags.set(name, v);
      }
    } else positional.push(a);
  }
  return { cmd, positional, flags };
}

export class UsageError extends Error {}

export function flagStr(a: Args, name: string): string | undefined {
  const v = a.flags.get(name);
  return typeof v === 'string' ? v : undefined;
}
export function flagInt(a: Args, name: string, def: number): number {
  const v = flagStr(a, name);
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new UsageError(`--${name} must be a non-negative integer, got "${v}"`);
  return n;
}

export function table(headers: string[], rows: (string | number)[][]): string {
  const cells = [headers, ...rows.map((r) => r.map(String))];
  const widths = headers.map((_, c) => Math.max(...cells.map((r) => (r[c] ?? '').length)));
  const line = (r: string[]) => r.map((x, c) => x.padEnd(widths[c]!)).join('  ').trimEnd();
  return [line(cells[0]!), widths.map((w) => '-'.repeat(w)).join('  '), ...cells.slice(1).map(line)].join('\n');
}

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
}

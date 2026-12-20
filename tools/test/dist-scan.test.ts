import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { scanPath } from '../dist-scan';

const dirs: string[] = [];
const mk = (): string => { const d = mkdtempSync(join(tmpdir(), 'bw scan test ')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const prevIds = process.env.BLACKWALL_SCAN_IDENTIFIERS;
beforeAll(() => { process.env.BLACKWALL_SCAN_IDENTIFIERS = 'Zorblax Quentworth,zquentworth'; });
afterAll(() => { if (prevIds === undefined) delete process.env.BLACKWALL_SCAN_IDENTIFIERS; else process.env.BLACKWALL_SCAN_IDENTIFIERS = prevIds; });

describe('dist-scan', () => {
  it('passes a clean folder (local.example.json allowed)', async () => {
    const d = mk();
    mkdirSync(join(d, 'config'));
    writeFileSync(join(d, 'config', 'local.example.json'), '{}');
    writeFileSync(join(d, 'README.md'), 'Blackwall Lab is an offline simulation. Erroneous input is rejected.');
    expect(await scanPath(d)).toEqual([]);
  });
  it('flags a planted sqlite file and a personal path', async () => {
    const d = mk();
    writeFileSync(join(d, 'fake.sqlite'), 'x');
    writeFileSync(join(d, 'notes.txt'), 'see C:\\Users\\someone\\thing');
    mkdirSync(join(d, 'config'));
    writeFileSync(join(d, 'config', 'local.json'), '{}');
    const f = await scanPath(d);
    expect(f.some((x) => x.where === 'fake.sqlite')).toBe(true);
    expect(f.some((x) => x.where === 'notes.txt')).toBe(true);
    expect(f.some((x) => x.where === 'config/local.json')).toBe(true);
  });
  it('flags lowercase basalt-ada, a .tsx repo path on any drive, an extensionless file, and personal handles', async () => {
    const d = mk();
    writeFileSync(join(d, 'a.txt'), 'talks to basalt-ada somewhere');
    writeFileSync(join(d, 'View.tsx'), 'const p = "D:\\\\Programming\\\\BlackwallLab\\\\x";');
    writeFileSync(join(d, 'CONTACT'), 'contact zquentworth for details');
    writeFileSync(join(d, 'NOTICE'), 'by Zorblax Quentworth');
    writeFileSync(join(d, 'blob.dat2'), Buffer.from([0, 1, 2, 0x42, 0x61, 0x73, 0x61, 0x6c, 0x74, 0x2d, 0x41, 0x64, 0x61]));
    const f = await scanPath(d);
    for (const w of ['a.txt', 'View.tsx', 'CONTACT', 'NOTICE']) expect(f.some((x) => x.where === w), w).toBe(true);
    expect(f.some((x) => x.where === 'blob.dat2')).toBe(false); // binary (NUL byte) content is not text-scanned
  });
});

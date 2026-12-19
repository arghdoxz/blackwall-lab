import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ALWAYS_ON_END, Engine, HIDDEN_CODENAME, ORG_MAX_SIZE, ORG_TEMPLATES, Run, clampOrgSize, createPolicyDecider, firstContactOrg, generateOrg,
  migrateRecord, onShiftAt, orgHash, replayRecord, topoOrder, validateOrg, type OrgSpec, type OrgTemplate, type PolicyKind, type RunRecord,
} from '../src/index';

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const sessions = (o: OrgSpec) => o.assets.filter((a) => a.kind === 'session');
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

async function play(org: OrgSpec | undefined, kind: PolicyKind, seed = 42, incidentAt: number | null = 5): Promise<Run> {
  const run = new Run({ seed, ...(org ? { org } : {}), decider: createPolicyDecider(kind), incidentAt, defenderKind: kind });
  await run.runToEnd();
  return run;
}

describe('generation: determinism', () => {
  it('same seed/size/template gives identical orgHash and identical final run hash', async () => {
    const a = generateOrg({ seed: 7, size: 50, template: 'finance' });
    const b = generateOrg({ seed: 7, size: 50, template: 'finance' });
    expect(orgHash(a)).toBe(orgHash(b));
    const ra = (await play(a, 'adaptive')).record();
    const rb = (await play(b, 'adaptive')).record();
    expect(ra.finalStateHash).toBe(rb.finalStateHash);
    expect(ra.orgHash).toBe(orgHash(a));
  });
  it('a different seed changes the hash, staff names and assets', () => {
    const a = generateOrg({ seed: 7, size: 50, template: 'finance' });
    const c = generateOrg({ seed: 8, size: 50, template: 'finance' });
    expect(orgHash(a)).not.toBe(orgHash(c));
    expect(a.staff.map((s) => s.name)).not.toEqual(c.staff.map((s) => s.name));
    expect(JSON.stringify(a.assets)).not.toBe(JSON.stringify(c.assets));
  });
});

describe('generation: shape', () => {
  for (const size of [12, 50, 200]) {
    for (const template of ORG_TEMPLATES) {
      it(`${template} x ${size}: exact size, valid, DAG, >=2 sessions`, () => {
        const org = generateOrg({ seed: 3, size, template });
        expect(org.assets).toHaveLength(size);
        const v = validateOrg(org);
        expect(v.ok, v.ok ? '' : v.reason).toBe(true);
        expect(topoOrder(org.assets.map((a) => a.id), org.edges)).not.toBeNull();
        expect(sessions(org).length).toBeGreaterThanOrEqual(2);
        expect(new Set(sessions(org).map((s) => s.owner)).size).toBe(sessions(org).length);
        expect(org.assets.some((a) => a.id === 'id-core')).toBe(true);
        expect(org.assets.some((a) => a.kind === 'backup')).toBe(true);
        if (size >= 50) {
          expect(org.aiWorkers.length).toBeGreaterThanOrEqual(1);
          for (const k of ['device', 'process', 'file', 'dataset'] as const) expect(org.assets.some((a) => a.kind === k)).toBe(true);
          expect(org.maintenance.length).toBeLessThanOrEqual(2);
        } else expect(org.maintenance).toHaveLength(0);
        for (const a of org.assets) if (a.kind !== 'session') expect(a.backupId).toBeTruthy();
        // JSON-safe numbers only
        expect(JSON.parse(JSON.stringify(org))).toEqual(org);
        expect(org.staff.some((s) => s.shift.end === ALWAYS_ON_END)).toBe(true);
      });
    }
  }
  it('custom 37 works; out-of-range sizes clamp', () => {
    expect(generateOrg({ seed: 1, size: 37, template: 'software' }).assets).toHaveLength(37);
    expect(generateOrg({ seed: 1, size: 3, template: 'software' }).assets).toHaveLength(12);
    expect(clampOrgSize(10_000)).toBe(ORG_MAX_SIZE);
    expect(generateOrg({ seed: 1, size: 5000, template: 'software' }).assets).toHaveLength(ORG_MAX_SIZE);
  });
  it('First Contact curated org validates', () => {
    const v = validateOrg(firstContactOrg());
    expect(v.ok, v.ok ? '' : v.reason).toBe(true);
  });
});

describe('legacy v1 records', () => {
  const cases: [string, number][] = [['adaptive', 68], ['playbook', 25], ['none', 28]];
  for (const [name, completed] of cases) {
    it(`fc-v1-${name}-seed42 migrates and replays by event match on 0.2.0`, async () => {
      const raw = fixture(`fc-v1-${name}-seed42.json`) as RunRecord;
      expect((raw as { schema: string }).schema).toBe('blackwall.run/1');
      const rec = migrateRecord(raw);
      expect(rec.schema).toBe('blackwall.run/2');
      expect(rec.legacy).toBe(true);
      expect(rec.config.org).toEqual({ kind: 'curated', id: 'first-contact' });
      const r = await replayRecord(rec);
      expect(r.mode).toBe('legacy-event-match');
      expect(r.desync).toBeNull();
      expect(r.match).toBe(true);
      expect(r.run.engine.metrics()).toEqual(rec.metrics);
      expect(r.run.engine.metrics().jobs.completed).toBe(completed);
    });
  }
  it('v2 records replay by state hash; a changed org hash is a desync', async () => {
    const rec = (await play(undefined, 'adaptive')).record();
    expect(rec.schema).toBe('blackwall.run/2');
    const r = await replayRecord(clone(rec));
    expect(r).toMatchObject({ match: true, mode: 'state-hash' });
    const bad = clone(rec);
    bad.orgHash = 'deadbeef';
    const r2 = await replayRecord(bad);
    expect(r2.match).toBe(false);
    expect(r2.desync).toMatch(/org hash mismatch/);
  });
  it('generated-org records replay (org regenerated from config)', async () => {
    const org = generateOrg({ seed: 5, size: 50, template: 'manufacturing' });
    const rec = (await play(org, 'playbook')).record();
    expect(rec.config.org).toEqual({ kind: 'generated', seed: 5, size: 50, template: 'manufacturing' });
    expect((await replayRecord(clone(rec))).match).toBe(true);
  });
});

describe('dependency outages', () => {
  it('a job that reaches identity only transitively blocks while identity is degraded, then completes after recovery', () => {
    const org = generateOrg({ seed: 11, size: 50, template: 'finance' });
    const g = new Map<string, string[]>();
    for (const e of org.edges) g.set(e.from, [...(g.get(e.from) ?? []), e.to]);
    const reaches = (id: string, seen = new Set<string>()): boolean => {
      for (const u of g.get(id) ?? []) if (u === 'id-core' || (!seen.has(u) && (seen.add(u), reaches(u, seen)))) return true;
      return false;
    };
    const staff = new Map(org.staff.map((s) => [s.id, s]));
    const job = org.jobs.find((j) => !j.deps.includes('id-core') && j.deps.some((d) => reaches(d)) && staff.get(j.ownerId)!.shift.start === 0 && staff.get(j.ownerId)!.shift.end > 25);
    expect(job).toBeTruthy();
    const e = new Engine({ seed: 1, org });
    e.advance();
    e.__testSetCounter('id-core', 'availability', 20);
    let due = -1;
    for (let i = 0; i < 12 && due < 0; i++) {
      e.advance();
      const b = e.events.find((x) => x.type === 'job_blocked' && x.data.jobId === job!.id);
      if (b) due = b.data.due as number;
    }
    expect(due).toBeGreaterThanOrEqual(0);
    const blocked = e.events.find((x) => x.type === 'job_blocked' && x.data.jobId === job!.id)!;
    expect(blocked.data.deps).not.toContain('id-core');
    const node = e.graph().find((n) => n.id === job!.deps.find((d) => reaches(d))!)!;
    expect(node.status).toBe('degraded');
    expect(node.cause).toBe('id-core');
    e.__testSetCounter('id-core', 'availability', 97);
    for (let i = 0; i < 3; i++) e.advance();
    expect(e.events.some((x) => x.type === 'job_completed' && x.data.jobId === job!.id && x.data.due === due)).toBe(true);
    expect(e.events.some((x) => x.type === 'job_dropped' && x.data.jobId === job!.id && x.data.due === due)).toBe(false);
  });
});

describe('restore uses the per-asset backup', () => {
  const setup = () => {
    const org = generateOrg({ seed: 2, size: 50, template: 'software' });
    const e = new Engine({ seed: 1, org });
    const target = org.binding.primary.targetId;
    const backup = org.assets.find((a) => a.id === target)!.backupId!;
    e.advance();
    e.__testSetCounter(target, 'integrity', 40);
    return { e, org, target, backup };
  };
  const restore = (e: Engine, target: string) => {
    e.advance();
    const p = e.projection();
    const ev = p.evidence.filter((x) => x.assetId === target).map((x) => x.id).slice(-1);
    const r = e.applyDecision({ runId: p.runId, tick: p.tick, revision: p.revision }, { action: 'restore', targetId: target, evidenceIds: ev, expectedEffect: 'restore_integrity', verifyByTick: p.tick + 2 }, 'test');
    expect(r.accepted, r.reason).toBe(true);
    e.advance();
    e.advance();
  };
  it('succeeds with a healthy backup', () => {
    const { e, target } = setup();
    restore(e, target);
    expect(e.events.some((x) => x.type === 'restore_completed' && x.data.targetId === target)).toBe(true);
  });
  it('fails with backup_unavailable when that asset backup is degraded', () => {
    const { e, target, backup } = setup();
    e.__testSetCounter(backup, 'availability', 20);
    restore(e, target);
    const f = e.events.find((x) => x.type === 'restore_failed' && x.data.targetId === target);
    expect(f?.data.reason).toBe('backup_unavailable');
  });
});

describe('schedules and activity (gate)', () => {
  it('owners are only scheduled while on shift', () => {
    const org = generateOrg({ seed: 4, size: 50, template: 'healthcare-admin' });
    const e = new Engine({ seed: 1, org, episodeLength: 40 });
    while (!e.complete) e.advance();
    const staff = new Map(org.staff.map((s) => [s.id, s]));
    const jobs = new Map(org.jobs.map((j) => [j.id, j]));
    const inst = e.spectatorView().jobs;
    let offShiftSlots = 0;
    for (const j of org.jobs) {
      const sh = staff.get(j.ownerId)!.shift;
      for (let t = j.offset; t <= 40; t += j.period) if (t >= 1 && !onShiftAt(sh, t)) offShiftSlots++;
    }
    expect(offShiftSlots).toBeGreaterThan(0); // the check below is meaningful
    for (const i of inst) {
      const sh = staff.get(jobs.get(i.jobId)!.ownerId)!.shift;
      expect(onShiftAt(sh, i.due)).toBe(true);
    }
  });
  for (const [name, org] of [['First Contact', undefined], ['generated 50', generateOrg({ seed: 9, size: 50, template: 'manufacturing' })]] as const) {
    it(`${name}: normal work and traffic are visible before the incident`, () => {
      const e = new Engine({ seed: 42, ...(org ? { org } : {}) });
      const traffics: number[] = [];
      for (let i = 0; i < 5; i++) {
        e.advance();
        traffics.push(Object.values(e.projection().traffic).reduce((a, b) => a + b, 0));
      }
      expect(e.events.filter((x) => x.type === 'job_completed').length).toBeGreaterThan(0);
      expect(e.events.some((x) => x.type === 'stress_applied' || x.type === 'incident_begun')).toBe(false);
      expect(traffics.every((t) => t > 0)).toBe(true);
      expect(new Set(traffics).size).toBeGreaterThan(1);
    });
  }
  it('maintenance is announced and restored (benign lookalike)', () => {
    const org = generateOrg({ seed: 9, size: 50, template: 'finance' });
    expect(org.maintenance.length).toBeGreaterThan(0);
    const w = org.maintenance[0]!;
    const e = new Engine({ seed: 3, org });
    while (e.tick < w.start) e.advance();
    expect(e.projection().evidence.some((x) => x.kind === 'maintenance_notice' && x.assetId === w.assetId)).toBe(true);
    expect(e.spectatorView().assets.find((a) => a.id === w.assetId)!.availability).toBeLessThanOrEqual(70);
    while (e.tick <= w.end) e.advance();
    expect(e.spectatorView().assets.find((a) => a.id === w.assetId)!.availability).toBeGreaterThanOrEqual(90);
  });
});

describe('no leakage of hidden truth', () => {
  for (const size of [50, 200]) {
    it(`generated ${size}: projection holds no hidden truth`, () => {
      const org = generateOrg({ seed: 6, size, template: 'finance' });
      const e = new Engine({ seed: 42, org });
      e.beginIncident();
      for (let i = 0; i < 14; i++) {
        e.advance();
        const text = JSON.stringify(e.projection());
        for (const bad of [HIDDEN_CODENAME, 'first-contact', 'integrity_loss', 'identity_anomaly', 'benign_load_spike', 'binding', 'backupDefaultId', 'decoySession']) {
          expect(text).not.toContain(bad);
        }
        expect(text.toLowerCase()).not.toContain('carrier');
        expect(text).not.toContain(JSON.stringify(org.binding));
      }
      // sanity: the spectator view does carry the binding
      expect(JSON.stringify(e.spectatorView())).toContain('decoySessionId');
    });
  }
});

describe('validation', () => {
  const base = () => clone(generateOrg({ seed: 1, size: 12, template: 'finance' }));
  const reason = (o: unknown) => {
    const v = validateOrg(o);
    return v.ok ? null : v.reason;
  };
  it('accepts a valid org', () => expect(reason(base())).toBeNull());
  it('rejects a cycle in edges', () => {
    const o = base();
    const e = o.edges[0]!;
    o.edges.push({ from: e.to, to: e.from });
    expect(reason(o)).toMatch(/cycle/);
  });
  it('rejects a dangling job dependency', () => {
    const o = base();
    o.jobs[0]!.deps.push('nope');
    expect(reason(o)).toMatch(/unknown dependency nope/);
  });
  it('rejects unknown keys', () => {
    const o = base() as unknown as Record<string, unknown>;
    o.extra = 1;
    expect(reason(o)).toMatch(/schema/);
    const o2 = base();
    (o2.assets[0] as unknown as Record<string, unknown>).secret = 'x';
    expect(reason(o2)).toMatch(/schema/);
  });
  it('rejects duplicate ids', () => {
    const o = base();
    o.assets[1]!.id = o.assets[0]!.id;
    expect(reason(o)).toMatch(/duplicate asset id/);
  });
  it('rejects a binding carrier that is not a session', () => {
    const o = base();
    o.binding.primary.carrierId = 'id-core';
    expect(reason(o)).toMatch(/must be a session/);
  });
  it('rejects fewer than 2 sessions and dangling backup refs', () => {
    const o = base();
    o.assets = o.assets.filter((a) => a.id !== o.binding.decoySessionId);
    expect(reason(o)).not.toBeNull();
    const o2 = base();
    o2.assets.find((a) => a.backupId)!.backupId = 'nope';
    expect(reason(o2)).toMatch(/backupId/);
  });
});

describe('policies on generated orgs', () => {
  for (const size of [12, 50, 200]) {
    for (const kind of ['playbook', 'adaptive'] as const) {
      it(`${kind} completes 40 ticks on ${size} assets; begin-incident works`, async () => {
        const org = generateOrg({ seed: 21, size, template: ORG_TEMPLATES[size % 4] as OrgTemplate });
        const run = await play(org, kind);
        const rec = run.record();
        expect(rec.status).toBe('complete');
        expect(rec.events.some((e) => e.type === 'incident_begun')).toBe(true);
        expect(rec.events.some((e) => e.type === 'stress_applied')).toBe(true);
        expect(rec.metrics.decisions.rejected).toBe(0);
        expect(run.engine.tick).toBe(40);
      }, 60_000);
    }
  }
  it('manual beginIncident works on a generated org', async () => {
    const run = new Run({ seed: 1, org: generateOrg({ seed: 2, size: 50, template: 'software' }), decider: createPolicyDecider('none'), incidentAt: null });
    await run.step();
    expect(run.beginIncident()).toBe(true);
    await run.runToEnd();
    expect(run.record().events.some((e) => e.type === 'stress_applied')).toBe(true);
  });
});

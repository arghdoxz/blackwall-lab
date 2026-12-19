import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HIDDEN_CODENAME, Run, checkDecision, createPolicyDecider, generateOrg, resolveOpposition, type Decider, type DefenderProjection } from '@blackwall/core';
import { COMPACT_ABOVE, PROMPT_VERSION, buildJsonSchema, buildPrompt, compactProjection } from '../src/index';

/** Documented bound: a 200-asset compact prompt (system + user JSON, chars/4) stays under this many estimated tokens. */
const TOKEN_BOUND_200 = 6000;

async function collect(opts: { org?: ReturnType<typeof generateOrg>; kind?: 'adaptive' | 'playbook' }): Promise<DefenderProjection[]> {
  const out: DefenderProjection[] = [];
  const inner = createPolicyDecider(opts.kind ?? 'adaptive');
  const d: Decider = { origin: 'test', source: 'rules', decide: (p, s) => (out.push(p), inner.decide(p, s)) };
  await new Run({ seed: 42, ...(opts.org ? { org: opts.org } : {}), decider: d, incidentAt: 5 }).runToEnd();
  return out;
}

describe('prompt/3', () => {
  it('version is bumped', () => expect(PROMPT_VERSION).toBe('prompt/3'));

  it('keeps Phase 03 scenario, actor and card metadata out of defender prompts', async () => {
    const cfg = resolveOpposition({ scenario: 'adaptive-duel' });
    cfg.actors[0]!.id = 'actor-sentinel';
    const inner = createPolicyDecider('adaptive');
    const prompts: string[] = [];
    const decider: Decider = { ...inner, decide: (p, s) => (prompts.push(JSON.stringify(buildPrompt(p))), inner.decide(p, s)) };
    const run = new Run({ seed: 41, incidentAt: 5, decider, opposition: cfg });
    await run.runToEnd();
    const hidden = run.record().opposition!;
    expect(hidden.plays.some((p) => p.actorId === 'actor-sentinel')).toBe(true);
    expect(prompts.length).toBeGreaterThan(0);
    const serialized = prompts.join('');
    for (const value of ['actor-sentinel', hidden.scenario, hidden.label, ...hidden.plays.flatMap((p) => [p.cardId, p.zoneId])]) {
      expect(serialized).not.toContain(value);
    }
  });

  it('first-contact payload (<= 30 assets) is byte-identical to the prompt/2 snapshot', async () => {
    const snap = JSON.parse(readFileSync(new URL('./fixtures/prompt2-fc-snapshot.json', import.meta.url), 'utf8')) as string[];
    const now = (await collect({})).map((p) => JSON.stringify(compactProjection(p)));
    expect(now).toHaveLength(snap.length);
    expect(now).toEqual(snap);
    expect(now.join('')).not.toContain('traffic');
    expect(now.join('')).not.toContain('inventorySummary');
  });

  it('a 200-asset generated org compacts the inventory and stays under the token bound', async () => {
    const org = generateOrg({ seed: 6, size: 200, template: 'healthcare-admin' });
    const ps = await collect({ org });
    expect(ps.length).toBeGreaterThan(5);
    let max = 0;
    for (const p of ps) {
      const pr = buildPrompt(p);
      max = Math.max(max, pr.estimatedPromptTokens);
      const c = compactProjection(p) as { inventory: { id: string }[]; inventorySummary: { total: number; shown: number; byKind: Record<string, number> }; legalTargets: Record<string, string[]> };
      expect(p.inventory.length).toBe(200);
      expect(c.inventorySummary.total).toBe(200);
      expect(c.inventorySummary.shown).toBe(c.inventory.length);
      expect(c.inventory.length).toBeLessThan(200);
      expect(Object.values(c.inventorySummary.byKind).reduce((a, b) => a + b, 0)).toBe(200);
      // every shown legal target is a legal id for the validator (still the full legal set underneath)
      const shown = new Set(c.inventory.map((a) => a.id));
      for (const [action, ids] of Object.entries(c.legalTargets)) {
        for (const id of ids) expect(id === 'none' || id === 'org' || shown.has(id)).toBe(true);
        for (const id of ids) expect(p.legalTargets[action as keyof typeof p.legalTargets]).toContain(id);
      }
      const schema = buildJsonSchema(p) as { properties: { targetId: { enum: string[] } } };
      expect(schema.properties.targetId.enum.length).toBeLessThan(200);
      expect(pr.system + pr.user).not.toContain('traffic');
    }
    expect(max).toBeLessThan(TOKEN_BOUND_200);
  });

  it('a model choosing a shown legal id is accepted by the validator', async () => {
    const org = generateOrg({ seed: 6, size: 200, template: 'finance' });
    const ps = await collect({ org });
    const p = ps.find((x) => x.unresolvedIssues.length > 0 && x.evidence.length > 0)!;
    expect(p).toBeTruthy();
    expect(p.inventory.length).toBeGreaterThan(COMPACT_ABOVE);
    const c = compactProjection(p) as { legalTargets: Record<string, string[]> };
    const target = c.legalTargets.restrict![0]!;
    const r = checkDecision(p, { action: 'restrict', targetId: target, evidenceIds: [p.evidence[0]!.id], expectedEffect: 'stop_loss', verifyByTick: p.verifyWindow.min });
    expect(r.ok).toBe(true);
    // an id that was compacted out of the prompt is still legal for the validator
    const hidden = p.legalTargets.restrict.find((id) => !c.legalTargets.restrict!.includes(id))!;
    expect(hidden).toBeTruthy();
    expect(checkDecision(p, { action: 'restrict', targetId: hidden, evidenceIds: [p.evidence[0]!.id], expectedEffect: 'stop_loss', verifyByTick: p.verifyWindow.min }).ok).toBe(true);
  });

  for (const size of [50, 200]) {
    it(`generated ${size}: prompts contain no hidden truth`, async () => {
      const org = generateOrg({ seed: 6, size, template: 'manufacturing' });
      for (const p of await collect({ org })) {
        const pr = buildPrompt(p);
        const text = pr.system + pr.user + JSON.stringify(pr.schema);
        for (const bad of [HIDDEN_CODENAME, 'first-contact', 'integrity_loss', 'identity_anomaly', 'benign_load_spike', 'binding', 'backupDefaultId', 'decoySession']) {
          expect(text).not.toContain(bad);
        }
        expect(text.toLowerCase()).not.toContain('carrier');
        expect(text).not.toContain(JSON.stringify(org.binding));
      }
    });
  }
});

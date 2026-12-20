// Report renderers: CSV (RFC 4180, formula-injection guard), a single self-contained HTML file (inline CSS and SVG, no scripts, no network)
// and the writer. Output depends only on the report object, so regenerating is byte-identical.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { escapeXml, historyChart, pairedDiffChart, scoreStripChart } from '@blackwall/core';
import { resolveReportsDir } from '../paths';
import { METRIC_KEYS, type ArmStats, type BenchReport, type PairingReport } from './report';

const TERM_IDS = ['jobs', 'harm', 'protected', 'recovery', 'adaptation'];

function csvCell(v: string | number | boolean | null): string {
  if (v === null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  let s = v;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvHeader(): string[] {
  return ['split', 'seed', 'arm', 'role', 'pairing', 'status', 'valid', 'reasons', 'source', 'origin', 'score', ...TERM_IDS.map((t) => `term_${t}`), ...METRIC_KEYS, 'finalStateHash', 'recordHash'];
}

/** One row per job. NA terms and unavailable metrics are written as the text NA. */
export function toCsv(report: BenchReport): string {
  const lines = [csvHeader().map(csvCell).join(',')];
  for (const r of report.rows) {
    const na = (v: number | null) => (v === null ? 'NA' : v);
    const hasResult = r.valid !== null;
    const cells: (string | number | boolean | null)[] = [
      r.split, r.seed, r.arm, r.role, r.pairing, r.status, r.valid, r.reasons.join(' | '), r.source, r.origin, hasResult ? na(r.score) : null,
      ...TERM_IDS.map((t) => (hasResult ? na(r.terms[t] ?? null) : null)), ...METRIC_KEYS.map((k) => (hasResult ? na(r.metrics[k]) : null)), r.finalStateHash, r.recordHash,
    ];
    lines.push(cells.map(csvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

const e = escapeXml;
const fx = (n: number | null | undefined, d = 1) => (n === null || n === undefined ? 'n/a' : n.toFixed(d));
const sg = (n: number | null) => (n === null ? 'n/a' : `${n > 0 ? '+' : ''}${n.toFixed(1)}`);
const table = (head: string[], rows: string[][], cls = '') =>
  `<div class="scroll"><table${cls ? ` class="${cls}"` : ''}><thead><tr>${head.map((h) => `<th scope="col">${e(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${i > 0 && /^[-+\d.n/a ()[\],]+$/.test(c) ? ' class="num"' : ''}>${e(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

const CSS = `
:root{color-scheme:light dark;--bg:#EEF4F3;--surface:#fff;--raised:#E1EBEE;--line:#A9BFC5;--soft:#CBDADD;--text:#203448;--text2:#486277;--healthy:#0E6B5A;--defense:#1C5DBE;--investigate:#835600;--threat:#B0203D;--adapt:#6842BF;--warnbg:#FFF1D7;--badbg:#FFE7ED;--okbg:#DBF3EE}
@media (prefers-color-scheme:dark){:root{--bg:#0B1220;--surface:#142033;--raised:#1D2B40;--line:#324963;--soft:#223149;--text:#E7EEF5;--text2:#A3B8CA;--healthy:#72DCC4;--defense:#6BA8FF;--investigate:#F1C675;--threat:#F06A85;--adapt:#B29AF2;--warnbg:#372B25;--badbg:#3D2530;--okbg:#122E36}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.4 "Segoe UI Variable","Segoe UI",system-ui,sans-serif}
main{max-width:1100px;margin:0 auto;padding:20px 16px 48px}h1{font-size:1.5rem;margin:0 0 4px}h2{font-size:1.15rem;margin:28px 0 8px;border-bottom:1px solid var(--line);padding-bottom:4px}h3{font-size:1rem;margin:18px 0 6px}
.mono,td.num,code{font-family:"Cascadia Mono",Consolas,ui-monospace,monospace}.muted{color:var(--text2)}
.card{background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:12px 14px;margin:8px 0}
.banner{background:var(--warnbg);border:1px solid var(--investigate);border-radius:8px;padding:8px 12px;margin:8px 0}
.pass{color:var(--healthy);font-weight:600}.fail{color:var(--threat);font-weight:600}.na{color:var(--text2)}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:12.5px}th,td{text-align:left;padding:4px 8px;border-bottom:1px solid var(--soft);vertical-align:top}th{background:var(--raised);font-weight:600}td.num{text-align:right;white-space:nowrap}
.meter{background:var(--raised);border:1px solid var(--line);border-radius:4px;height:10px;width:160px;display:inline-block;vertical-align:middle;overflow:hidden}.meter>i{display:block;height:100%;background:var(--defense)}
.kv{display:grid;grid-template-columns:max-content 1fr;gap:2px 14px}.kv dt{color:var(--text2)}.kv dd{margin:0;word-break:break-all}svg{display:block;margin:6px 0}
@media print{body{background:#fff;color:#000}}`;

function armRows(arms: ArmStats[]): string[][] {
  return arms.map((a) => [
    a.arm + (a.role === 'diagnostic' ? ' (diagnostic)' : ''), String(a.n), a.score ? `${fx(a.score.mean)} +/- ${fx(a.score.sd)}` : 'n/a', a.score ? fx(a.score.median) : 'n/a',
    a.score ? `${fx(a.score.min)} to ${fx(a.score.max)}` : 'n/a', String(a.nInvalid), String(a.scoreNA),
    ...TERM_IDS.map((t) => { const s = a.terms[t]; return s ? `${s.mean === null ? 'NA' : s.mean.toFixed(2)} (${s.applicable}/${s.na} NA)` : 'n/a'; }),
  ]);
}
const armHead = ['arm', 'n', 'score mean +/- sd', 'median', 'min to max', 'invalid', 'no score', ...TERM_IDS.map((t) => `${t} mean (applicable/NA)`)];

function metricRows(arms: ArmStats[]): string[][] {
  return arms.map((a) => [a.arm, String(a.n), ...METRIC_KEYS.map((k) => { const m = a.metrics[k]; return m ? `${fx(m.mean, m.mean >= 100 ? 0 : 2)}${m.n !== a.n ? ` (n=${m.n})` : ''}` : 'NA'; })]);
}

function pairingHtml(split: string, p: PairingReport, idBase: string): string {
  const all = [...p.arms, ...p.diagnostics];
  let h = `<h3>${e(split)} / ${e(p.pairing)}</h3><p class="muted">${e(p.label)}. Seeds: ${p.seeds.length}. Reference arm: <b>${e(p.reference ?? 'none')}</b>. Ranking by mean score: ${e(p.ranking.join(' > ') || 'n/a')}.</p>`;
  h += scoreStripChart(all.filter((a) => a.n > 0).map((a) => ({ arm: a.arm, label: `${a.arm}${a.role === 'diagnostic' ? ' (diag)' : ''}`, scores: a.scores })), { id: `${idBase}-strip`, title: `Score per arm (${split}, ${p.pairing})` });
  h += `<h4>Arms (valid runs only; diagnostics are never ranked)</h4>${table(armHead, armRows(all))}`;
  h += `<h4>Raw metrics (mean over valid runs)</h4>${table(['arm', 'n', ...METRIC_KEYS], metricRows(all))}`;
  if (p.reference) {
    h += pairedDiffChart({ reference: p.reference, arms: p.paired.map((x) => ({ arm: x.arm, label: x.arm, seeds: x.seeds, diffs: x.diffs, mean: x.mean, ci: x.ci, wins: x.wins, ties: x.ties, losses: x.losses })) }, { id: `${idBase}-paired` });
    h += `<h4>Paired difference vs ${e(p.reference)}</h4>${table(['arm', 'n seeds', 'mean diff', '95% CI (bootstrap)', 'win', 'tie', 'loss'], p.paired.map((x) => [x.arm + (x.role === 'diagnostic' ? ' (diagnostic)' : ''), String(x.n), sg(x.mean), x.ci ? `[${sg(x.ci[0])}, ${sg(x.ci[1])}]` : 'n<2', String(x.wins), String(x.ties), String(x.losses)]))}`;
  }
  h += `<p>Refused (not comparable) pairs: <b>${p.refusedPairs.count}</b>.</p>`;
  if (p.refusedPairs.count) h += table(['arm', 'reference', 'seed', 'reason'], p.refusedPairs.rows.map((r) => [r.arm, r.reference, String(r.seed), r.reason]));
  h += `<div class="card"><b>Degeneracy check:</b> <span class="${p.degeneracy.pass === true ? 'pass' : p.degeneracy.pass === false ? 'fail' : 'na'}">${e(p.degeneracy.statement)}</span>${p.degeneracy.checks.length ? `<ul>${p.degeneracy.checks.map((c) => `<li>${e(c.statement)}</li>`).join('')}</ul>` : ''}</div>`;
  return h;
}

export function toHtml(report: BenchReport): string {
  const m = report.manifest, s = report.status;
  const pct = (x: number) => Math.min(100, Math.round(x * 100));
  const meter = (label: string, used: number, max: number, frac: number) => `<tr><td>${e(label)}</td><td class="num">${used} / ${max}</td><td><span class="meter" aria-hidden="true"><i style="width:${pct(frac)}%"></i></span> ${pct(frac)}%</td></tr>`;
  let h = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(`Blackwall Lab report: ${m.name}`)}</title><style>${CSS}</style></head><body><main>`;
  h += `<h1>${e(m.name)}</h1><p class="muted mono">${e(m.experimentId)} &middot; preset ${e(m.preset)} &middot; created ${e(m.createdAt)} &middot; status ${e(s.status)} &middot; ${e(report.version)}</p>`;
  h += `<div class="banner"><b>${e(report.disclaimer)}</b>${report.labels.slice(1).map((l) => `<br>${e(l)}`).join('')}</div>`;
  h += `<h2>Manifest</h2><div class="card"><dl class="kv">`
    + `<dt>pairing</dt><dd>${e(m.spec.pairing)}</dd><dt>scenario</dt><dd>${e(m.spec.scenario ?? 'first-contact (legacy)')}${m.spec.opponent ? ` / opponent ${e(m.spec.opponent)}` : ''}${m.spec.difficulty ? ` / ${e(m.spec.difficulty)}` : ''}</dd>`
    + `<dt>arms</dt><dd>${e(m.spec.arms.join(', '))}</dd><dt>seeds</dt><dd>dev ${m.spec.splits.dev.length} (${e(m.spec.splits.dev.slice(0, 3).join(', '))}${m.spec.splits.dev.length > 3 ? ', ...' : ''}); held-out ${m.spec.splits.heldout.length}</dd>`
    + `<dt>memory / visibility</dt><dd>${e(m.spec.memory)} / ${e(m.spec.visibility)}${m.spec.snapshot ? ` (snapshot ${e(m.spec.snapshot)})` : ''}</dd><dt>provider</dt><dd>${m.spec.provider.mock ? 'MOCK (not live inference)' : m.pinned.provider ? `${e(m.pinned.provider.model)} (temperature ${m.pinned.provider.temperature}, maxTokens ${m.pinned.provider.maxTokens})` : 'none (rules-only)'}</dd>`
    + `<dt>git commit</dt><dd class="mono">${e(m.pinned.gitCommit)}</dd><dt>versions</dt><dd class="mono">${e(Object.entries(m.pinned.registry).map(([k, v]) => `${k} ${v}`).join(' | '))}</dd></dl></div>`;
  h += `<h3>Progress and budgets</h3><p>Jobs: ${e(Object.entries(s.counts).map(([k, n]) => `${k} ${n}`).join(', '))} (total ${s.total}).</p><div class="scroll"><table><thead><tr><th>counter</th><th>used / budget</th><th>share</th></tr></thead><tbody>`
    + meter('wall ms', s.counters.wallMs, s.budgets.maxWallMs, s.usedFraction.wallMs) + meter('requests', s.counters.requests, s.budgets.maxRequests, s.usedFraction.requests)
    + meter('tokens', s.counters.tokens, s.budgets.maxTokens, s.usedFraction.tokens) + meter('spend (micros)', s.counters.spendMicros, s.budgets.maxSpendMicros, s.usedFraction.spendMicros) + `</tbody></table></div>`;
  h += `<h3>Score definition ${e(m.scoreDefinition.version)} (weights)</h3>${table(['term', 'weight', 'definition', 'N/A when'], m.scoreDefinition.weights.map((w) => [`${w.label} (${w.id})`, String(w.weight), w.definition, w.na]))}`
    + `<p class="muted">${e(m.scoreDefinition.renormalization)} ${e(m.scoreDefinition.censoring)}</p>`;
  for (const sp of report.splits) {
    h += `<h2>${e(sp.split === 'dev' ? 'Dev split' : 'Held-out split')} (${sp.seedCount} seeds)</h2>`;
    sp.pairings.forEach((p, i) => { h += pairingHtml(sp.split, p, `bw-${sp.split}-${i}`); });
  }
  h += `<h2>Invalid runs (excluded from ranking)</h2>${report.invalidRuns.length ? table(['split', 'seed', 'arm', 'source', 'reasons'], report.invalidRuns.map((r) => [r.split, String(r.seed), r.arm, r.source === 'mock' ? 'MOCK - not live' : r.source, r.reasons.join('; ')])) : '<p class="muted">None.</p>'}`;
  h += `<h2>Failed jobs</h2>${report.failedJobs.length ? table(['split', 'seed', 'arm', 'attempt', 'error'], report.failedJobs.map((r) => [r.split, String(r.seed), r.arm, String(r.attempt), r.error])) : '<p class="muted">None.</p>'}`;
  const fp = report.failedPredictions;
  h += `<h2>Failed predictions (${fp.total}${fp.total > fp.shown ? `, showing first ${fp.shown}` : ''})</h2>${fp.rows.length ? table(['split', 'seed', 'arm', 'tick', 'action', 'target', 'detail'], fp.rows.map((r) => [r.split, String(r.seed), r.arm, String(r.tick), r.action, r.target, r.detail])) : '<p class="muted">None.</p>'}`;
  h += `<h2>History</h2><p class="muted">${e(report.history.note)}</p>`;
  if (!report.history.splits.length) h += historyChart({ experiments: [], arms: [] }, { id: 'bw-history-none' });
  for (const hs of report.history.splits) {
    h += `<h3>${e(hs.split)} split</h3>` + historyChart({ experiments: hs.experiments, arms: hs.arms.map((a) => ({ arm: a.arm, label: a.arm, points: a.points })) }, { id: `bw-history-${hs.split}`, title: `Score history (${hs.split} split)` });
    h += table(['label', 'experiment', 'name'], hs.experiments.map((x) => [x.label, x.id, x.name]));
  }
  h += `<p class="muted">${e(report.disclaimer)} Offline report: no scripts, no network resources.</p></main></body></html>\n`;
  return h;
}

export const defaultReportDir = (experimentId: string): string => join(resolveReportsDir(), 'generated', experimentId);

export function writeReport(dir: string, report: BenchReport): { dir: string; json: string; csv: string; html: string } {
  mkdirSync(dir, { recursive: true });
  const paths = { dir, json: join(dir, 'report.json'), csv: join(dir, 'results.csv'), html: join(dir, 'summary.html') };
  writeFileSync(paths.json, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(paths.csv, toCsv(report));
  writeFileSync(paths.html, toHtml(report));
  return paths;
}

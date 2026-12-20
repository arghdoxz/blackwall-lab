// Replay verification of stored experiment records: sha256 against the stored hash, then a state-hash replay. No provider is called.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { replayRecord, sha256Hex, type RunRecord } from '@blackwall/core';
import { experimentsDir } from './queue';
import type { BenchStore } from './store';
import type { BenchJobResult, Split } from './types';

export interface VerifyJobResult { split: Split; seed: number; arm: string; ok: boolean; hashOk: boolean; replayOk: boolean; finalOk: boolean; error?: string }
export interface VerifyResult { experimentId: string; total: number; checked: number; ok: number; mismatches: number; results: VerifyJobResult[] }

export async function verifyExperiment(bench: BenchStore, id: string, opts: { sample?: number; dir?: string } = {}): Promise<VerifyResult> {
  bench.require(id);
  const dir = opts.dir ?? experimentsDir();
  let jobs = bench.jobs(id).filter((j) => j.status === 'done' || j.status === 'invalid')
    .sort((a, b) => (a.split < b.split ? -1 : a.split > b.split ? 1 : 0) || a.seed - b.seed || (a.arm < b.arm ? -1 : a.arm > b.arm ? 1 : 0));
  const total = jobs.length;
  if (opts.sample && opts.sample > 0 && opts.sample < total) {
    const k = Math.ceil(total / opts.sample);
    jobs = jobs.filter((_, i) => i % k === 0);
  }
  const results: VerifyJobResult[] = [];
  for (const j of jobs) {
    const base = { split: j.split, seed: j.seed, arm: j.arm };
    const file = j.recordPath ? join(dir, j.recordPath) : '';
    if (!file || !existsSync(file)) { results.push({ ...base, ok: false, hashOk: false, replayOk: false, finalOk: false, error: 'record file missing' }); continue; }
    const text = readFileSync(file, 'utf8');
    const hashOk = sha256Hex(text) === j.recordHash;
    let replayOk = false, finalOk = false, error: string | undefined;
    if (!hashOk) error = 'record hash mismatch (file changed since it was written)';
    try {
      const record = JSON.parse(text) as RunRecord;
      const rep = await replayRecord(record);
      replayOk = rep.match && rep.leftover === 0;
      finalOk = record.finalStateHash === (j.result as BenchJobResult).finalStateHash;
      if (!replayOk && !error) error = `replay mismatch${rep.desync ? `: ${rep.desync}` : ''}`;
      if (!finalOk && !error) error = 'finalStateHash differs from the stored result';
    } catch (err) {
      error ??= `record unreadable: ${(err as Error).message}`;
    }
    results.push({ ...base, ok: hashOk && replayOk && finalOk, hashOk, replayOk, finalOk, ...(error ? { error } : {}) });
  }
  const ok = results.filter((r) => r.ok).length;
  return { experimentId: id, total, checked: results.length, ok, mismatches: results.length - ok, results };
}

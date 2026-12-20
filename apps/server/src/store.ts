import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { LessonSnapshot, LessonValidation, RunRecord } from '@blackwall/core';

/** Versioned migrations; each runs once, in order. Append only - never edit a shipped migration. */
const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `CREATE TABLE saves (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      parent_id TEXT,
      branch_tick INTEGER,
      seed INTEGER NOT NULL,
      org_json TEXT NOT NULL,
      org_hash TEXT NOT NULL,
      defender TEXT NOT NULL,
      source TEXT NOT NULL,
      status TEXT NOT NULL,
      tick INTEGER NOT NULL,
      final_hash TEXT NOT NULL,
      label TEXT,
      created_at TEXT NOT NULL,
      record_json TEXT NOT NULL
    )`,
  },
  // 2: where a save came from. 'imported' saves carry telemetry/source that replay cannot verify.
  { version: 2, sql: `ALTER TABLE saves ADD COLUMN provenance TEXT NOT NULL DEFAULT 'local'` },
  { version: 3, sql: `CREATE TABLE lesson_snapshots (id TEXT PRIMARY KEY, snapshot_json TEXT NOT NULL);
    CREATE TABLE lesson_selection (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), snapshot_id TEXT REFERENCES lesson_snapshots(id));` },
  // 4: research bench (phase 07): experiments and their queued jobs.
  {
    version: 4,
    sql: `CREATE TABLE experiments (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      preset TEXT NOT NULL,
      spec_json TEXT NOT NULL,
      versions_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('created','running','paused','stopped','budget_exhausted','complete','failed')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      wall_ms INTEGER NOT NULL DEFAULT 0,
      requests INTEGER NOT NULL DEFAULT 0,
      tokens INTEGER NOT NULL DEFAULT 0,
      spend_micros INTEGER NOT NULL DEFAULT 0,
      budgets_json TEXT NOT NULL,
      stop_requested INTEGER NOT NULL DEFAULT 0,
      lease_owner TEXT,
      lease_heartbeat TEXT
    );
    CREATE TABLE bench_jobs (
      experiment_id TEXT NOT NULL REFERENCES experiments(id),
      split TEXT NOT NULL CHECK (split IN ('dev','heldout')),
      seed INTEGER NOT NULL,
      arm TEXT NOT NULL,
      ord INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending','running','done','failed','invalid')),
      attempt INTEGER NOT NULL DEFAULT 0,
      lease TEXT,
      lease_heartbeat TEXT,
      result_json TEXT,
      record_path TEXT,
      record_hash TEXT,
      wall_ms INTEGER,
      started_at TEXT,
      finished_at TEXT,
      UNIQUE (experiment_id, split, seed, arm)
    );
    CREATE INDEX bench_jobs_queue ON bench_jobs (experiment_id, status, ord);` },
];

/** Hard cap on stored saves (save and import answer 409 beyond it). */
export const SAVES_QUOTA = 500;
/** The list endpoint returns at most this many (newest first). */
export const SAVES_LIST_LIMIT = 200;
export class QuotaError extends Error {}

export interface SaveMeta {
  label?: string | undefined;
  /** 'rules' | 'live' | 'mock' (how the defender decisions were produced). */
  source: string;
  defender: string;
  /** Run id this save was branched from, when known. */
  parentId?: string | undefined;
  tick: number;
  /** 'local' (recorded by this server) or 'imported' (replay-verified, telemetry unverified). */
  provenance?: 'local' | 'imported';
}
export interface SaveSummary {
  id: string;
  runId: string;
  parentId: string | null;
  branchTick: number | null;
  seed: number;
  org: unknown;
  orgHash: string;
  defender: string;
  source: string;
  status: string;
  tick: number;
  finalHash: string;
  label: string | null;
  createdAt: string;
  provenance: 'local' | 'imported';
}

interface Row {
  id: string; run_id: string; parent_id: string | null; branch_tick: number | null; seed: number; org_json: string; org_hash: string;
  defender: string; source: string; status: string; tick: number; final_hash: string; label: string | null; created_at: string; provenance: string;
}
const LIST_COLS = 'id, run_id, parent_id, branch_tick, seed, org_json, org_hash, defender, source, status, tick, final_hash, label, created_at, provenance';

export class Store {
  private db: DatabaseSync;
  readonly file: string;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, 'blackwall.sqlite');
    this.db = new DatabaseSync(this.file);
    // The CLI and the server may both open this file (research bench): WAL plus a busy timeout lets them share it.
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const done = new Set((this.db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) => r.version));
    const mark = this.db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)');
    for (const m of MIGRATIONS) {
      if (done.has(m.version)) continue;
      this.db.exec('BEGIN');
      try {
        this.db.exec(m.sql);
        mark.run(m.version, new Date().toISOString());
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
    }
  }

  /** The shared connection (bench store). Not part of the saves API. */
  rawDb(): DatabaseSync {
    return this.db;
  }

  schemaVersion(): number {
    return (this.db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null }).v ?? 0;
  }

  saveLesson(validation: LessonValidation): LessonSnapshot {
    const snapshot = { ...validation, id: randomBytes(12).toString('hex'), createdAt: new Date().toISOString() };
    this.db.prepare('INSERT INTO lesson_snapshots (id, snapshot_json) VALUES (?, ?)').run(snapshot.id, JSON.stringify(snapshot));
    return snapshot;
  }

  getLesson(id: string): LessonSnapshot | undefined {
    const row = this.db.prepare('SELECT snapshot_json FROM lesson_snapshots WHERE id = ?').get(id) as { snapshot_json: string } | undefined;
    return row ? JSON.parse(row.snapshot_json) as LessonSnapshot : undefined;
  }

  listLessons(): { active: string | null; snapshots: LessonSnapshot[] } {
    const row = this.db.prepare('SELECT snapshot_id FROM lesson_selection WHERE singleton = 1').get() as { snapshot_id: string } | undefined;
    const rows = this.db.prepare('SELECT snapshot_json FROM lesson_snapshots ORDER BY rowid DESC LIMIT 100').all() as { snapshot_json: string }[];
    return { active: row?.snapshot_id ?? null, snapshots: rows.map((entry) => JSON.parse(entry.snapshot_json) as LessonSnapshot) };
  }

  promoteLesson(id: string): boolean {
    if (!this.getLesson(id)?.passed) return false;
    this.db.prepare('INSERT INTO lesson_selection (singleton, snapshot_id) VALUES (1, ?) ON CONFLICT(singleton) DO UPDATE SET snapshot_id = excluded.snapshot_id').run(id);
    return true;
  }

  save(record: RunRecord, meta: SaveMeta): string {
    if (this.count() >= SAVES_QUOTA) throw new QuotaError(`save quota reached (${SAVES_QUOTA} saves); export what you need and clear old saves from the data folder`);
    const id = randomBytes(8).toString('hex');
    this.db
      .prepare(`INSERT INTO saves (${LIST_COLS}, record_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        id, record.runId, meta.parentId ?? record.lineage?.parentRunId ?? null, record.lineage?.branchTick ?? null, record.seed,
        JSON.stringify(record.config.org), record.orgHash, meta.defender, meta.source, record.status, meta.tick, record.finalStateHash,
        meta.label?.slice(0, 80) ?? null, new Date().toISOString(), meta.provenance ?? 'local', JSON.stringify(record),
      );
    return id;
  }

  list(limit = SAVES_LIST_LIMIT): SaveSummary[] {
    const rows = this.db.prepare(`SELECT ${LIST_COLS} FROM saves ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(limit) as unknown as Row[];
    return rows.map(toSummary);
  }

  get(id: string): { summary: SaveSummary; record: RunRecord } | null {
    const row = this.db.prepare(`SELECT ${LIST_COLS}, record_json FROM saves WHERE id = ?`).get(id) as unknown as (Row & { record_json: string }) | undefined;
    if (!row) return null;
    return { summary: toSummary(row), record: JSON.parse(row.record_json) as RunRecord };
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM saves').get() as { n: number }).n;
  }

  close(): void {
    try {
      try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* best effort */ }
      this.db.close();
    } catch {
      /* already closed */
    }
  }
}

function toSummary(r: Row): SaveSummary {
  return {
    id: r.id, runId: r.run_id, parentId: r.parent_id, branchTick: r.branch_tick, seed: r.seed, org: JSON.parse(r.org_json) as unknown, orgHash: r.org_hash,
    defender: r.defender, source: r.source, status: r.status, tick: r.tick, finalHash: r.final_hash, label: r.label, createdAt: r.created_at,
    provenance: r.provenance === 'imported' ? 'imported' : 'local',
  };
}

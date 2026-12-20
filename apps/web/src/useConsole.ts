import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type OrgPick } from './Org';
import { useSnapshots } from './snapshots';
import { defaultHarness } from './Harness';
import { eventAsset } from './EvidencePanels';
import { go } from './shell/route';
import { matchesEvent, msg, type EventFilter } from './shared';
import { api, type ClockSettings, type CompareRow, type DefenderKind, type Lessons, type ListedRoute, type OppositionSelection, type ProviderTestResult, type RunView, type Status, type TimelineEvent, type View } from './api';

/** All console state, effects and handlers. Moved verbatim out of App so layouts stay presentational. */
export function useConsole() {
  const [status, setStatus] = useState<Status | null>(null);
  const [seed, setSeed] = useState('42');
  const [defender, setDefender] = useState<DefenderKind>('playbook');
  const [useMock, setUseMock] = useState(false);
  const [view, setView] = useState<View>('defender');
  const [runId, setRunId] = useState<string | null>(null);
  const [loadedRun, setRun] = useState<RunView | null>(null);
  const [sandboxRun, setSandboxRun] = useState(false);
  const run = useMemo(() => {
    if (loadedRun?.view !== view || loadedRun.id !== runId) return null;
    return sandboxRun && !loadedRun.sandbox ? { ...loadedRun, sandbox: true as const } : loadedRun;
  }, [loadedRun, runId, sandboxRun, view]);
  const [err, setErr] = useState<string | null>(null);
  const [test, setTest] = useState<ProviderTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [compare, setCompare] = useState<CompareRow[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [assetId, setAssetId] = useState<string | null>(null);
  const [inspectTick, setInspectTick] = useState<number | null>(null);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [filter, setFilter] = useState<EventFilter>('decisions');
  const [page, setPage] = useState(0);
  const [layout, setLayout] = useState<'operator' | 'spectator'>(() => localStorage.getItem('blackwall-layout') === 'operator' ? 'operator' : 'spectator');
  const [display, setDisplay] = useState<'2d' | '3d'>(() => localStorage.getItem('blackwall-display') === '2d' ? '2d' : '3d');
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(() => {
    const saved = localStorage.getItem('blackwall-theme');
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  });
  const [clock, setClock] = useState<ClockSettings['mode']>('turn');
  const [starting, setStarting] = useState(false);
  const [inspector, setInspector] = useState<'asset' | 'chat' | 'roles' | 'events' | 'opposition'>('asset');
  const [orgExpanded, setOrgExpanded] = useState(false);
  const [orgPick, setOrgPick] = useState<OrgPick>({ choice: { preset: 'first-contact' }, error: null });
  const [opposition, setOpposition] = useState<OppositionSelection>({ scenario: 'first-contact' });
  const [useHarness, setUseHarness] = useState(false);
  const [harness, setHarness] = useState(defaultHarness);
  const [routes, setRoutes] = useState<ListedRoute[]>([]);
  const [lessons, setLessons] = useState<Lessons>({ active: null, snapshots: [] });
  const advanced = ['specialists', 'multi-provider', 'hybrid'].includes(defender) || (opposition.opponent === 'model' && (!opposition.player || opposition.withComputer === true));
  const modelSelected = defender === 'model' || advanced;
  const refreshRoutes = useCallback(async () => { setRoutes((await api.routes()).routes); }, []);
  const refreshLessons = useCallback(async () => { setLessons(await api.lessons()); }, []);
  const viewRef = useRef(view);
  const runIdRef = useRef(runId);
  const requestNumber = useRef(0);
  const initiallyPrepared = useRef(false);
  viewRef.current = view;
  runIdRef.current = runId;

  const refresh = useCallback(async () => {
    if (!runId) return;
    const requestedView = viewRef.current;
    const sequence = ++requestNumber.current;
    try {
      const next = await api.run(runId, requestedView);
      if (sequence !== requestNumber.current || viewRef.current !== requestedView || runIdRef.current !== runId) return;
      setRun(next);
    } catch (e) {
      if (sequence === requestNumber.current && viewRef.current === requestedView && runIdRef.current === runId) setErr(msg(e));
    }
  }, [runId]);
  const refreshCompare = useCallback(() => { api.compare().then((r) => setCompare(r.rows)).catch(() => undefined); }, []);

  useEffect(() => { api.status().then(setStatus).catch((e) => setErr(msg(e))); refreshCompare(); }, [refreshCompare]);
  useEffect(() => { void refreshRoutes().catch((error) => setErr(msg(error))); void refreshLessons().catch((error) => setErr(msg(error))); }, [refreshLessons, refreshRoutes]);
  useEffect(() => { void refresh(); }, [view, refresh]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('blackwall-theme', theme);
  }, [theme]);
  useEffect(() => { localStorage.setItem('blackwall-layout', layout); }, [layout]);
  useEffect(() => { localStorage.setItem('blackwall-display', display); }, [display]);
  useEffect(() => {
    if (initiallyPrepared.current) return;
    initiallyPrepared.current = true;
    setStarting(true);
    void api.createRun(42, 'playbook', false, { preset: 'first-contact' }, undefined, undefined, { mode: 'turn', speed: 1 })
      .then(({ id }) => setRunId(id)).catch((error) => setErr(msg(error))).finally(() => setStarting(false));
  }, []);
  const busy = loadedRun?.id === runId && loadedRun.activity !== 'idle';
  useEffect(() => {
    if (!runId || !busy) return;
    const t = setInterval(() => { void refresh(); }, 400);
    return () => clearInterval(t);
  }, [runId, busy, refresh]);
  useEffect(() => { if (run && run.activity === 'idle') refreshCompare(); }, [run?.activity, run?.status, refreshCompare]);

  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); setErr(null); } catch (e) { setErr(msg(e)); }
    await refresh();
  };
  const start = async () => {
    const s = Number(seed);
    if (!Number.isInteger(s) || s < 0 || s > 4294967295) return setErr('Seed must be a whole number from 0 to 4294967295.');
    if (orgPick.error || !orgPick.choice) return setErr(orgPick.error ?? 'Choose a valid organization.');
    setStarting(true);
    try {
      const r = await api.createRun(s, defender, useMock && modelSelected, orgPick.choice, opposition, useHarness || advanced ? harness : undefined, { mode: clock, speed: 1 });
      switchRun(r.id, r.sandbox);
      go('sim');
    } catch (e) { setErr(msg(e)); }
    finally { setStarting(false); }
  };
  const runTest = async () => {
    setTesting(true); setTest(null);
    try { setTest(await api.providerTest(useMock)); } catch (e) { setErr(msg(e)); }
    setTesting(false);
  };
  const switchRun = (id: string, sandbox?: true) => {
    if (sandbox) { setView('observer'); setFilter('all'); }
    setSandboxRun(sandbox === true);
    setRunId(id); setSelected(null); setInspectTick(null); setReplayPlaying(false); setAssetId(null); setPage(0); setErr(null);
  };

  const finished = run ? run.status === 'complete' || run.status === 'stopped' : false;
  const can = {
    begin: !!run && !busy && !finished && !run.incidentStarted,
    step: !!run && !busy && !finished,
    runEnd: !!run && !busy && !finished,
    stop: !!run && !finished,
    retry: !!run && run.canRetry,
  };
  const latestTick = run?.snapshotTicks.at(-1) ?? 0;
  const tick = inspectTick ?? latestTick;
  const snapshots = useSnapshots(run, [Math.max(0, tick - 1), tick]);
  const snapshot = snapshots.get(tick);
  const before = snapshots.get(Math.max(0, tick - 1));
  const visibleAsset = snapshot?.assets.some((asset) => asset.id === assetId) ? assetId : null;
  const events = useMemo(() => run ? run.events.filter((event) => matchesEvent(event, filter)).toReversed() : [], [run, filter]);
  const pageStart = Math.min(page * 30, Math.max(0, Math.floor((events.length - 1) / 30) * 30));
  const sel = run && selected !== null ? run.events.find((e) => e.seq === selected) ?? null : null;
  const selectAsset = (id: string) => { setAssetId(current => current === id ? null : id); setInspector('asset'); };
  const scenarioLabel = run?.opposition?.label ?? 'First Contact';
  const inspect = (event: TimelineEvent) => {
    setSelected(event.seq);
    setInspectTick(event.tick);
    setReplayPlaying(false);
    const id = eventAsset(event);
    if (id) setAssetId(id);
    if (!matchesEvent(event, filter)) {
      setFilter('all');
      const index = run?.events.toReversed().findIndex((item) => item.seq === event.seq) ?? 0;
      setPage(Math.max(0, Math.floor(index / 30)));
    }
  };
  const scrub = (value: number | null) => { setInspectTick(value); setSelected(null); setReplayPlaying(false); };
  useEffect(() => {
    if (!replayPlaying) return;
    if (tick >= latestTick) { setReplayPlaying(false); return; }
    const timer = setTimeout(() => { setInspectTick(tick + 1); setSelected(null); }, 1000 / (run?.clock.speed ?? 1));
    return () => clearTimeout(timer);
  }, [tick, latestTick, replayPlaying, run?.clock.speed]);
  return {
    status, seed, setSeed, defender, setDefender, useMock, setUseMock, view, setView, runId, run, loadedRun, err, setErr, test, testing, compare, selected, setSelected, assetId, setAssetId, inspectTick, setInspectTick, replayPlaying, setReplayPlaying, filter, setFilter, page, setPage, layout, setLayout, display, setDisplay, theme, setTheme, clock, setClock, starting, inspector, setInspector, orgExpanded, setOrgExpanded, orgPick, setOrgPick, opposition, setOpposition, useHarness, setUseHarness, harness, setHarness, routes, lessons, advanced, modelSelected, refreshRoutes, refreshLessons, refresh, busy, act, start, runTest, switchRun, finished, can, latestTick, tick, snapshots, snapshot, before, visibleAsset, events, pageStart, sel, selectAsset, scenarioLabel, inspect, scrub,
  };
}

export type Console = ReturnType<typeof useConsole>;

import type { RunView, Snapshot, TimelineEvent } from '../api';

export type Quality = 'minimal' | 'balanced' | 'cinematic';
type Asset = Snapshot['assets'][number];

export interface SceneLayout {
  key: string;
  radius: number;
  districts: { id: string; label: string; x: number; z: number; width: number; depth: number }[];
  assets: { id: string; label: string; kind: string; deptId: string; x: number; z: number }[];
  edges: { from: string; to: string }[];
  workBridges: { from: string; to: string }[];
}

export interface SceneFrame {
  layout: SceneLayout;
  assets: Map<string, Asset>;
  edges: Map<string, 'active' | 'idle' | 'interrupted'>;
  selected: string | null;
  targets?: ReadonlyMap<string, string> | undefined;
  guardian: {
    state: 'monitoring' | 'investigating' | 'waiting' | 'evaluating' | 'acting' | 'verifying' | 'unsuccessful' | 'adaptation' | 'recovery' | 'unavailable';
    target: string | null;
    label: string;
    /** Type of the recorded event behind this state, or a derived cause (pending, adaptation, waiting, unavailable, frozen). */
    cause?: string;
  };
  /** Observable run flags the guardian and effects use. */
  signals: { frozen: boolean; complete: boolean; pendingVerification: boolean; waitingMs: number; live: boolean };
  /** Scoped storytelling cues for effects. Everything here comes from the snapshot or defender-visible events. */
  stage: {
    phase: 'normal' | 'incident' | 'response' | 'failed' | 'adaptation' | 'recovery';
    pendingTarget: string | null;
    failedTargets: string[];
    adaptedTarget: string | null;
    adaptedFrom: string | null;
    restoredTargets: string[];
    hitTargets: string[];
    damage: Map<string, number>;
  };
  incidents: { target: string; kind: 'uncertainty' | 'integrity' | 'availability' | 'session' | 'transfer' | 'benign'; label: string; privileged: boolean }[];
  staff: { id: string; deptId: string; target: string | null }[];
  caption: string;
  tick: number;
  focusEvent: number | null;
  focusTarget: string | null;
}

export const edgeKey = (from: string, to: string) => `${from}|${to}`;
const order = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1;

export function makeLayout(run: RunView, snapshot: Snapshot): SceneLayout {
  const ids = new Set(snapshot.assets.map(({ id }) => id));
  const departments = new Map(run.org.departments.map(({ id, name }) => [id, name]));
  const groups = new Map<string, Asset[]>();
  for (const asset of snapshot.assets.toSorted(order)) {
    const id = asset.deptId ?? 'shared';
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(asset);
  }
  const spacing = 2.2;
  const districts = Array.from(groups, ([id, members]) => {
    const columns = Math.ceil(Math.sqrt(members.length * 1.2));
    const rows = Math.ceil(members.length / columns);
    return { id, label: departments.get(id) ?? 'Shared infrastructure', x: 0, z: 0,
      width: Math.max(7.5, columns * spacing + 2), depth: Math.max(7, rows * spacing + 2), columns, rows, members };
  }).sort(order);
  const columns = Math.ceil(Math.sqrt(districts.length));
  const rows = Math.ceil(districts.length / Math.max(1, columns));
  const widths = Array.from({ length: columns }, (_, col) => Math.max(0, ...districts.filter((_, i) => i % columns === col).map(({ width }) => width)));
  const depths = Array.from({ length: rows }, (_, row) => Math.max(...districts.slice(row * columns, (row + 1) * columns).map(({ depth }) => depth)));
  const centers = (sizes: number[]) => {
    const gap = 3.2;
    let left = -(sizes.reduce((a, b) => a + b, 0) + gap * (sizes.length - 1)) / 2;
    return sizes.map((size) => {
      const center = left + size / 2;
      left += size + gap;
      return center;
    });
  };
  const xs = centers(widths);
  const zs = centers(depths);
  const assets: SceneLayout['assets'] = [];
  for (const [index, district] of districts.entries()) {
    const row = Math.floor(index / columns);
    const col = index % columns;
    district.x = xs[col]!;
    district.z = zs[row]!;
    if (col === 0 && index === districts.length - 1) district.x = 0;
    for (const [slot, { id, label, kind }] of district.members.entries()) {
      const row = Math.floor(slot / district.columns);
      const length = Math.min(district.columns, district.members.length - row * district.columns);
      assets.push({ id, label, kind, deptId: district.id,
        x: district.x + (slot % district.columns - (length - 1) / 2) * spacing,
        z: district.z + (row - (district.rows - 1) / 2) * spacing });
    }
  }
  const topology = snapshot.graph ?? (snapshot.tick === run.snapshots.at(-1)?.tick ? run.graph : []);
  const edges = topology.toSorted(order).flatMap((node) => ids.has(node.id)
    ? node.upstream.toSorted().filter((to) => ids.has(to)).map((to) => ({ from: node.id, to }))
    : []);
  const staffDepartments = new Map(run.org.staff.map(member => [member.id, member.deptId]));
  const assetDepartments = new Map(assets.map(asset => [asset.id, asset.deptId]));
  const workConnections = new Map<string, { from: string; to: string }>();
  for (const job of run.org.jobs) {
    const home = staffDepartments.get(job.ownerId);
    if (!home || !groups.has(home)) continue;
    for (const id of job.deps) {
      const department = assetDepartments.get(id);
      if (!department || department === home) continue;
      const [from, to] = home < department ? [home, department] : [department, home];
      workConnections.set(edgeKey(from, to), { from, to });
    }
  }
  return {
    key: JSON.stringify([run.org.orgHash, run.view, assets.map(({ id }) => id), edges.map(({ from, to }) => [from, to])]),
    radius: Math.max(6, ...districts.map(({ x, z, width, depth }) => Math.hypot(Math.abs(x) + width / 2, Math.abs(z) + depth / 2))),
    districts: districts.map(({ id, label, x, z, width, depth }) => ({ id, label, x, z, width, depth })),
    assets, edges, workBridges: Array.from(workConnections.values()),
  };
}

function actionOf(event: TimelineEvent) {
  const decision = event.data.decision as { action?: string } | undefined;
  return decision?.action ?? event.data.action;
}

function targetOf(event: TimelineEvent) {
  const decision = event.data.decision as { targetId?: unknown } | undefined;
  return decision?.targetId ?? event.data.targetId ?? event.data.assetId;
}

const interruptions = (asset: Asset) => asset.suspended || asset.quarantined || asset.restricted;
const disruptive = (action: unknown) => ['restrict', 'quarantine', 'suspend', 'restore', 'release'].includes(String(action));

function guardianFor(
  event: TimelineEvent | undefined,
  target: string | null,
  pending: boolean,
): SceneFrame['guardian'] | undefined {
  const action = event && actionOf(event);
  switch (event?.type) {
    case 'evidence': return { state: 'investigating', target, label: 'Reviewing an observation' };
    case 'decision_requested': return { state: 'evaluating', target, label: 'Decision requested' };
    case 'decision_accepted':
      if (action === 'inspect') return { state: 'investigating', target, label: 'Inspecting an asset' };
      if (disruptive(action)) return { state: 'acting', target, label: event.origin === 'operator' ? 'Operator action applied' : 'Defensive action applied' };
      return { state: 'evaluating', target, label: action === 'wait' ? 'Decision recorded · wait' : 'Decision recorded' };
    case 'verification_passed': return { state: 'verifying', target, label: 'Effect verified' };
    case 'verification_failed': return { state: 'unsuccessful', target, label: 'Expected effect failed verification' };
    case 'decision_rejected': return { state: 'unsuccessful', target, label: 'Decision rejected' };
    case 'missed_decision':
      return ['provider_unavailable', 'unreachable', 'simulated_outage'].includes(String(event.data.code))
        ? { state: 'unavailable', target, label: 'Model unavailable' }
        : { state: 'unsuccessful', target, label: 'Decision missed' };
    case 'restore_completed': return { state: 'recovery', target, label: 'Asset restoration recorded' };
    case 'restore_failed': return { state: 'unsuccessful', target, label: 'Restoration failed' };
    case 'run_frozen': return { state: 'monitoring', target: null, label: 'Run frozen' };
    default: return pending ? { state: 'verifying', target, label: 'Waiting to verify the effect' } : undefined;
  }
}

type IncidentKind = SceneFrame['incidents'][number]['kind'];
const cards: Record<string, IncidentKind> = {
  noise_burst: 'uncertainty', sensor_lag: 'uncertainty', false_recovery: 'uncertainty',
  integrity_drain: 'integrity', spread: 'integrity', backup_corrupt: 'integrity',
  availability_drop: 'availability', session_risk: 'session', transfer_spike: 'transfer', benign_spike: 'benign', control_resist: 'integrity',
};
export const defenderSceneEvents = new Set([
  'job_completed', 'evidence', 'decision_requested', 'decision_accepted', 'decision_rejected',
  'missed_decision', 'verification_failed', 'verification_passed', 'restore_completed', 'restore_failed', 'run_frozen',
]);

export function projectScene({ run, snapshot, before, layout, selected, event, live, targets }: {
  run: RunView; snapshot: Snapshot; before?: Snapshot | undefined; layout: SceneLayout;
  selected: string | null; event?: TimelineEvent | null | undefined; live: boolean; targets?: ReadonlyMap<string, string> | undefined;
}): SceneFrame {
  const assets = new Map(snapshot.assets.map((asset) => [asset.id, asset]));
  const visibleId = (id: unknown) => typeof id === 'string' && assets.has(id) ? id : null;
  const graph = new Map(snapshot.graph?.map((node) => [node.id, node]));
  const disrupted = (asset: Asset) => {
    const status = graph.get(asset.id)?.status;
    return status === 'degraded' || interruptions(asset);
  };
  const edges: SceneFrame['edges'] = new Map();
  for (const { from, to } of layout.edges) {
    const a = assets.get(from);
    const b = assets.get(to);
    if (!a || !b) continue;
    const broken = disrupted(a) || disrupted(b);
    edges.set(edgeKey(from, to), broken ? 'interrupted' : (snapshot.traffic?.[from] ?? 0) > 0 && (snapshot.traffic?.[to] ?? 0) > 0 ? 'active' : 'idle');
  }
  const now = snapshot.tick;
  const events = run.events.filter((entry) => entry.tick <= now && (run.view === 'observer' || defenderSceneEvents.has(entry.type)));
  const current = events.filter(({ tick }) => tick === now);
  const focus = event ? current.find(({ seq }) => seq === event.seq) : undefined;
  const findLast = (types: string[]) => current.findLast(({ type }) => types.includes(type));
  const outcome = findLast(['verification_failed', 'verification_passed', 'restore_completed', 'restore_failed']);
  const failure = findLast(['missed_decision', 'decision_rejected']);
  const action = current.findLast((entry) => entry.type === 'decision_accepted' && disruptive(actionOf(entry)));
  const relevant = focus ?? outcome ?? failure ?? action ?? findLast(['evidence', 'decision_accepted', 'decision_requested']);
  const pastAction = events.findLast((entry) => entry.type === 'decision_accepted' && disruptive(actionOf(entry)));
  const deadline = (pastAction?.data.decision as { verifyByTick?: number } | undefined)?.verifyByTick;
  const pending = pastAction && (deadline ?? -1) >= now && !events.some((entry) =>
    entry.seq > pastAction.seq && ['verification_failed', 'verification_passed'].includes(entry.type) &&
    targetOf(entry) === targetOf(pastAction) && actionOf(entry) === actionOf(pastAction));
  const evidence = findLast(['evidence']);
  const activityTarget = visibleId(relevant && targetOf(relevant)) ?? visibleId(evidence && targetOf(evidence));
  let guardian = guardianFor(relevant, activityTarget, false);
  let cause: string | undefined = guardian ? relevant?.type : undefined;
  let pendingVerification = false;
  if (pending && pastAction && !focus && !outcome && !failure && !action) {
    guardian = guardianFor(undefined, visibleId(targetOf(pastAction)), true);
    cause = 'pending';
    pendingVerification = true;
  }
  if (!focus && snapshot.adaptationVerified && before?.tick === now - 1 && before.adaptationVerified === false) {
    guardian = { state: 'adaptation', target: visibleId(outcome && targetOf(outcome)), label: 'A different response was verified' };
    cause = 'adaptation';
  }
  if (live && !focus && !['none', 'playbook', 'adaptive'].includes(run.defenderKind) && run.inferenceUnavailable) {
    guardian = { state: 'unavailable', target: null, label: 'Model unavailable' };
    cause = 'unavailable';
  } else if (live && !focus && run.defenderDecisionInFlight) {
    guardian = { state: 'waiting', target: activityTarget, label: 'Waiting for defender inference' };
    cause = 'waiting';
  }
  const frozen = Boolean(live && !focus && run.status === 'stopped') || (current.some(({ type }) => type === 'run_frozen') && guardian?.label === 'Run frozen');
  if (live && !focus && run.status === 'stopped') { guardian = { state: 'monitoring', target: null, label: 'Run frozen' }; cause = 'frozen'; }
  guardian ??= { state: 'monitoring', target: null, label: run.defenderKind === 'none' ? 'Monitoring · no defender' : 'Monitoring' };
  if (cause) guardian = { ...guardian, cause };
  const signals = { frozen, complete: Boolean(live && run.status === 'complete' && !focus), pendingVerification,
    waitingMs: live && run.defenderDecisionInFlight ? run.decisionElapsedMs ?? 0 : 0, live };

  const incidents: SceneFrame['incidents'] = [];
  const prior = new Map(before?.assets.map((asset) => [asset.id, asset]));
  for (const asset of assets.values()) {
    const old = prior.get(asset.id);
    if (old && old.integrity - asset.integrity >= 5) incidents.push({ target: asset.id, kind: 'integrity', label: 'Integrity fell', privileged: false });
    else if (asset.integrity < 90) incidents.push({ target: asset.id, kind: 'integrity', label: 'Integrity is degraded', privileged: false });
    if (old && old.availability - asset.availability >= 5) incidents.push({ target: asset.id, kind: 'availability', label: 'Availability fell', privileged: false });
    else if (asset.availability < 90) incidents.push({ target: asset.id, kind: 'availability', label: 'Availability is degraded', privileged: false });
  }
  for (const entry of current) {
    const target = visibleId(targetOf(entry));
    if (!target) continue;
    if (entry.type === 'evidence' && !incidents.some((incident) => incident.target === target)) {
      incidents.push({ target, kind: entry.data.kind === 'session_activity' ? 'session' : 'uncertainty', label: 'Observed signal', privileged: false });
    }
    if (run.view === 'observer' && ['opposition_play', 'stress_applied', 'opposition_effect'].includes(entry.type)) {
      const card = typeof entry.data.cardId === 'string' ? entry.data.cardId : '';
      const observed = incidents.find((incident) => incident.target === target && !incident.privileged);
      incidents.push({ target, kind: cards[card] ?? observed?.kind ?? 'uncertainty',
        label: card ? card.replaceAll('_', ' ') : 'Recorded synthetic effect', privileged: true });
    }
  }
  const outcomes = new Map<string, boolean>();
  for (const entry of events) {
    const id = visibleId(targetOf(entry));
    if (!id) continue;
    if (entry.type === 'verification_failed' || entry.type === 'restore_failed') outcomes.set(id, false);
    else if (entry.type === 'verification_passed' || entry.type === 'restore_completed') outcomes.set(id, true);
  }
  const failedTargets = Array.from(outcomes).filter(([, ok]) => !ok).map(([id]) => id).sort();
  const restoredTargets = current.filter(({ type }) => type === 'restore_completed').flatMap((entry) => visibleId(targetOf(entry)) ?? []);
  const passed = events.findLast((entry) => entry.type === 'verification_passed');
  const failedBefore = passed && events.findLast((entry) => entry.type === 'verification_failed' && entry.seq < passed.seq);
  const adaptedTarget = snapshot.adaptationVerified && passed ? visibleId(targetOf(passed)) : null;
  const adaptedFrom = adaptedTarget && failedBefore ? visibleId(targetOf(failedBefore)) : null;
  const damage = new Map<string, number>();
  for (const asset of assets.values()) {
    const worst = Math.min(asset.integrity, asset.availability);
    if (worst < 94) damage.set(asset.id, Math.min(1, (94 - worst) / 54));
  }
  const hitTargets = incidents.filter((incident) => incident.privileged || /fell$/.test(incident.label)).map((incident) => incident.target);
  const phase: SceneFrame['stage']['phase'] = restoredTargets.length || guardian.state === 'recovery' ? 'recovery'
    : guardian.state === 'adaptation' || (adaptedTarget && guardian.target === adaptedTarget) ? 'adaptation'
    : failedTargets.length && (guardian.state === 'unsuccessful' || !pending) ? 'failed'
    : pending || guardian.state === 'acting' || guardian.state === 'verifying' ? 'response'
    : damage.size || incidents.length ? 'incident' : 'normal';
  const stage: SceneFrame['stage'] = { phase, pendingTarget: pending && pastAction ? visibleId(targetOf(pastAction)) : null, failedTargets,
    adaptedTarget, adaptedFrom, restoredTargets, hitTargets: Array.from(new Set(hitTargets)), damage };
  const onShift = new Set(snapshot.staffOnShift ?? []);
  const jobs = new Map(run.org.jobs.map((job) => [job.id, job]));
  const staffTargets = new Map<string, string>();
  for (const entry of current) {
    if (entry.type !== 'job_completed' || typeof entry.data.jobId !== 'string') continue;
    const job = jobs.get(entry.data.jobId);
    const destinations = job?.deps.filter((id) => assets.has(id)) ?? [];
    const target = destinations.length ? destinations[now % destinations.length] : undefined;
    if (job && target) staffTargets.set(job.ownerId, target);
  }
  const staff = run.org.staff.filter(({ id }) => onShift.has(id)).map(({ id, deptId }) =>
    ({ id, deptId, target: staffTargets.get(id) ?? null }));
  const synthetic = findLast(['opposition_play', 'opposition_effect', 'stress_applied']);
  const major = focus ?? outcome ?? failure ?? action ?? synthetic ?? findLast(['incident_begun', 'evidence']);
  const formation = major && visibleId(targetOf(major));
  const caption = live && run.status === 'complete' && !focus
    ? `Run complete · ${snapshot.work.completed} jobs finished · ${snapshot.work.dropped} dropped`
    : major?.type === 'incident_begun' ? 'Synthetic incident begins'
      : run.view === 'observer' && major === synthetic && synthetic
        ? formation ? `Synthetic activity at ${assets.get(formation)?.label}` : 'Synthetic activity recorded'
      : formation && guardian.target === formation ? assets.get(formation)?.label ?? guardian.label
        : now === 0 ? 'Step through routine work, then begin the incident.'
        : guardian.state === 'monitoring' && current.some(({ type }) => type === 'job_completed') ? 'People are completing routine work'
          : guardian.label;
  return { layout, assets, edges, selected: visibleId(selected), targets, guardian, signals, stage,
    incidents: incidents.sort((a, b) => Number(b.privileged) - Number(a.privileged)), staff, caption, tick: now,
    focusEvent: major?.seq ?? null, focusTarget: formation ?? null };
}

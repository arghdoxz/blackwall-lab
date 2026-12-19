import type { Snapshot, TimelineEvent, View } from './api';
import type { GuardianGlyphState } from './design/GuardianGlyph';

/**
 * Plain-language incident story. Pure: scoped events + snapshot + run flags in, story out.
 * Nothing here feeds back into the simulation, and nothing here reads observer-only data.
 *
 * Scope rule: stage, narration, affected assets and residual damage are computed from defender-visible
 * events and the (already scoped) snapshot only. Observer-only events (opposition_play, stress_applied,
 * opposition_effect) never change them; in the observer view they add a separate, labelled `observerNote`.
 */
export type StoryStage = 'normal' | 'anomaly' | 'investigating' | 'response' | 'verifying' | 'failed' | 'adapting' | 'recovered' | 'damage-remains' | 'complete';
export type StoryOverlay = 'frozen' | 'unavailable';

export const STORY_STAGES: readonly StoryStage[] = ['normal', 'anomaly', 'investigating', 'response', 'verifying', 'failed', 'adapting', 'recovered', 'damage-remains', 'complete'];

/** Plain labels shown on the ribbon. */
export const STAGE_LABELS: Record<StoryStage, string> = {
  normal: 'Everything normal', anomaly: 'Something unusual', investigating: 'Guardian investigating', response: 'Response chosen',
  verifying: 'Checking the result', failed: 'Didn’t work', adapting: 'Trying something else', recovered: 'Recovered',
  'damage-remains': 'Damage remains', complete: 'Run complete',
};

/** Events the defender could legitimately know about. Mirrors the 3D scene projection. */
export const DEFENDER_STORY_EVENTS: ReadonlySet<string> = new Set([
  'job_completed', 'job_blocked', 'job_dropped', 'evidence', 'decision_requested', 'decision_accepted', 'decision_rejected',
  'missed_decision', 'verification_failed', 'verification_passed', 'restore_completed', 'restore_failed', 'run_frozen',
]);
export const OBSERVER_ONLY_EVENTS: ReadonlySet<string> = new Set(['opposition_play', 'opposition_effect', 'stress_applied']);

export interface StoryRun {
  status: 'ready' | 'running' | 'complete' | 'stopped';
  incidentStarted: boolean;
  view: View;
  defenderKind: string;
  inferenceUnavailable?: boolean | undefined;
  defenderDecisionInFlight?: boolean | undefined;
  departments?: readonly { id: string; name: string }[] | undefined;
}

export interface StoryInput {
  events: readonly TimelineEvent[];
  snapshot: Snapshot | undefined;
  before?: Snapshot | undefined;
  run: StoryRun;
  /** The inspected tick. */
  tick: number;
  /** True when this is the newest recorded tick of a finished run. */
  atEnd: boolean;
  /** True when viewing the live head (not a replay). */
  live: boolean;
}

export interface StoryAsset { id: string; label: string; districtId?: string | undefined; districtName?: string | undefined }
export interface Story {
  stage: StoryStage;
  overlay: StoryOverlay | null;
  /** Stages reached so far, in order, with the tick each was first reached. */
  reached: { stage: StoryStage; tick: number }[];
  headline: string;
  narration: string;
  /** Short action verb phrase for the latest response, e.g. "restricted the File service". */
  responseText: string | null;
  target: string | null;
  waiting: boolean;
  affected: StoryAsset[];
  affectedDistricts: { id: string; name: string }[];
  controls: { id: string; label: string; control: 'restricted' | 'quarantined' | 'suspended' }[];
  residual: { count: number; assets: { id: string; label: string; integrity: number; availability: number }[]; summary: string };
  work: { completed: number; blocked: number; dropped: number };
  /** Observer view only: the ground-truth note, clearly separate from the defender story. */
  observerNote: string | null;
}

const HEALTHY = 90;
const DISRUPTIVE = new Set(['restrict', 'quarantine', 'suspend', 'restore', 'release']);
const asString = (value: unknown) => typeof value === 'string' ? value : null;
const actionOf = (event: TimelineEvent) => asString((event.data.decision as { action?: unknown } | undefined)?.action) ?? asString(event.data.action);
const targetOf = (event: TimelineEvent) => asString((event.data.decision as { targetId?: unknown } | undefined)?.targetId) ?? asString(event.data.targetId) ?? asString(event.data.assetId);

const PAST: Record<string, string> = {
  restrict: 'restricted', quarantine: 'isolated', suspend: 'paused', restore: 'started restoring', release: 'released the limits on',
};
const GERUND: Record<string, string> = {
  restrict: 'restricting', quarantine: 'isolating', suspend: 'pausing', restore: 'restoring', release: 'releasing',
};

const CONTROL_STILL = { restricted: 'restricted', quarantined: 'isolated', suspended: 'paused' } as const;
/** "File service is still restricted and Session 07 is still paused." from the final snapshot controls. */
export function joinControls(controls: readonly { label: string; control: 'restricted' | 'quarantined' | 'suspended' }[]): string {
  const parts = controls.map((entry) => `${entry.label} is still ${CONTROL_STILL[entry.control]}`);
  return parts.length <= 2 ? parts.join(' and ') : `${parts.slice(0, 2).join(', ')} and ${parts.length - 2} more ${parts.length - 2 === 1 ? 'control remains' : 'controls remain'} in place`;
}
/** Is this asset damaged right now (integrity or availability below the healthy band)? The one definition behind every "affected" count. */
export const isDamaged = (asset: { integrity: number; availability: number }) => asset.integrity < HEALTHY || asset.availability < HEALTHY;

/**
 * District summary shared by the storyboard tiles and the 3D district badges.
 * affected = damaged now; controlled = undamaged but carrying a control (paused, restricted, isolated);
 * recovered = touched earlier (in `touched`) but healthy and uncontrolled now.
 */
export function districtHealth(assets: readonly { id: string; integrity: number; availability: number; restricted?: boolean; quarantined?: boolean; suspended?: boolean }[], touched: ReadonlySet<string> = new Set()) {
  let affected = 0, controlled = 0, recovered = 0;
  for (const asset of assets) {
    if (isDamaged(asset)) affected++;
    else if (asset.restricted || asset.quarantined || asset.suspended) controlled++;
    else if (touched.has(asset.id)) recovered++;
  }
  return { affected, controlled, recovered, total: assets.length };
}

export const controlWord = (control: 'restricted' | 'quarantined' | 'suspended') => control === 'restricted' ? 'Restricted' : control === 'quarantined' ? 'Isolated' : 'Paused';

/** Defender-scoped events up to and including the inspected tick. */
export const storyEvents = (events: readonly TimelineEvent[], tick: number) =>
  events.filter((event) => event.tick <= tick && DEFENDER_STORY_EVENTS.has(event.type));

export function computeStory(input: StoryInput): Story {
  const { snapshot, run, tick, atEnd, live } = input;
  const assets = new Map((snapshot?.assets ?? []).map((asset) => [asset.id, asset]));
  const department = new Map((run.departments ?? []).map((entry) => [entry.id, entry.name]));
  const label = (id: string | null) => (id && assets.get(id)?.label) || 'the organization';
  const describe = (id: string | null): StoryAsset | null => {
    const asset = id ? assets.get(id) : undefined;
    return asset ? { id: asset.id, label: asset.label, districtId: asset.deptId, districtName: asset.deptId ? department.get(asset.deptId) ?? asset.deptId : undefined } : null;
  };
  const scoped = storyEvents(input.events, tick);

  // Chronological state machine over defender-visible events only.
  let stage = 'normal' as StoryStage;
  const reached = new Map<StoryStage, number>([['normal', 0]]);
  const reach = (next: StoryStage, at: number) => { stage = next; if (!reached.has(next)) reached.set(next, at); };
  let responseEvent: TimelineEvent | null = null;
  let target: string | null = null;
  let lastAction: string | null = null;
  let failedOnce = false;
  let recovery: { tick: number; id: string | null } | null = null;
  let pendingAfterRecovery = false;
  const affectedIds = new Set<string>();
  for (const event of scoped) {
    const id = targetOf(event);
    switch (event.type) {
      case 'evidence':
        if (id && assets.has(id)) affectedIds.add(id);
        if (stage === 'normal' || stage === 'recovered') { target = id ?? target; reach('anomaly', event.tick); }
        break;
      case 'decision_requested':
        if (stage === 'normal' || stage === 'anomaly') reach('investigating', event.tick);
        break;
      case 'decision_accepted': {
        const action = actionOf(event);
        if (action === 'inspect') { if (stage === 'normal' || stage === 'anomaly') reach('investigating', event.tick); if (id) target = id; }
        else if (action && DISRUPTIVE.has(action)) {
          responseEvent = event; target = id ?? target; lastAction = action;
          if (id && assets.has(id)) affectedIds.add(id);
          if (recovery && recovery.tick === event.tick && recovery.id !== id) pendingAfterRecovery = true;
          reach(failedOnce ? 'adapting' : 'response', event.tick);
        }
        break;
      }
      case 'verification_failed': case 'restore_failed':
        failedOnce = true; if (id) { target = id; if (assets.has(id)) affectedIds.add(id); }
        reach('failed', event.tick); break;
      case 'verification_passed': case 'restore_completed':
        if (id) target = id;
        recovery = { tick: event.tick, id }; pendingAfterRecovery = !!responseEvent && responseEvent.tick === event.tick && targetOf(responseEvent) !== id;
        reach('recovered', event.tick); break;
      default:
    }
  }
  // A restoration recorded in the same tick as a newer response counts as recovered, unless the restored asset is still damaged.
  let pendingResponse = false;
  if (pendingAfterRecovery && (stage === 'response' || stage === 'adapting' || stage === 'recovered') && recovery && responseEvent && recovery.tick === responseEvent.tick) {
    const stillDamaged = (snapshot?.assets ?? []).some((asset) => asset.id === recovery!.id && (asset.integrity < HEALTHY || asset.availability < HEALTHY));
    if (!stillDamaged) { stage = 'recovered'; pendingResponse = true; }
  }
  // Checking the result: a response is open and time has passed since it was chosen.
  if (responseEvent && (stage === 'response' || stage === 'adapting') && responseEvent.tick < tick) {
    if (!reached.has('verifying')) reached.set('verifying', responseEvent.tick + 1);
    if (stage === 'response') stage = 'verifying';
  }
  // A verification outcome means the checking stage happened even if it was instantaneous.
  if ((reached.has('failed') || reached.has('recovered')) && reached.has('response') && !reached.has('verifying')) reached.set('verifying', reached.get('response') ?? 0);

  // Damage and controls come from the snapshot only.
  const damaged = (snapshot?.assets ?? []).filter((asset) => asset.integrity < HEALTHY || asset.availability < HEALTHY);
  const controls = (snapshot?.assets ?? []).flatMap((asset) => [
    ...(asset.restricted ? [{ id: asset.id, label: asset.label, control: 'restricted' as const }] : []),
    ...(asset.quarantined ? [{ id: asset.id, label: asset.label, control: 'quarantined' as const }] : []),
    ...(asset.suspended ? [{ id: asset.id, label: asset.label, control: 'suspended' as const }] : []),
  ]);
  for (const asset of damaged) affectedIds.add(asset.id);
  if (damaged.length && !reached.has('anomaly') && run.incidentStarted) reached.set('anomaly', tick);
  if (damaged.length && stage === 'normal' && run.incidentStarted) stage = 'anomaly';

  const names = (list: { label: string }[]) => list.length <= 3 ? list.map((item) => item.label).join(', ') : `${list.slice(0, 3).map((item) => item.label).join(', ')} and ${list.length - 3} more`;
  const residual = {
    count: damaged.length,
    assets: damaged.map((asset) => ({ id: asset.id, label: asset.label, integrity: asset.integrity, availability: asset.availability })),
    summary: damaged.length === 0 ? 'No assets are below the healthy band.' : `${damaged.length} ${damaged.length === 1 ? 'asset is' : 'assets are'} below the healthy band: ${names(damaged)}.`,
  };

  // Terminal stages: only meaningful at the newest tick of a finished run.
  if (atEnd) {
    if (damaged.length) reach('damage-remains', tick);
    else reach('complete', tick);
  }

  const frozenNow = scoped.some((event) => event.type === 'run_frozen') || (live && run.status === 'stopped');
  const modelDefender = !['none', 'playbook', 'adaptive'].includes(run.defenderKind);
  const overlay: StoryOverlay | null = frozenNow ? 'frozen' : live && modelDefender && run.inferenceUnavailable ? 'unavailable' : null;
  const waiting = Boolean(live && run.defenderDecisionInFlight);

  const targetLabel = label(target);
  const response = responseEvent ? `${PAST[lastAction ?? ''] ?? 'responded to'} ${label(targetOf(responseEvent))}` : null;
  const lastEvent = scoped.findLast((event) => event.tick === tick && ['decision_rejected', 'missed_decision'].includes(event.type));
  let narration: string;
  let headline = STAGE_LABELS[stage];
  switch (stage) {
    case 'normal':
      narration = !run.incidentStarted ? 'Everything is running normally. The guardian is keeping watch over the organization.' : 'Routine work continues. The guardian is watching for anything unusual.';
      break;
    case 'anomaly':
      narration = target ? `Something looks unusual at ${targetLabel}. The guardian has noticed and is paying attention.` : 'Something looks unusual. The guardian has noticed and is paying attention.'; break;
    case 'investigating':
      narration = `The guardian is taking a closer look at ${targetLabel} to understand what is happening.`; break;
    case 'response':
      narration = `The guardian ${response ?? 'responded'}. Checking whether that stopped the problem…`; break;
    case 'verifying':
      narration = `The guardian ${response ?? 'responded'}. Checking whether that stopped the problem…`; break;
    case 'failed':
      narration = `That did not work: the problem at ${targetLabel} is still there. The guardian needs another plan.`; break;
    case 'adapting':
      narration = `The guardian is trying something different: ${GERUND[lastAction ?? ''] ?? 'responding to'} ${label(targetOf(responseEvent!))}. Checking the result…`; break;
    case 'recovered':
      narration = pendingResponse ? `${label(recovery!.id)} was restored. The guardian is also ${GERUND[lastAction ?? ''] ?? 'responding to'} ${label(targetOf(responseEvent!))}; checking that result…` : damaged.length ? `The response held. ${residual.summary} Work is still returning to normal.` : `The response at ${targetLabel} held. Everything is back to normal.`; break;
    default: narration = '';
  }
  if (atEnd) {
    const work = snapshot?.work ?? { completed: 0, blocked: 0, dropped: 0 };
    const lost = [work.dropped > 0 && `${work.dropped} ${work.dropped === 1 ? 'job was' : 'jobs were'} dropped`, work.blocked > 0 && `${work.blocked} blocked`].filter(Boolean) as string[];
    const disruption = lost.length ? `${lost.join(' and ')} during the incident` : '';
    const still = controls.length ? ` ${joinControls(controls)}.` : '';
    if (damaged.length) {
      headline = STAGE_LABELS['damage-remains']; stage = 'damage-remains';
      narration = `The run ended with damage still present. ${residual.summary}${disruption ? ` Also, ${disruption}.` : ''}${still}`;
    } else {
      headline = STAGE_LABELS.complete; stage = 'complete';
      const lead = reached.has('recovered') ? 'The run is complete. The response held and all assets are healthy again' : 'The run is complete. All assets stayed healthy';
      narration = disruption ? `${lead}, but ${disruption}.${still}` : `${lead}.${still}`;
    }
  }
  if (lastEvent?.type === 'decision_rejected') narration += ' The proposed action was not permitted.';
  if (lastEvent?.type === 'missed_decision') narration += ' A decision was missed this tick.';
  if (overlay === 'frozen') narration = 'The run was frozen with the emergency stop. Nothing more will happen.';
  else if (overlay === 'unavailable') narration = 'The defender’s model is unavailable, so no decisions are being made right now.';
  else if (waiting) narration += ' Waiting for the defender’s decision…';

  // Observer view only: a separately labelled note from ground-truth events. It never alters the stage above.
  let observerNote: string | null = null;
  if (run.view === 'observer') {
    const synthetic = input.events.findLast((event) => event.tick === tick && OBSERVER_ONLY_EVENTS.has(event.type));
    if (synthetic) {
      const at = targetOf(synthetic);
      observerNote = `Observer only: recorded synthetic activity${at ? ` at ${label(at)}` : ''} this tick. The guardian cannot see this.`;
    }
  }

  const affected = [...affectedIds].map(describe).filter((entry): entry is StoryAsset => !!entry);
  const districts = new Map<string, string>();
  for (const entry of affected) if (entry.districtId) districts.set(entry.districtId, entry.districtName ?? entry.districtId);
  const orderedReached = STORY_STAGES.filter((entry) => reached.has(entry)).map((entry) => ({ stage: entry, tick: reached.get(entry) ?? 0 }))
    .sort((a, b) => a.tick - b.tick || STORY_STAGES.indexOf(a.stage) - STORY_STAGES.indexOf(b.stage));
  return {
    stage, overlay, reached: orderedReached, headline, narration, responseText: response, target, waiting,
    affected, affectedDistricts: [...districts].map(([id, name]) => ({ id, name })), controls, residual,
    work: snapshot?.work ?? { completed: 0, blocked: 0, dropped: 0 }, observerNote,
  };
}

/** Which glyph pose matches a story stage. Overlays win. */
export function glyphForStory(story: Pick<Story, 'stage' | 'overlay'>): GuardianGlyphState {
  if (story.overlay === 'frozen') return 'frozen';
  if (story.overlay === 'unavailable') return 'unavailable';
  switch (story.stage) {
    case 'normal': return 'monitoring';
    case 'anomaly': case 'investigating': return 'investigating';
    case 'response': return 'acting';
    case 'verifying': return 'verifying';
    case 'failed': case 'damage-remains': return 'unsuccessful';
    case 'adapting': return 'adaptation';
    case 'recovered': return 'recovery';
    case 'complete': return 'complete';
  }
}

/** Shape key for ribbon markers (colour is never the only cue). */
export const STAGE_TONE: Record<StoryStage, 'healthy' | 'investigate' | 'defense' | 'threat' | 'adapt'> = {
  normal: 'healthy', anomaly: 'investigate', investigating: 'investigate', response: 'defense', verifying: 'defense',
  failed: 'threat', adapting: 'adapt', recovered: 'healthy', 'damage-remains': 'threat', complete: 'healthy',
};

/** Ribbon stages in display order. Terminal stages are shown only when reached. */
export const RIBBON_STAGES: readonly StoryStage[] = ['normal', 'anomaly', 'investigating', 'response', 'verifying', 'failed', 'adapting', 'recovered', 'damage-remains'];

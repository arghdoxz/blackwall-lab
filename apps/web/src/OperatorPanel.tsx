import { useState } from 'react';
import type { ActionType, OperatorHint, OperatorOperation } from '@blackwall/core';
import { api, type RunView } from './api';

const HINTS: { topic: OperatorHint['topic']; label: string }[] = [
  { topic: 'investigate', label: 'Investigate this asset' },
  { topic: 'preserve-work', label: 'Consider the impact on work' },
  { topic: 'check-recovery', label: 'Check recovery evidence' },
];

export function OperatorPanel({ run, assetId, refresh }: { run: RunView; assetId: string | null; refresh: () => Promise<void> }) {
  const controls = run.operator;
  const [action, setAction] = useState<ActionType | ''>('');
  const [target, setTarget] = useState('');
  const [evidence, setEvidence] = useState<string[]>([]);
  const [hint, setHint] = useState<OperatorHint['topic']>('investigate');
  const [pending, setPending] = useState<OperatorOperation | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  if (!controls) return null;

  const targets = action && controls.actions.includes(action) ? controls.targets[action] : [];
  const currentTarget = targets.includes(target) ? target : assetId && targets.includes(assetId) ? assetId : targets[0] ?? '';
  const selectedAsset = controls.assets.find((asset) => asset.id === assetId);
  const evidenceIds = evidence.filter((id) => controls.evidence.some((item) => item.id === id));
  const canConfirm = currentTarget && action && (!controls.needsEvidence.includes(action) || evidenceIds.length > 0);

  async function apply(operation: OperatorOperation) {
    if (!controls) return;
    setSubmitting(true);
    try {
      await api.operator(run.id, controls.envelope, operation);
      setPending(null);
      setMessage({ ok: true, text: operation.kind === 'action' ? 'Manual decision recorded. Effects will be verified in the simulation.' : 'Hint queued for the next defender decision.' });
    } catch (error) {
      setPending(null);
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSubmitting(false);
      await refresh();
    }
  }

  return <details className="operator-actions"><summary>Operator assistance</summary>
    <p className="small muted">Manual decisions use the run’s action budget. Assistance is recorded in the export.</p>
    <label>Action<select value={action} onChange={(e) => { setAction(e.target.value as ActionType | ''); setTarget(''); setEvidence([]); setPending(null); }}>
      <option value="">Choose an action</option>{controls.actions.filter((item) => item !== 'wait').map((item) => <option key={item} value={item}>{item.replace(/_/g, ' ')}</option>)}
    </select></label>
    {action && <><label>Target<select value={currentTarget} onChange={(e) => { setTarget(e.target.value); setPending(null); }}>
      {targets.map((id) => <option key={id} value={id}>{controls.assets.find((asset) => asset.id === id)?.label ?? id}</option>)}
    </select></label>
      {controls.evidence.length > 0 && <label>Evidence<select multiple value={evidenceIds} size={Math.min(4, controls.evidence.length)}
        onChange={(e) => { setEvidence(Array.from(e.target.selectedOptions, (opt) => opt.value).slice(0, 4)); setPending(null); }}>
        {controls.evidence.map((item) => <option key={item.id} value={item.id}>{item.id} · {item.kind.replace(/_/g, ' ')}{item.assetId ? ` · ${item.assetId}` : ''}</option>)}
      </select></label>}
      <button type="button" disabled={!canConfirm || submitting} onClick={() => setPending({ kind: 'action', decision: {
        action, targetId: currentTarget, expectedEffect: controls.effects[action], evidenceIds, verifyByTick: controls.minVerifyByTick[action],
      } })}>Review action</button>
    </>}
    {controls.canHint && <div className="hint-controls"><label>Hint<select value={hint} onChange={(e) => setHint(e.target.value as OperatorHint['topic'])}>
      {HINTS.map(({ topic, label }) => <option key={topic} value={topic}>{label}</option>)}
    </select></label>
      <button type="button" disabled={!selectedAsset || submitting} onClick={() => selectedAsset && setPending({ kind: 'hint', hint: { topic: hint, targetId: selectedAsset.id } })}>Review hint</button>
      {!selectedAsset && <p className="small muted">Select a visible asset to send a hint.</p>}
      {controls.pendingHint && <p className="small">Queued for {controls.pendingHint.targetId}</p>}
    </div>}
    {pending && <div className="detail">
      <p>{pending.kind === 'action' ? `${pending.decision.action.replace(/_/g, ' ')} ${pending.decision.targetId} · verify by tick ${pending.decision.verifyByTick}` : `${HINTS.find((item) => item.topic === pending.hint.topic)?.label} · ${pending.hint.targetId}`}</p>
      <button type="button" className="primary" disabled={submitting} onClick={() => void apply(pending)}>Confirm {pending.kind}</button>{' '}
      <button type="button" disabled={submitting} onClick={() => setPending(null)}>Cancel</button>
    </div>}
    {message && <p className={message.ok ? 'ok small' : 'bad small'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
  </details>;
}

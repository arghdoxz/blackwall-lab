import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type RunView, type SandboxDeck, type SandboxPlay } from './api';
import { msg } from './shared';
import './sandbox.css';

const LABEL = 'Sandbox run: player-controlled opposition';
const familyIcon: Record<string, string> = {
  noise: '≈', integrity_loss: '◇', unavailability: '■', delayed_observation: '◷',
  session_risk: '◉', false_confirmation: '◌', failed_control: '⊘', outbreak: '✦',
  ransomware_like: '▧', worker_drift: '↝', transfer_alarm: '⇄',
};
const words = (id: string) => id.replace(/_/g, ' ');

export function useSandboxDeck(run: RunView | null, enabled: boolean, replay: boolean) {
  const [deck, setDeck] = useState<{ id: string; data: SandboxDeck } | null>(null);
  const [card, setCard] = useState<{ id: string; cardId: string } | null>(null);
  const [toast, setToast] = useState<{ id: string; text: string } | null>(null);
  const [pending, setPending] = useState(false);
  const mutationInFlight = useRef(false);
  const lastOutcome = useRef<{ id: string; count: number } | null>(null);
  const request = useRef(0);
  const id = enabled && run?.sandbox && run.view === 'observer' ? run.id : null;

  const refresh = useCallback(async () => {
    if (!id) return;
    const sequence = ++request.current;
    try {
      const data = await api.deck(id);
      if (sequence === request.current) setDeck({ id, data });
    } catch (error) {
      if (sequence === request.current) setToast({ id, text: msg(error) });
    }
  }, [id]);
  useEffect(() => {
    void refresh();
    return () => { request.current++; };
  }, [refresh, run?.tick, run?.activity, run?.incidentStarted, run?.status]);

  const history = run?.playerPlays;
  useEffect(() => {
    if (!id || !history) return;
    const prev = lastOutcome.current;
    lastOutcome.current = { id, count: history.length };
    if (prev?.id !== id) return;
    const refusals = history.slice(prev.count).filter((play) => play.outcome !== 'played');
    if (refusals.length) setToast({ id, text: refusals.map((play) => `${words(play.cardId)}: ${words(play.outcome)}`).join(' · ') });
  }, [id, history]);

  const data = id && deck?.id === id ? deck.data : null;
  const selectedCard = id && card?.id === id ? card.cardId : null;
  const available = Boolean(id && data?.available && !replay && (run?.activity === 'idle' || run?.activity === 'play') && data.envelope.tick === run.tick && !pending);
  const zones = available && selectedCard ? data?.eligible[selectedCard] : undefined;
  const targets = useMemo(() => {
    const eligible = new Map<string, string>();
    for (const [zone, assets] of Object.entries(zones ?? {})) for (const asset of assets) eligible.set(asset, zone);
    return eligible;
  }, [zones]);

  async function mutate(operation: (runId: string, current: SandboxDeck) => Promise<unknown>) {
    if (!id || !data || !available || mutationInFlight.current) return;
    mutationInFlight.current = true;
    setPending(true);
    setToast(null);
    try {
      await operation(id, data);
    } catch (error) {
      setToast({ id, text: msg(error) });
    } finally {
      await refresh();
      mutationInFlight.current = false;
      setPending(false);
    }
  }

  const queue = (zoneId: string, targetId?: string) => {
    if (!selectedCard || !zones?.[zoneId] || (targetId && !targets.has(targetId))) return;
    void mutate((runId, current) => api.queuePlay(runId, current.envelope, { cardId: selectedCard, zoneId, ...(targetId ? { targetId } : {}) }));
  };
  return {
    data, selectedCard, available, targets, zones,
    select(cardId: string) { if (id) setCard(cardId === selectedCard ? null : { id, cardId }); },
    queue,
    cancel(index: number) { void mutate((runId, current) => api.cancelPlay(runId, current.envelope, index)); },
    toast: toast?.id === id ? toast.text : null,
    dismiss() { setToast(null); },
  };
}

export function SandboxDeckPanel({ deck, run, replay, onClose }: {
  deck: ReturnType<typeof useSandboxDeck>; run: RunView; replay: boolean; onClose: () => void;
}) {
  const { data } = deck;
  const zoneName = (id: string) => run.org.departments.find((department) => `zone:${department.id}` === id)?.name ?? id;
  const assetName = (id: string) => run.snapshots.at(-1)?.assets.find((asset) => asset.id === id)?.label ?? id;
  const cardName = (id: string) => data?.cards.find((card) => card.id === id)?.label ?? words(id);
  const location = (play: SandboxPlay) => play.targetId ? assetName(play.targetId) : zoneName(play.zoneId);
  return <aside className="sandbox-deck" aria-label="Deck" data-testid="sandbox-deck">
    <header><h2>Deck</h2><button type="button" onClick={onClose}>Close Deck</button></header>
    <p className="muted small">{LABEL}</p>
    {replay ? <p className="small">Return to live to queue a card.</p>
      : !run.incidentStarted ? <p className="small">Begin the incident to queue cards.</p>
      : !data ? <p className="small">Loading deck…</p>
      : <p className="small">Choose a card, then select an eligible node or zone.</p>}
    {data && <>
      {deck.zones && <div className="sandbox-zones" aria-label="Eligible zones">
        {data.zones.filter((zone) => deck.zones?.[zone.id]).map((zone) => <button key={zone.id} type="button"
          data-testid={`sandbox-zone-${zone.id}`} onClick={() => deck.queue(zone.id)}>{zoneName(zone.id)}</button>)}
      </div>}
      {data.queued.length > 0 && <section aria-label="Queued for next tick">
        <h3>Next tick</h3>
        <ul className="sandbox-queue">{data.queued.map(({ index, play }) => <li key={index} data-testid="sandbox-queued">
          <span>{cardName(play.cardId)} · {location(play)}</span>
          <button type="button" aria-label="Cancel queued play" disabled={!deck.available} onClick={() => deck.cancel(index)}>Cancel</button>
        </li>)}</ul>
      </section>}
      <div className="sandbox-cards" aria-label="Cards">
        {data.cards.map((card) => <button type="button" key={card.id} data-testid={`sandbox-card-${card.id}`}
          disabled={!deck.available || !Object.keys(data.eligible[card.id] ?? {}).length}
          aria-pressed={deck.selectedCard === card.id} onClick={() => deck.select(card.id)}>
          <span><span aria-hidden="true">{familyIcon[card.family] ?? '◇'}</span> {card.label}</span>
          <small>{words(card.family)} · {card.duration} ticks{card.damaging ? ' · Damaging' : ''}</small>
        </button>)}
      </div>
    </>}
  </aside>;
}

import { useEffect, useState } from 'react';
import { api, type Difficulty, type Opponent, type OppositionSelection, type OppositionSummary, type ScenarioOptions } from './api';

const words = (id: string) => id.replace(/[-_]/g, ' ');
const title = (id: string) => words(id).replace(/^./, (letter) => letter.toUpperCase());

export function OppositionPicker({ disabled, selection, onChange }: {
  disabled: boolean;
  selection: OppositionSelection;
  onChange: (value: OppositionSelection) => void;
}) {
  const [options, setOptions] = useState<ScenarioOptions | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    api.scenarios().then((value) => {
      if (active) setOptions(value);
    }).catch(() => {
      if (active) setError(true);
    });
    return () => { active = false; };
  }, []);

  return (
    <fieldset className="orgpick" disabled={disabled || !options}>
      <legend>Opposition setup</legend>
      {error && <p className="warn small" role="status">Scenario options unavailable. First Contact is selected.</p>}
      <label>Scenario
        <select value={selection.scenario} onChange={(e) => onChange({ scenario: e.target.value, ...(selection.player ? { player: true, withComputer: selection.withComputer ?? false } : {}) })}>
          {(options?.scenarios ?? [{ id: 'first-contact' }]).map(({ id }) =>
            <option key={id} value={id}>{id === 'first-contact' ? 'First Contact' : title(id)}</option>,
          )}
        </select>
      </label>
      <label>Difficulty
        <select value={selection.difficulty ?? ''} onChange={(e) => {
          const { difficulty: _difficulty, ...rest } = selection;
          const difficulty = e.target.value as Difficulty | '';
          onChange(difficulty ? { ...rest, difficulty } : rest);
        }}>
          <option value="">Scenario default</option>
          {options?.difficulties.map((id) => <option key={id} value={id}>{title(id)}</option>)}
        </select>
      </label>
      <label className="check"><input type="checkbox" checked={selection.player ?? false}
        onChange={(event) => onChange({ ...selection, player: event.target.checked, withComputer: false })} />
        Sandbox: play the opposition yourself
      </label>
      {selection.player && <label className="check"><input type="checkbox" checked={selection.withComputer ?? false}
        onChange={(event) => onChange({ ...selection, withComputer: event.target.checked })} />
        Keep computer opponents
      </label>}
      <label>Opponent policy
        <select disabled={selection.player && !selection.withComputer} value={selection.opponent ?? ''} onChange={(e) => {
          const { opponent: _opponent, ...rest } = selection;
          const opponent = e.target.value as Opponent | '';
          onChange(opponent ? { ...rest, opponent } : rest);
        }}>
          <option value="">Scenario default</option>
          {options?.opponents.map((id) => <option key={id} value={id}>{title(id)}</option>)}
        </select>
      </label>
      <label className="check">
        <input type="checkbox" disabled={selection.player && !selection.withComputer} checked={selection.coordinated ?? false} onChange={(e) => {
          const { coordinated: _coordinated, ...rest } = selection;
          onChange(e.target.checked ? { ...rest, coordinated: true } : rest);
        }} /> {selection.player ? "Require a shared computer budget" : "Require a shared budget"}
      </label>
    </fieldset>
  );
}

export function OppositionPanel({ opposition }: { opposition: OppositionSummary }) {
  return (
    <section className="panel wide" aria-labelledby="h-opposition">
      <h2 id="h-opposition">Opposition <span className="tag obs">OBSERVER</span></h2>
      <p>{opposition.label} · {title(opposition.difficulty)} · {title(opposition.mode)}</p>
      <div className="row small">
        <span>Total harm {opposition.harmDealt}</span>
        <span>Refused plays {opposition.refused}</span>
        {opposition.team && <span>Shared budget {opposition.team.spent}/{opposition.team.budget} spent</span>}
      </div>
      <div className="scroll">
        <table>
          <caption>Actor outcomes</caption>
          <thead><tr><th>Actor</th><th>Policy</th><th>Points spent</th><th>Plays</th><th>Harm</th><th>Neutralized</th></tr></thead>
          <tbody>{opposition.actors.map((actor) => (
            <tr key={actor.id}><th scope="row">{actor.id}</th><td>{title(actor.policy)}</td>
              <td>{actor.policy === 'player' ? 'No budget' : `${actor.spent}${opposition.team ? '' : `/${actor.budget}`}`}</td><td>{actor.plays}</td><td>{actor.harmDealt}</td><td>{actor.neutralized}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {opposition.plays.length > 0 && (
        <div className="scroll opp-plays">
          <table>
            <caption>Played cards</caption>
            <thead><tr><th>Tick</th><th>Actor</th><th>Card</th><th>Zone</th><th>Target</th><th>Cost</th><th>Reward</th><th>Neutralized</th></tr></thead>
            <tbody>{opposition.plays.map((play, i) => (
              <tr key={i}><td>{play.tick}</td><td>{play.actorId}</td><td>{title(play.cardId)}</td><td>{play.zoneId}</td><td>{play.targetId}</td>
                <td>{play.cost}</td><td>{play.reward ?? '—'}</td><td>{play.neutralized ? 'Yes' : 'No'}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

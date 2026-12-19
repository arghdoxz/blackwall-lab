// Commit message validator. Rules: docs/version-control.md, section "Commit convention (single authority)".
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const TYPES = ['feat', 'fix', 'test', 'docs', 'refactor', 'perf', 'build', 'chore', 'wip', 'revert'];
export const AREAS = ['core', 'providers', 'cli', 'server', 'web', 'launcher', 'deps', 'docs', 'git'];
const SCOPE_OPTIONAL = new Set(['docs', 'chore']);

/** Returns a list of problems; empty means valid. */
export function validate(raw) {
  const lines = raw.replace(/\r/g, '').split('\n').filter((l) => !l.startsWith('#'));
  while (lines.length && lines[0].trim() === '') lines.shift();
  const title = lines[0] ?? '';
  if (/^(Merge|Revert ") /.test(title) || /^(fixup|squash|amend)! /.test(title)) return [];
  const errors = [];
  const m = /^([a-z]+)(?:\(([a-z0-9-]+)\))?: (.+)$/.exec(title);
  if (!m) return [`title must be "<type>(<scope>): <summary>", got: "${title}"`];
  const [, type, scope, summary] = m;
  if (!TYPES.includes(type)) errors.push(`unknown type "${type}" (allowed: ${TYPES.join(', ')})`);
  if (!scope && !SCOPE_OPTIONAL.has(type)) errors.push(`type "${type}" needs a scope (phase-NN or ${AREAS.join(', ')})`);
  if (scope && !/^phase-\d{2}$/.test(scope) && !AREAS.includes(scope)) errors.push(`unknown scope "${scope}" (phase-NN or ${AREAS.join(', ')})`);
  if (title.length > 72) errors.push(`title is ${title.length} chars (max 72)`);
  if (/\.$/.test(summary)) errors.push('summary must not end with a period');
  if (/^[A-Z][a-z]/.test(summary)) errors.push('summary should start lower-case');
  if (lines.length > 1 && lines[1].trim() !== '') errors.push('leave a blank line after the title');
  const body = lines.slice(1).join('\n');
  const needsGate = type === 'wip' || (scope && /^phase-\d{2}$/.test(scope));
  const gate = /^Gate: *(passed|failed|blocked|n\/a) *$/m.exec(body);
  if (needsGate && !gate) errors.push('missing trailer "Gate: passed|failed|blocked|n/a" (required for phase-NN scope and wip)');
  if (type === 'wip' && gate?.[1] === 'passed') errors.push('wip commits cannot have "Gate: passed"');
  return errors;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const errors = validate(readFileSync(process.argv[2], 'utf8'));
  if (errors.length) {
    console.error('commit-msg: message rejected\n  - ' + errors.join('\n  - ') + '\nSee docs/version-control.md (Commit convention).');
    process.exit(1);
  }
}

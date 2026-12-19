# Version control workflow

Local Git only. There is no remote, and nothing is pushed or published unless the user asks for it explicitly.

## Rules for every session (Claude Code or Codex)
- **Standing authorization (user, 2026-12-19):** at the end of every phase or prompt session (01–08, RESUME, AUDIT or any other), commit the work without asking.
  1. Run `npm test` and `npm run build`.
  2. Update every stale document: HANDOVER.md, CHECKPOINT.md, docs/verification.md, RUNBOOK.md, and any other doc the session made inaccurate.
  3. Run the pre-commit check below.
  4. Commit with `git add -A` (the .gitignore filters out private and generated files).
- **Unfinished work:** if the phase's gate failed or is blocked, still commit, with a `wip(phase-NN): ... (gate blocked: <reason>)` message, so the state can be recovered. Never describe a failed gate as passed.
- **Still need explicit approval:** push, publish, add a remote, amend, rebase, reset, force, clean, stash-drop, or delete branches or tags. Commits outside the end-of-session checkpoint, such as mid-session experiments, also need approval.
- **Scope:** one logical milestone per commit. Don't mix unrelated work.
- **Naming:** every commit, tag and branch follows the **Commit convention** below. That section is the single authority; other files only point to it.
- **Recovery:** `git log --oneline --decorate` shows the checkpoints. `git diff <tag>` shows the changes since a checkpoint. To inspect an old state, use `git switch --detach <tag>` (read-only) or `git worktree add`. Never use reset on the user's work.

## Commit convention (single authority)
`.gitmessage` (the template) and `.githooks/commit-msg` (the validator) implement these rules. If you change a rule, change all three together.

### Title
`<type>(<scope>): <summary>`
- **Length and style:** at most 72 characters. Write the summary in the imperative mood, lower-case after the colon, with no trailing period.
- **Content:** say *what changed*. Don't put the process ("as requested", "session 3") in the title.

| type | use for |
|---|---|
| `feat` | new user-visible capability, including completing a phase |
| `fix` | bug fix |
| `test` | tests only |
| `docs` | documentation or instructions only |
| `refactor` | restructuring with no behaviour change |
| `perf` | performance |
| `build` | dependencies, tooling, launcher, packaging |
| `chore` | repository housekeeping |
| `wip` | end-of-session checkpoint whose gate failed or is blocked |
| `revert` | reverting an earlier commit |

**Scope:**
- Use `phase-NN` for phase work (for example `phase-02`).
- Otherwise use one area: `core`, `providers`, `cli`, `server`, `web`, `launcher`, `deps`, `docs`, `git`.
- The scope is optional only for `docs` and `chore`.

### Body
Leave a blank line after the title, then write these sections in this order, omitting any that are empty:
```
Why: <problem or goal, 1–3 lines>

Changes:
- <logical change>

Verified:
- <command> -> <observed result>   (live vs mock stated explicitly)

Not verified / limitations:
- <what was skipped, blocked or is known-broken>
```

### Trailers
Trailers go last, one per line:
- `Phase: NN`, or `n/a`
- `Gate: passed | failed | blocked | n/a`. This is **required** whenever the scope is `phase-NN` or the type is `wip`.
- `Evidence: docs/verification.md`, plus the section, when anything was verified.

### Examples
```
feat(phase-02): add seeded organization generator and save/load
wip(phase-04): add provider routing (gate blocked: Basalt offline)
fix(core): replay incidents begun at tick 0
build(deps): pin vite 8.4.4
```

### Tags and branches
- **Tags:** an annotated tag `phase-NN-verified`, only when `Gate: passed`, on the commit that holds the evidence. The tag message is `Phase NN gate passed: <one line> (see docs/verification.md)`.
- **Branches:** `main` is the default. Use `phase-NN-<topic>` for risky phase work, `fix-<topic>` for isolated fixes, and `exp-<topic>` for experiments that may never merge.

### Setup (once per clone)
Run `npm run git:setup`. It sets only this repository's local config: `commit.template=.gitmessage` and `core.hooksPath=.githooks`. Then plain `git commit` opens the template, and `-m`/`-F` messages are validated too. Never bypass the hook with `--no-verify`. The first three commits predate this convention and are not rewritten.

## What is tracked
Source (`packages/`, `apps/`), tests, `package-lock.json`, tsconfigs, `config/*.example.json`, `brief/`, `prompts/`, the docs, `START-LAB.bat`, and the agent instruction files (CLAUDE.md, AGENTS.md).

## What is never tracked (see .gitignore)
- Secrets: `.env*`, keys, certificates, credential and token files, `.npmrc`.
- Private configuration: `config/local.json` and any non-example config, `*.local.*`, `.claude/settings.local.json`.
- Dependencies and build output: `node_modules/`, `dist/`, release folders, `*.tsbuildinfo`.
- Experiment data: `runs/`, `data/`, `experiments/`, `snapshots/`, `exports/`, and SQLite or other database files.
- Model weights: `models/`, `*.gguf`, `*.basalt`, `*.safetensors` and similar.
- Logs, temp files, caches and editor/OS noise.

If a later phase needs to commit curated data, for example fixed scenario presets, put it under a tracked folder such as `scenarios/`, not `data/`, and re-check the rules with `git add --dry-run .`.

## Pre-commit check
```
npm test && npm run build
git status --short
git add --dry-run .        # only intended files listed
git diff --cached --stat   # after staging, before the commit
```
Before each commit, also scan the staged files for keys, tokens and personal paths.

Line endings: `.gitattributes` stores text as LF and keeps `*.bat`/`*.cmd` as CRLF, so START-LAB.bat stays double-click safe.

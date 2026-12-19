# Version control workflow

Local Git only. There is no remote, and nothing is pushed or published unless the user asks for it explicitly.

## Rules for every session (Claude Code or Codex)
- **Ask before each commit.** Show the file list and message first. Never amend, rebase, reset, force, clean, stash-drop or delete branches or tags without explicit approval.
- **Commit only verified milestones.**
  - First run `npm test` and `npm run build`.
  - Record the evidence in docs/verification.md.
  - Update HANDOVER.md and CHECKPOINT.md.
  - Then commit, so that every commit is a working recovery point.
- **Scope:** one logical milestone per commit. Don't mix unrelated work.
- **Message style:** `<type>(phase-NN): <summary>`. Types are feat, fix, test, docs, chore and refactor. The body says what was verified, and where.
- **Tags:** after a phase gate passes, add an annotated local tag `phase-NN-verified` on the commit holding that phase's evidence. A failed or blocked gate gets no tag.
- **Branches:** work on `main` by default. Use a branch (`phase-NN-<topic>`) for risky or experimental work, and merge only after verification.
- **Recovery:** `git log --oneline --decorate` shows the checkpoints. `git diff <tag>` shows the changes since a checkpoint. To inspect an old state, use `git switch --detach <tag>` (read-only) or `git worktree add`. Never use reset on the user's work.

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

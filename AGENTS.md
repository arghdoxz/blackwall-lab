# Blackwall Lab — Codex Instructions

## Project Context

This project is developed interchangeably using Claude Code and OpenAI Codex. Either agent may take over an implementation at any point, including midway through an unfinished phase.

Never assume access to previous conversations.

Read the following before beginning substantial work:

1. CLAUDE.md, excluding its Subagent Model Policy
2. START-HERE.md
3. HANDOVER.md
4. CHECKPOINT.md, if present
5. brief/SPEC.md
6. Relevant sections of brief/PHASES.md
7. Relevant implementation prompt
8. Relevant sections of docs/verification.md

Inspect only relevant source files after reviewing documentation.

## Instruction Compatibility

All project requirements, implementation objectives, acceptance criteria, simulation boundaries and documentation requirements apply equally to Claude Code and Codex.

Interpret references to Claude Code in project prompts as references to the currently active development agent.

Ignore Claude-specific model assignments, including Opus, Sonnet and Haiku requirements. Use the Codex Subagent Model Policy below.

Distinguish between the development agent and the simulated AI participants. Restrictions on simulated actors do not prohibit normal development, testing and debugging activities.

## Subagent Model Policy

- The primary session uses Sol or Astra as orchestrator and planner; delegate to agents as much as possible.
- Subagents may use only Terra or Luna. Never use Sol, Astra, or `inherit`. Explicitly select `terra` or `luna` when spawning.
- Terra: complex technical work, debugging, implementation, substantial code analysis.
- Luna: lightweight research, reading code, simple lookups, bounded tasks.
- If model selection cannot be guaranteed, perform the work in the primary session.
- Delegated tasks must carry the offline-simulation constraints established in CLAUDE.md and brief/SPEC.md.

## Development Workflow

- Explore before planning.
- Plan before substantial or multi-file changes.
- When explicitly operating in Plan Mode, remain read-only until approval.
- After approval, implement, test, diagnose, repair and retest autonomously.
- Preserve existing work and functionality.
- Avoid unnecessary rewrites and unrelated refactoring.
- Follow existing architecture unless evidence justifies a change.
- Do not restart a phase simply because another agent began it.
- Do not assume documentation accurately reflects unfinished work.
- Never fabricate successful verification results.

## Cross-Agent Recovery

When recovering an interrupted session:

1. Read HANDOVER.md and CHECKPOINT.md.
2. Identify the active phase and its acceptance criteria.
3. Inspect current repository status and relevant existing files.
4. Review staged, unstaged and untracked changes where applicable.
5. Identify completed, partially completed and missing functionality.
6. Compare implementation against the project specification.
7. Run relevant non-destructive verification checks.
8. Preserve valid existing implementations.
9. Repair incomplete or inconsistent work.
10. Resume from the earliest unfinished requirement.

Never discard existing changes without explicit authorization.
Never perform destructive Git resets or cleanup operations.
Never assume uncommitted changes are disposable.

## Progress Persistence

Maintain HANDOVER.md as the durable project-level development state.

Maintain CHECKPOINT.md as the current implementation recovery state.

Update CHECKPOINT.md:
- After plan approval and before substantial implementation.
- After completing meaningful implementation milestones.
- Before lengthy testing or build operations.
- After discovering significant blockers.
- Before ending the session.

Record:
- Active phase.
- Current objective.
- Approved implementation plan.
- Completed work.
- Partially implemented work.
- Relevant modified files.
- Successful and failed verification.
- Outstanding issues.
- Exact next implementation step.
- Commands required to resume.

Keep checkpoints concise and actionable.

Append observed verification evidence to docs/verification.md.

## Verification

Run applicable tests, type checks, builds, linters and runtime checks.

Distinguish between:
- Implemented.
- Verified.
- Partially implemented.
- Blocked.
- Untested.

Mock inference does not count as verified live inference.

Do not mark a phase complete until its acceptance criteria have been satisfied or outstanding limitations are explicitly documented.

## Project Boundaries

Maintain all offline defensive simulation constraints established in CLAUDE.md and brief/SPEC.md.

Do not modify the user's Basalt-Ada installation.

Do not expose credentials, personal information, API keys or private machine configuration in distributable builds.

## Session Completion

Before finishing:

1. Update HANDOVER.md.
2. Update CHECKPOINT.md.
3. Record verification evidence.
4. Identify the next exact development task.
5. Provide concise testing instructions.
6. Report unresolved limitations honestly.
7. Update any other stale documentation, run tests and build, and commit to local Git.
   - The user has pre-authorized this end-of-session commit; follow docs/version-control.md.
   - Name and describe commits, tags and branches exactly as its "Commit convention" section says (the single authority). Run `npm run git:setup` once per clone; the commit-msg hook enforces the convention.
   - Tag a passed gate `phase-NN-verified`.
   - Commit a failed or blocked gate as `wip(...)`.
   - Never push, add a remote or run destructive Git operations without explicit approval.

The next session may be performed by either Claude Code or Codex.

## Visual Design Authority

For all frontend, UI, UX, visualization, animation,
character design and rendering work, read
brief/VISUAL-DESIGN.md before planning.

Preserve the established Cyberpunk Terrarium visual
identity across all phases.

Use actual screenshot inspection and iterative visual
verification for significant interface changes.

Do not sacrifice simulation correctness, information
boundaries or inference performance for aesthetics.
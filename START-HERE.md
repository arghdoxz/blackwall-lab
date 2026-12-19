# Blackwall Lab | Claude Code build kit

The repository contains the working offline simulator and the prompts for later phases. Read `HANDOVER.md` and `CHECKPOINT.md` for the current phase. No prior chat, Python demo or infrastructure is required.

To try the current build on Windows, run `START-LAB.bat`. First Contact seed 42 opens paused in the 3D Spectator view on a fresh launch. Step through normal work, begin the incident, then use the timeline and replay controls to inspect the outcome. Switch to **2D map** to inspect the same tick and asset. Basalt is optional for the rules-based walkthrough in `RUNBOOK.md`.

1. Extract the archive into a new folder, for example C:\Programming\BlackwallLab. Open Claude Code in that folder. Keep Basalt running as usual.
2. Start a fresh Plan Mode session. Paste prompts/01.txt. Review the plan, then approve implementation in that same session. Don't start a fresh session between planning and implementation. The agent may need normal package installation or read access to the named Basalt directory. Keep ordinary permission checks enabled.
3. When it finishes, check HANDOVER.md and run its smoke command. In a NEW Plan Mode chat in the same directory paste 02.txt, then repeat in order. If interrupted, use RESUME.txt. Use AUDIT.txt for independent final verification.
4. To use a completely empty project instead, keep the extracted kit elsewhere and paste EMPTY-FOLDER.txt after replacing the path. It copies the project instructions after approval and implements Phase 01. Continue at 02.
5. If you prefer one reviewed plan for the whole build, use ALL.txt instead of 01–08. Resume after context resets with RESUME.txt. No prompt can guarantee completion without approvals or a functioning local server.

## Target workflow after implementation
Run START-LAB.bat. Open Providers > Basalt > Test. Verify the actual returned model ID and a valid synthetic decision. If unavailable, run an explicitly labeled baseline. Never count it as a model run.
Choose First Contact, seed 42, single local defender, adaptive pressure, sensors only, turn mode, fresh memory. Start normal work. Inspect payroll and the file service. Begin incident. Watch a control fail, inspect the next observation, then see whether the defender chooses another legal action. A bad decision is a valid experiment. Click a timeline event to compare before/after state. Toggle Observer vs Defender, then 2D vs 3D. Pause and branch before containment. Compare a manual intervention to the original. Only untouched runs count for benchmarking.
Run Compare with identical settings and seeds 41–45 for Playbook, Adaptive Rules, and your model. Check coverage, missed decisions, disruptions, adaptation and latency alongside score. Repeat on held-out seeds with frozen memory. Try disconnecting inference via the lab's simulated outage toggle. Check that stale decisions never apply. Run the overnight queue only after a short trial.
The definitive commands belong in the generated RUNBOOK.md. If a phase fails, ask Claude to fix that phase using RESUME before advancing.

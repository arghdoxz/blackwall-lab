# Demo script (about 10 minutes)

A presenter walkthrough using First Contact, seed 42, with no model and no network. Keep the framing honest: this is a fictional numerical game, and the scores measure the simulation only.

Before you start: run `START-LAB.bat` (or the desktop app) on a machine that has already been set up. Have a mouse and a 1366x768 or larger window.

| Time | Step | Say |
|---|---|---|
| 0:00 | **Launch.** Open the lab. The welcome wizard appears on a fresh data folder. | "Blackwall Lab is an offline simulation. Everything adversarial in it is a numerical card game; nothing touches a real system, and models only pick one allowed option per decision." |
| 0:45 | **Wizard, demo mode.** Click through Welcome and the settings check, choose **Demo without inference**, Finish. | "Demo mode uses rules and replay only. It is never counted as a model run. Local and cloud providers are optional and off." |
| 1:30 | **First Contact seed 42** opens in the 3D terrarium, Spectator layout, tick 0. | "A small fictional organization: Finance, Operations, Systems. The seed makes it exactly repeatable." |
| 2:00 | **Setup**, pick **Adaptive rules**, start a new run (First Contact, seed 42). Press **Step** five times. | "Normal operations. Jobs are completing; the guardian just watches." |
| 3:00 | **Begin incident**, then **Resume**. Watch the story banner. | "Now a fictional incident starts. The defender only sees evidence, not the hidden setup." |
| 3:30 | **Tick 11:** containment fails. | "The first response did not work and the defender found that out by checking, rather than assuming." |
| 4:15 | **Tick 14:** adaptation is verified. | "It tried a different response and verified it worked." |
| 4:45 | **Tick 16:** restoration. | "Services are restored. Note the order: failure, adaptation, recovery. The adaptive rules complete 68 jobs on this seed." |
| 5:30 | **Observer view / Defender view.** Toggle both. | "The defender view shows only what the defender could know. The observer view shows the simulation's ground truth and the fictional opposition plays. This split is what keeps the test fair." |
| 6:15 | **2D map vs 3D terrarium.** Switch to **2D map**, then back. | "Same tick, same asset, same data; just two renderers. If graphics fail the lab falls back to 2D automatically. Results are identical either way." |
| 7:00 | **Timeline event, before and after.** Select an event, use the replay slider to move before and after it. | "Replay recomputes from recorded decisions and checks hashes, with no provider involved." |
| 7:45 | **Branch.** Use **Branch / export** at an earlier tick and **Resume** with a different defender. | "A branch replays the parent exactly up to that tick, then diverges. The original is untouched." |
| 8:30 | **Results** page score card. | "The score is a composite of jobs completed, harm prevented, assets protected, recovery and verified adaptation, relative to a no-defender baseline. It is a fictional simulation measure, not a real-world security rating." Optionally mention: on First Contact the fixed Playbook scores below no defender, which is a real finding. |
| 9:15 | **Research** page. Create the `trial` preset and run the 2-seed trial. | "The bench runs paired seeds with budgets and resumable queues, and writes reproducible reports. Invalid or mock runs are listed but never ranked." |
| 9:45 | **Optional: local provider.** Settings, Setup wizard, Local provider, **Test provider** (only if Basalt is running). | "This calls a local model once and shows the reported model id, validity and latency. If Basalt is off, **Test with mock** shows the wiring and is clearly tagged MOCK." |

Expected numbers for the compare (`npx blackwall compare --seed 42 --defenders none,playbook,adaptive`): none, playbook and adaptive complete 28, 25 and 68 jobs, with state hashes `107dfca867a2`, `f2bb96e9d72f` and `74bdd157e6e8`.

## Optional sandbox segment (2 minutes)

In **Setup**, enable **Sandbox: play the opposition yourself** with **Adaptive rules**. Start the run, choose **Begin incident**, then open **Deck** in Observer view. Select **Availability drop** and click the highlighted **File service** in 2D. Switch to 3D and click another highlighted building or choose a zone. Step forward and inspect the play and ensuing decisions in **Events**. Switch to **Defender view** to show the evidence and response. Save via **Saves**, reload, then rewind across the play tick to show that replay reproduces it.

Avoid overclaiming: there is no live model benchmark here (only bounded smoke runs), paid providers have been tested only against fake contracts, and nothing in the lab demonstrates security of a real system.

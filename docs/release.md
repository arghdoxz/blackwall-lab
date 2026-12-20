# Release notes: Blackwall Lab 0.1.0 (provisional)

Windows 11 portable desktop build of the offline defensive research simulation. **Provisional and unsigned.** See the checklist at the end.

## What is in the artifact

- `release/BlackwallLab-<version>-win-x64-portable.zip`, containing `Blackwall Lab\BlackwallLab.exe` (Electron 45.8.2, bundled Node 24.24.0), the bundled server, the built web UI, `config/local.example.json`, and the release documentation (README, RUNBOOK, this file, troubleshooting).
- `release/RELEASE-MANIFEST.json`: file list with sizes and sha256, Electron and Node versions, `signed: false`, and the git commit.
- Built with `npm run package:win`. No installer is produced.

## Verify the download

Compare the zip's hash with the manifest:

```powershell
Get-FileHash .\BlackwallLab-<version>-win-x64-portable.zip -Algorithm SHA256
```

The manifest lists the sha256 of each file inside the package; a hash of the zip itself should be taken from a source you trust (for example, the person who built it). You can also scan an extracted folder or the zip: `npx tsx tools/dist-scan.ts <folder-or-zip>`.

## Install and run

1. Right-click the zip, **Properties**, tick **Unblock** if offered, then **Extract All...** to a folder such as `C:\Tools\Blackwall Lab\` (spaces are fine; do not run from inside the zip).
2. Run `Blackwall Lab\BlackwallLab.exe`.
3. The build is **unsigned**, so SmartScreen may warn. Choose **More info**, then **Run anyway**.

## Data location, upgrade, uninstall

- Per-user data is in `%APPDATA%\Blackwall Lab` (`data\blackwall.sqlite`, `runs\`, `config\local.json`, `experiments\`, `reports\`). Settings has **Open data folder**.
- Upgrade: quit the app, extract the new zip to a new folder, run it. Data is kept because it lives outside the app folder. Back up the data folder first if the saves matter.
- Uninstall: delete the app folder. To remove all data too, quit the app and delete `%APPDATA%\Blackwall Lab`.

## Excluded from the distribution

The packager uses an explicit allowlist and the distribution scan fails the build if it finds any of: databases (`*.sqlite`), `runs/`, `data/`, `experiments/`, `.env`, `local.json`, model weights (`*.gguf`, `*.safetensors`, `*.bin`), `brief/`, `prompts/`, agent instruction files, user-profile paths, personal identifiers, or token prefixes. Developer evidence and handover files stay in the source repository only.

## Behaviour notes

- Offline and loopback only: the server binds to `127.0.0.1` on a random port with a per-launch token. Cloud providers are opt-in.
- The isolation fixture reports "blocked" in the desktop build (bundled Node lacks `--allow-net`). Use browser mode on Node 26 for it.
- The Electron `RunAsNode` fuse remains enabled because the fixture child process needs it.
- Scores are a fictional simulation measure, never a real-world security guarantee.

## Verification

Test commands, environment and results for Phase 08 are recorded in [verification.md](verification.md) (Phase 08 section). This page deliberately quotes no numbers of its own.

## Provisional until

The release stays provisional until each of these has been checked and recorded:

- [ ] The zip runs on a second machine with no Node or developer tools installed.
- [ ] SmartScreen behaviour on a fresh user account.
- [ ] Windows 10.
- [ ] A non-admin account.
- [ ] A human double-click launch and visual check of the desktop window.
- [ ] Ctrl+C in `START-LAB.bat` on cmd: confirm no "Terminate batch job" prompt.
- [ ] Code signing and an installer (not planned for 0.1.0).

Known limitations that remain regardless: no live model benchmark claim (only bounded smokes); the Playbook defender scores below no defender on First Contact (a real finding); paid providers were tested with fake contracts only.

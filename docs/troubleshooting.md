# Troubleshooting

Format: **problem**, cause, fix. See [../RUNBOOK.md](../RUNBOOK.md) for normal operation. Quick health check in browser mode: `START-LAB.bat --check`.

## Starting in browser mode

**"Node.js was not found" or "Node.js ... is too old"**
- Cause: Node is missing from PATH, or older than 22.
- Fix: install a current LTS from https://nodejs.org/ (a portable zip needs no admin and nothing global is changed), then open a **new** window and run `START-LAB.bat` again.

**`npm ci` fails**
- Cause: no internet (the first install downloads packages once), a proxy blocking the registry, or files locked by an editor, terminal or antivirus in the project folder.
- Fix: check the connection; configure npm for your proxy yourself (the launcher never changes npm or system settings); close programs using the folder; then run `START-LAB.bat --repair`, which deletes `node_modules` and `apps\web\dist` (after asking) and reinstalls.

**The web UI build fails, or the UI looks old**
- Cause: a broken or partial install, or a stale build.
- Fix: the launcher rebuilds automatically when sources are newer than `apps\web\dist`. If the build still fails, run `START-LAB.bat --repair`. Manually: `npm ci`, then `npm run build`.

**"Web UI has not been built yet" (HTTP 503)**
- Cause: the server started but `apps\web\dist` is missing, for example after starting with `npm start` directly.
- Fix: run `npm run build`, or just use `START-LAB.bat`.

**Port busy**
- Cause: another program (or another lab instance) uses 5317.
- Fix: nothing needed if the server printed a different URL (it picks a free port). To choose one, set `BLACKWALL_PORT=NNNN` before starting.

**The browser did not open**
- Cause: `--no-open` or `BLACKWALL_NO_OPEN=1` is set, or the default browser handler failed.
- Fix: open the URL printed in the window (usually `http://127.0.0.1:5317/`).

**"This does not look like an extracted Blackwall Lab folder" / running from inside a zip**
- Cause: the launcher was started from a zip preview or from the wrong folder.
- Fix: right-click the zip, **Extract All...**, open the extracted folder and run `START-LAB.bat` there.

## Settings and providers

**The wizard says the settings are malformed**
- Cause: `config/local.json` is not valid JSON, fails the schema, or names a non-loopback host.
- Fix: click **Repair settings**. The bad file is renamed to `local.json.broken-<timestamp>` in the same folder (so you can inspect or restore it) and defaults are restored.

**Live provider calls are refused after a malformed config**
- Cause: by design, live calls stay refused until the config is repaired. The rest of the lab (rules, mock, replay) keeps working.
- Fix: repair as above, then run **Test provider** again.

**Provider test fails**
- Basalt (or your local server) is not running: start it yourself, then check `http://127.0.0.1:8080/v1/models` in a browser.
- Model id mismatch: set the `model` value to an id listed by `/v1/models`.
- Non-loopback URL refused: the default provider accepts `127.0.0.1`, `localhost` and `::1` only. Use **Providers, Session provider settings** for another loopback route or an opt-in HTTPS cloud route.
- To check the wiring without a model, use **Test with mock** (tagged MOCK; it never counts as live inference).

## Desktop app

**SmartScreen warns, or files from the zip are blocked**
- Cause: the build is unsigned, and Windows marks files from a downloaded zip.
- Fix: before extracting, right-click the zip, **Properties**, tick **Unblock** if shown. On the SmartScreen dialog choose **More info**, then **Run anyway**. Only do this for a zip you built yourself or whose sha256 matches the manifest (see [release.md](release.md)).

**The desktop app does not start**
- An error dialog appears: it states the cause. The usual causes are an unwritable data folder (`%APPDATA%\Blackwall Lab`), a full disk, or antivirus quarantining a file. Fix the folder permissions or free space and relaunch.
- Nothing appears: another instance may already be running. The app allows one instance and focuses the existing window; check the taskbar and Task Manager.
- It runs from inside a zip: extract the zip first.

**The isolation fixture says "blocked"**
- Cause: expected in the desktop app. The bundled Node (24.24.0) lacks `--allow-net`, and the app never silently falls back to a system Node.
- Fix: run the fixture in browser mode with Node 26 (`npx blackwall fixture`). Everything else works in the desktop app.

## Display

**The 3D terrarium is blank, slow or falls back to the 2D map**
- Cause: hardware graphics unavailable or blocked, a remote session, or a weak GPU.
- Fix: the 2D map takes over at the same tick automatically; use **Retry 3D** to try again. Open **Graphics** to lower quality or the frame cap, or reduce motion. Update the graphics driver, or try Chrome or Edge with hardware acceleration enabled. 3D and 2D give identical simulation results.

## Data

**Resetting data**
- Browser mode: stop the server, then delete `data\blackwall.sqlite` (saves) and, if wanted, `runs\`, `experiments\`, `reports\` and `config\local.json`.
- Desktop app: quit, then delete `%APPDATA%\Blackwall Lab` (Settings, **Open data folder**, shows it). Uninstalling is deleting the app folder; data is not removed with it.

**Where are my exports?**
- Run exports download through the browser (your Downloads folder) or a save dialog in the desktop app. Run records are also kept in `runs\`; bench reports are in `reports\generated\<experiment-id>\` (`report.json`, `results.csv`, `summary.html`). Both live under the data location in the RUNBOOK table.

**A load or import is rejected**
- Cause: replay verification found a hash mismatch (the record was edited or came from an incompatible version). The lab refuses it rather than trust it.
- Fix: use an unmodified export. Verify offline with `npx blackwall replay <file>`.

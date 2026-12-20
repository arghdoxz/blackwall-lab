// npm run desktop:dev — builds the server and desktop bundles, then runs Electron against the repo build.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { buildServer, electronExe, ROOT } from './build-server';

await buildServer();
const env = { ...process.env, BLACKWALL_WEB_DIST: join(ROOT, 'apps/web/dist') };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electronExe(), [join(ROOT, 'dist-app/desktop/main.mjs')], { stdio: 'inherit', env });
child.on('exit', (c) => process.exit(c ?? 0));

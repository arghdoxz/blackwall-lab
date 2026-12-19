#!/usr/bin/env node
// Shim: registers tsx in-process, then loads the TypeScript CLI entry. Safe for paths with spaces.
import { register } from 'tsx/esm/api';
import { pathToFileURL, fileURLToPath } from 'node:url';

register();
const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url));
await import(pathToFileURL(entry).href);

// Builds dist/kutis-chat-bridge-windows.zip: the program, its libraries and Node itself, ready to unzip and run.
import { mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

if (process.platform !== 'win32') throw new Error('Run on Windows');
const root = join(dirname(fileURLToPath(import.meta.url)), '..'), name = 'kutis-chat-bridge', zip = join(root, 'dist', `${name}-windows.zip`);
mkdirSync(join(root, 'dist'), { recursive: true }); rmSync(zip, { force: true });
// Windows' own tar writes the zip straight from the sources; -s puts everything under one folder
const r = spawnSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-c', '-f', zip,
  '--exclude', '*.d.ts', '--exclude', '*.d.mts', '--exclude', '*.d.cts', '--exclude', '*.map', '--exclude', 'node_modules/@types',
  '-s', `,^node\\.exe$,${name}/node/node.exe,`, '-s', `,^,${name}/,`,
  '-C', root, 'src', 'public', 'node_modules', 'package.json', 'package-lock.json', 'start.cmd', 'README.md',
  '-C', dirname(process.execPath), 'node.exe'], { stdio: 'inherit' });
if (r.status) throw new Error('zip failed');
console.log(zip, `${Math.round(statSync(zip).size / 1048576)}MB`);

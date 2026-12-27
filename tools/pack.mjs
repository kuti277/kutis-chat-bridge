// Builds the two packages of a release in dist:
// kutis-chat-bridge-windows.zip: the program, its libraries and Node itself, ready to unzip and run.
// kutis-chat-bridge-server.tar.gz: the program alone; server/install.sh brings the rest.
import { execFileSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

if (process.platform !== 'win32') throw new Error('Run on Windows');
const root = join(dirname(fileURLToPath(import.meta.url)), '..'), name = 'kutis-chat-bridge', zip = join(root, 'dist', `${name}-windows.zip`);
const SKIP = /\.d\.[mc]?ts$|\.map$|^node_modules\/@types\//;
const files = [['node/node.exe', process.execPath]];
for (const top of ['src', 'public', 'node_modules']) for (const e of readdirSync(join(root, top), { recursive: true, withFileTypes: true })) {
  if (!e.isFile()) continue;
  const full = join(e.parentPath, e.name), rel = full.slice(root.length + 1).replaceAll('\\', '/');
  if (!SKIP.test(rel)) files.push([rel, full]);
}
for (const f of ['package.json', 'package-lock.json', 'start.cmd', 'README.md']) files.push([f, join(root, f)]);

mkdirSync(join(root, 'dist'), { recursive: true });
const fd = openSync(zip, 'w'), index = []; let at = 0;
const put = (b) => { for (let o = 0; o < b.length;) o += writeSync(fd, b, o); at += b.length; };
const d = new Date(), time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
for (const [rel, full] of files) {
  const raw = readFileSync(full), data = deflateRawSync(raw), path = Buffer.from(`${name}/${rel}`), common = Buffer.alloc(26);
  common.writeUInt16LE(20, 0); common.writeUInt16LE(0x800, 2); common.writeUInt16LE(8, 4); common.writeUInt16LE(time, 6); common.writeUInt16LE(date, 8);
  common.writeUInt32LE(crc32(raw), 10); common.writeUInt32LE(data.length, 14); common.writeUInt32LE(raw.length, 18); common.writeUInt16LE(path.length, 22);
  const tail = Buffer.alloc(14); tail.writeUInt32LE(at, 10); // comment, disk and attributes stay zero
  index.push(Buffer.from('504b01021400', 'hex'), common, tail, path);
  put(Buffer.concat([Buffer.from('504b0304', 'hex'), common, path, data]));
}
const dir = Buffer.concat(index), end = Buffer.alloc(22), start = at;
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(start, 16);
put(dir); put(end); closeSync(fd);
console.log(zip, `${files.length} files, ${Math.round(statSync(zip).size / 1048576)}MB`);

const tar = join(root, 'dist', `${name}-server.tar.gz`);
execFileSync(join(process.env.SystemRoot, 'System32/tar.exe'), ['-czf', tar, '--exclude=.env', '--uid=0', '--gid=0', '-C', root, 'src', 'public', 'server', 'package.json', 'package-lock.json', 'README.md']);
console.log(tar, `${Math.round(statSync(tar).size / 1024)}KB`);

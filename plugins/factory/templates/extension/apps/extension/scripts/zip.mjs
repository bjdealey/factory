// @ts-check
// Packs a built extension as the zip that a release publishes, with its checksum beside it.
//
//   node apps/extension/scripts/zip.mjs <built folder> <folder for the zip>
//
// The zip has one folder, named after the product and with no version in it, so that a new version replaces the old
// one in the same place. The same files give the same bytes on every system: they are sorted, have one fixed date and
// aren't compressed, since compressed bytes differ between versions of zlib. Prints {"zip", "sha256", "folder"}.
// Don't edit it: the release rests on it.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
/** 1 January 1980, the first day that a zip can hold. */
const DATE = 0x21;
const UTF8_NAMES = 0x800;
const VERSION = 20;
/** Made on Unix, a plain file that everyone may read: otherwise unzip gives it no permissions there. */
const MADE_BY = (3 << 8) | VERSION;
const MODE = (0o100644 << 16) >>> 0;

/** @param {string} message @returns {never} */
function stop(message) {
  console.error(`zip: ${message}`);
  process.exit(1);
}

/** Numbers of two and four bytes, one after another. @param {Array<[2 | 4, number]>} fields */
function bytes(fields) {
  const out = Buffer.alloc(fields.reduce((sum, [size]) => sum + size, 0));
  let at = 0;
  for (const [size, value] of fields) at = out.writeUIntLE(value, at, size);
  return out;
}

/** The files to pack, by their names in the zip. @param {string} from */
function filesIn(from) {
  const names = [];
  const seen = new Set();
  for (const entry of readdirSync(from, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const name = relative(from, join(entry.parentPath, entry.name)).split(sep).join('/');
    if (!entry.isFile()) stop(`${name} isn't a plain file`);
    if (name.includes('\\'))
      stop(`${name} has a backslash in its name, which Windows can't unpack`);
    if (seen.has(name.toLowerCase())) stop(`${name} is there twice for Windows, in other capitals`);
    seen.add(name.toLowerCase());
    names.push(name);
  }
  // By code unit: a sort by language differs between systems.
  return names.sort((a, b) => (a < b ? -1 : 1));
}

/** @param {string} from @param {string} folder */
function pack(from, folder) {
  const parts = [];
  const index = [];
  let offset = 0;
  const names = filesIn(from);
  if (!names.includes('manifest.json'))
    stop(`${from} has no manifest.json: build the extension first`);
  for (const file of names) {
    const data = readFileSync(join(from, file));
    const name = Buffer.from(`${folder}/${file}`);
    /** @type {Array<[2 | 4, number]>} */
    const shared = [
      ...[
        [2, VERSION],
        [2, UTF8_NAMES],
        [2, 0],
        [2, 0],
        [2, DATE],
      ],
      ...[
        [4, crc32(data)],
        [4, data.length],
        [4, data.length],
        [2, name.length],
        [2, 0],
      ],
    ];
    parts.push(bytes([[4, 0x04034b50], ...shared]), name, data);
    index.push(
      bytes([
        ...[[4, 0x02014b50], [2, MADE_BY], ...shared],
        ...[
          [2, 0],
          [2, 0],
          [2, 0],
          [4, MODE],
          [4, offset],
        ],
      ]),
      name,
    );
    offset += 30 + name.length + data.length;
  }
  const list = Buffer.concat(index);
  const end = bytes([
    ...[
      [4, 0x06054b50],
      [2, 0],
      [2, 0],
      [2, names.length],
      [2, names.length],
    ],
    ...[
      [4, list.length],
      [4, offset],
      [2, 0],
    ],
  ]);
  return Buffer.concat([...parts, list, end]);
}

const [from, to, ...rest] = process.argv.slice(2);
if (!from || !to || rest.length || from.startsWith('-')) {
  console.error('usage: node apps/extension/scripts/zip.mjs <built folder> <folder for the zip>');
  process.exit(2);
}
const { name, version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) stop(`package.json's name "${name}" can't name a folder`);
if (!/^\d+\.\d+\.\d+$/.test(version)) stop(`package.json's version "${version}" isn't x.y.z`);
const zip = `${name}-v${version}.zip`;
const data = pack(from, name);
const sha256 = createHash('sha256').update(data).digest('hex');
mkdirSync(to, { recursive: true });
writeFileSync(join(to, zip), data);
// As sha256sum writes it, so that `sha256sum --check` reads it.
writeFileSync(join(to, `${zip}.sha256`), `${sha256}  ${zip}\n`);
console.log(JSON.stringify({ zip, sha256, folder: name }));

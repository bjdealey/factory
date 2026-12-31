// @ts-check
// Takes this machine's folders out of a text that goes on a public page. An agent quotes them from logs, stack traces and
// its own scratch files, and the home folder has the user's name in it.
import { posix, win32 } from 'node:path';

/** @param {string} text */
const escape = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** A folder's name as it's written: as it is, with a backslash before a character, or percent-encoded. @param {string} name */
const written = (name) =>
  [...name]
    .map((c) => {
      const encoded = encodeURI(c);
      return encoded === c ? escape(c) : `(?:\\\\*${escape(c)}|${encoded})`;
    })
    .join('');

// The same words can be part of a site's address.
const NOT_IN_URL = '(?<!https?://[^\\s"\'<>)]*)';
const SEP = '[\\\\/]+';

/**
 * A pattern for a folder in each way that it's written here: C:\a, C:/a, with the backslashes doubled, Git Bash's /c/a,
 * WSL's /mnt/c/a and file:///C:/a. Null for the root of a disk, which says nothing.
 * @param {string} folder
 */
function pattern(folder) {
  const parts = folder.split(/[\\/]+/).filter(Boolean);
  const drive = /^([A-Za-z]):$/.exec(parts[0] ?? '')?.[1];
  const names = drive ? parts.slice(1) : parts;
  if (!names.length) return null;
  const start = drive
    ? `(?:file:/{2,3})?(?:${drive}:|(?:/mnt|/cygdrive)?/${drive}(?=/))${SEP}`
    : '(?:file://)?/';
  return { all: `${NOT_IN_URL}${start}${names.map(written).join(SEP)}`, flags: drive ? 'gi' : 'g' };
}

/**
 * The text with every path in one of `folders` made relative to it, and the home folder made ~.
 * @param {string} text
 * @param {string[]} folders  full paths: the checkout, and others that hold the same files
 * @param {string} home
 */
export function withoutFolders(text, folders, home) {
  let out = text;
  /** @param {string} folder @param {string} within  what a path in it starts with @param {string} name  the folder itself */
  const replace = (folder, within, name) => {
    const found = pattern(folder);
    if (!found) return;
    out = out
      .replace(new RegExp(`${found.all}${SEP}(?=[\\w.@~-])`, found.flags), within)
      .replace(new RegExp(`${found.all}(?![\\w-]|\\.\\w)`, found.flags), name);
  };
  // The longest first: one can be inside another.
  const all = [...new Set(folders.filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const folder of all) replace(folder, '', "the product's folder");
  replace(home, '~/', '~');
  // Claude Code names its own folders after a path, with a hyphen for each other character.
  for (const folder of [...all, home])
    if (folder.split(/[\\/]+/).filter(Boolean).length > 1)
      out = out.replace(
        new RegExp(`(?<!\\w)${folder.replace(/[^A-Za-z0-9]/g, '-')}(?![A-Za-z0-9])`, 'gi'),
        '~',
      );
  // Whatever else is beside the home folder: its short name on Windows (JANEDO~1), or another user's.
  const beside = pattern((/^[A-Za-z]:/.test(home) ? win32 : posix).dirname(home));
  if (beside)
    out = out.replace(new RegExp(`${beside.all}${SEP}[^\\\\/\\s"'\`<>|:*?]+`, beside.flags), '~');
  return out;
}

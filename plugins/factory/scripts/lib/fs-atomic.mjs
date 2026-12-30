// @ts-check
import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { sleepSync } from './sleep.mjs';

// Windows refuses a rename for a moment while another program (an editor, antivirus, the
// search indexer) has the target open. Those errors are worth retrying; others are not.
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_ATTEMPTS = 20;

/**
 * Replaces the file at `path` with `data` so that a reader sees either the old content or the
 * new content, never a mix. The data goes to a temporary file in the same folder, is flushed
 * to disk, then renamed over `path`. The temporary file is removed if anything fails.
 * @param {string} path
 * @param {string} data
 */
export function writeFileAtomic(path, data) {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    const fd = openSync(tmp, 'wx');
    try {
      writeSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameWithRetry(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * @param {string} from
 * @param {string} to
 */
function renameWithRetry(from, to) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      const code = /** @type {NodeJS.ErrnoException} */ (err).code ?? '';
      if (!TRANSIENT.has(code) || attempt >= RENAME_ATTEMPTS) throw err;
      sleepSync(10 * attempt);
    }
  }
}

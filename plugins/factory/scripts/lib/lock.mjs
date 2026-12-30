// @ts-check
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { sleepSync } from './sleep.mjs';

/** Raised when another process held the lock for longer than the timeout. */
export class LockTimeoutError extends Error {}

// Creating the lock file fails with EEXIST while someone holds it. On Windows a lock file that
// is being deleted can also report EPERM or EACCES for a moment, which means "busy" too.
const HELD = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY']);
// Deleting a file can fail for a moment on Windows while another program has it open.
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);

/**
 * A lock file as read at one moment. `key` tells it apart from any later lock at the same path:
 * it hashes the text (the holder's pid, the time and a random id) with the file's mtime.
 * @typedef {{ text: string, mtimeMs: number, key: string }} LockFile
 */

/**
 * Runs `fn` while holding an exclusive lock file, so that concurrent CLI processes change the
 * ledger one at a time. A lock left behind by a process that crashed is treated as stale and
 * broken: either its process is gone, or it is older than `staleMs` (a ledger write takes
 * milliseconds). Breaking removes only the lock that was judged stale (see breakLock), and a
 * holder removes only its own lock. Throws LockTimeoutError if the lock stays held for
 * `timeoutMs`.
 * @template T
 * @param {string} lockPath
 * @param {() => T} fn
 * @param {{ timeoutMs?: number, staleMs?: number }} [options]
 * @returns {T}
 */
export function withLock(lockPath, fn, { timeoutMs = 10_000, staleMs = 30_000 } = {}) {
  const mine = JSON.stringify({
    pid: process.pid,
    at: new Date().toISOString(),
    id: randomBytes(8).toString('hex'),
  });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let fd;
    try {
      fd = openSync(lockPath, 'wx');
    } catch (err) {
      const code = /** @type {NodeJS.ErrnoException} */ (err).code ?? '';
      if (!HELD.has(code)) throw err;
      const held = readLock(lockPath);
      if (held && isStale(held, staleMs) && breakLock(lockPath, held, staleMs)) continue;
      if (Date.now() >= deadline) {
        throw new LockTimeoutError(`another process held ${lockPath} for over ${timeoutMs} ms`);
      }
      sleepSync(5 + Math.floor(Math.random() * 25));
      continue;
    }
    try {
      try {
        writeSync(fd, mine);
      } finally {
        closeSync(fd);
      }
    } catch (err) {
      remove(lockPath); // without this process's pid in it, nobody could tell it is stale
      throw err;
    }
    try {
      return fn();
    } finally {
      // Still ours, unless it was broken as stale meanwhile and someone else holds it now.
      if (readLock(lockPath)?.text === mine) remove(lockPath);
    }
  }
}

/**
 * Removes the stale lock `held`, and only that lock. By the time a waiter has decided a lock is
 * stale, its holder may have released it and exited, and a new holder may have taken the lock;
 * deleting by path would then delete the new holder's lock and let two processes write at once.
 * So the waiter first creates a marker file named after this exact lock, which only one waiter
 * at a time can do, then removes the lock only if it is still the one judged stale. Nothing else
 * removes that lock meanwhile: its holder is gone, and the other waiters can't create the marker.
 * (A marker left by a waiter that crashed is cleared once it is older than `staleMs`; that
 * clean-up is not race-free, but it needs a crash inside a window of microseconds first.)
 * Exported for tests.
 * @param {string} lockPath
 * @param {LockFile} held
 * @param {number} staleMs
 * @returns {boolean} whether to try taking the lock again straight away
 */
export function breakLock(lockPath, held, staleMs) {
  const marker = `${lockPath}.${held.key}.break`;
  let fd;
  try {
    fd = openSync(marker, 'wx');
  } catch (err) {
    const code = /** @type {NodeJS.ErrnoException} */ (err).code ?? '';
    if (!HELD.has(code)) throw err;
    // Another waiter is breaking this lock. A marker left by one that crashed goes stale too.
    const other = readLock(marker);
    if (other && Date.now() - other.mtimeMs > staleMs) remove(marker);
    return false;
  }
  closeSync(fd);
  try {
    return readLock(lockPath)?.key === held.key ? remove(lockPath) : true;
  } finally {
    remove(marker);
  }
}

/**
 * Removes a lock or marker file, retrying for a moment while Windows refuses because another
 * program (antivirus, a sync or backup tool) has it open. Never throws: by then the ledger may
 * already be written, and a lock left behind is cleared as stale once its process has exited.
 * @param {string} path
 * @returns {boolean} whether it is gone
 */
function remove(path) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      rmSync(path, { force: true });
      return true;
    } catch (err) {
      const code = /** @type {NodeJS.ErrnoException} */ (err).code ?? '';
      if (!BUSY.has(code) || attempt >= 5) return false;
      sleepSync(10 * attempt);
    }
  }
}

/**
 * Reads the text and mtime through one handle, so both come from the same file. Exported for
 * tests.
 * @param {string} path
 * @returns {LockFile | null} null if it is gone, or can't be read right now (mid-delete)
 */
export function readLock(path) {
  let fd;
  try {
    fd = openSync(path, 'r');
  } catch {
    return null;
  }
  try {
    const { mtimeMs } = fstatSync(fd);
    const text = readFileSync(fd, 'utf8');
    const key = createHash('sha256').update(`${mtimeMs}\n${text}`).digest('hex').slice(0, 16);
    return { text, mtimeMs, key };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * @param {LockFile} held
 * @param {number} staleMs
 * @returns {boolean}
 */
function isStale(held, staleMs) {
  if (Date.now() - held.mtimeMs > staleMs) return true;
  try {
    const { pid } = JSON.parse(held.text);
    return Number.isInteger(pid) && !isRunning(pid);
  } catch {
    return false; // the holder hasn't written its pid yet
  }
}

/**
 * @param {number} pid
 * @returns {boolean}
 */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return /** @type {NodeJS.ErrnoException} */ (err).code === 'EPERM';
  }
}

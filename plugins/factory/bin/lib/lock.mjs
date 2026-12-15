// @ts-check
import { closeSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { sleepSync } from './sleep.mjs';

/** Raised when another process held the lock for longer than the timeout. */
export class LockTimeoutError extends Error {}

// Creating the lock file fails with EEXIST while someone holds it. On Windows a lock file that
// is being deleted can also report EPERM or EACCES for a moment, which means "busy" too.
const HELD = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY']);

/**
 * Runs `fn` while holding an exclusive lock file, so that concurrent CLI processes change the
 * ledger one at a time. A lock left behind by a process that crashed is treated as stale and
 * removed: either its process is gone, or it is older than `staleMs` (a ledger write takes
 * milliseconds). Throws LockTimeoutError if the lock stays held for `timeoutMs`.
 * @template T
 * @param {string} lockPath
 * @param {() => T} fn
 * @param {{ timeoutMs?: number, staleMs?: number }} [options]
 * @returns {T}
 */
export function withLock(lockPath, fn, { timeoutMs = 10_000, staleMs = 30_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let fd;
    try {
      fd = openSync(lockPath, 'wx');
    } catch (err) {
      const code = /** @type {NodeJS.ErrnoException} */ (err).code ?? '';
      if (!HELD.has(code)) throw err;
      if (isStale(lockPath, staleMs)) {
        rmSync(lockPath, { force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new LockTimeoutError(`another process held ${lockPath} for over ${timeoutMs} ms`);
      }
      sleepSync(5 + Math.floor(Math.random() * 25));
      continue;
    }
    try {
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      } finally {
        closeSync(fd);
      }
      return fn();
    } finally {
      rmSync(lockPath, { force: true });
    }
  }
}

/**
 * @param {string} lockPath
 * @param {number} staleMs
 * @returns {boolean}
 */
function isStale(lockPath, staleMs) {
  let mtimeMs;
  let text;
  try {
    mtimeMs = statSync(lockPath).mtimeMs;
    text = readFileSync(lockPath, 'utf8');
  } catch {
    return false; // gone already, or mid-delete: just try again
  }
  if (Date.now() - mtimeMs > staleMs) return true;
  try {
    const { pid } = JSON.parse(text);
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

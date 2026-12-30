// @ts-check

const cell = new Int32Array(new SharedArrayBuffer(4));

/**
 * Blocks the current thread for `ms` milliseconds. The factory's CLIs are short synchronous
 * processes, so a blocking wait is simpler than threading promises through every caller.
 * @param {number} ms
 */
export function sleepSync(ms) {
  Atomics.wait(cell, 0, 0, ms);
}

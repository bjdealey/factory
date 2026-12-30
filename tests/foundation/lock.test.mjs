// @ts-check
// The ledger lock: breaking a stale lock must never remove a newer lock that replaced it, or two
// writers run at once and one update is lost (seen in full parallel runs on Windows).
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { breakLock, readLock, withLock } from '../../plugins/factory/scripts/lib/lock.mjs';
import { makeFactoryDir, removeFactoryDirs } from './ledger-helpers.mjs';

after(removeFactoryDirs);

const STALE_MS = 30_000;
const DEAD = JSON.stringify({ pid: 99_999_999, at: '2026-12-16T12:00:00.000Z', id: 'dead' });
const LIVE = JSON.stringify({ pid: process.pid, at: '2026-12-16T12:00:01.000Z', id: 'live' });

/** @returns {{ dir: string, lock: string }} */
function lockDir() {
  const dir = makeFactoryDir();
  return { dir, lock: join(dir, 'ledger.lock') };
}

/**
 * @param {string} path
 * @returns {import('../../plugins/factory/scripts/lib/lock.mjs').LockFile}
 */
function read(path) {
  const held = readLock(path);
  assert.ok(held, `${path} should be readable`);
  return held;
}

describe('breaking a stale lock', () => {
  test('removes the stale lock and leaves no marker', () => {
    const { dir, lock } = lockDir();
    writeFileSync(lock, DEAD);
    assert.equal(breakLock(lock, read(lock), STALE_MS), true);
    assert.deepEqual(readdirSync(dir), []);
  });

  test('leaves a newer lock that replaced the stale one after it was read', () => {
    // A waiter reads a lock whose holder then releases it and exits, and a new holder takes the
    // lock before the waiter acts on what it read.
    const { dir, lock } = lockDir();
    writeFileSync(lock, DEAD);
    const judgedStale = read(lock);
    writeFileSync(lock, LIVE);
    assert.equal(breakLock(lock, judgedStale, STALE_MS), true);
    assert.equal(readFileSync(lock, 'utf8'), LIVE);
    assert.deepEqual(readdirSync(dir), ['ledger.lock']);
  });

  test('leaves the lock alone while another waiter is breaking it', () => {
    const { lock } = lockDir();
    writeFileSync(lock, DEAD);
    const held = read(lock);
    const marker = `${lock}.${held.key}.break`;
    writeFileSync(marker, '');
    assert.equal(breakLock(lock, held, STALE_MS), false);
    assert.equal(readFileSync(lock, 'utf8'), DEAD);
    assert.ok(existsSync(marker));
  });

  test('clears a marker left by a waiter that crashed, once it is stale', () => {
    const { dir, lock } = lockDir();
    writeFileSync(lock, DEAD);
    const held = read(lock);
    const marker = `${lock}.${held.key}.break`;
    writeFileSync(marker, '');
    const old = new Date(Date.now() - 60_000);
    utimesSync(marker, old, old);
    assert.equal(breakLock(lock, held, STALE_MS), false);
    assert.ok(!existsSync(marker));
    assert.equal(breakLock(lock, held, STALE_MS), true);
    assert.deepEqual(readdirSync(dir), []);
  });
});

describe('releasing the lock', () => {
  test('removes its own lock when done', () => {
    const { dir, lock } = lockDir();
    const heldInside = withLock(lock, () => readFileSync(lock, 'utf8'));
    assert.equal(JSON.parse(heldInside).pid, process.pid);
    assert.deepEqual(readdirSync(dir), []);
  });

  test('leaves a lock that someone else holds by then', () => {
    const { lock } = lockDir();
    withLock(lock, () => writeFileSync(lock, LIVE));
    assert.equal(readFileSync(lock, 'utf8'), LIVE);
  });

  test('is fine when its lock was already broken and nobody holds one now', () => {
    const { dir, lock } = lockDir();
    assert.equal(
      withLock(lock, () => {
        rmSync(lock);
        return 'written';
      }),
      'written',
    );
    assert.deepEqual(readdirSync(dir), []);
  });
});

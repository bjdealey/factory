// @ts-check
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { validate } from '../../plugins/factory/scripts/lib/schema.mjs';
import { SCHEMA_PATH } from './ledger-helpers.mjs';

describe('schema.mjs validator', () => {
  test('type, including integer vs number and type lists', () => {
    assert.deepEqual(validate({ type: 'integer' }, 3), []);
    assert.equal(validate({ type: 'integer' }, 3.5).length, 1);
    assert.deepEqual(validate({ type: 'number' }, 3), []);
    assert.deepEqual(validate({ type: ['string', 'null'] }, null), []);
    assert.match(validate({ type: 'object' }, [])[0], /expected object, got array/);
  });

  test('const and enum', () => {
    assert.deepEqual(validate({ const: 1 }, 1), []);
    assert.equal(validate({ const: 1 }, 2).length, 1);
    assert.deepEqual(validate({ enum: ['a', 'b'] }, 'b'), []);
    assert.match(validate({ enum: ['a', 'b'] }, 'c')[0], /must be one of "a", "b"/);
  });

  test('strings: length, pattern and date-time', () => {
    assert.equal(validate({ type: 'string', minLength: 2 }, 'a').length, 1);
    assert.equal(validate({ type: 'string', maxLength: 2 }, 'abc').length, 1);
    assert.deepEqual(validate({ type: 'string', pattern: '^v\\d+$' }, 'v12'), []);
    assert.equal(validate({ type: 'string', pattern: '^v\\d+$' }, 'x12').length, 1);
    assert.deepEqual(validate({ type: 'string', format: 'date-time' }, '2026-12-16T10:00:00Z'), []);
    assert.equal(validate({ type: 'string', format: 'date-time' }, '2026-12-16').length, 1);
    assert.equal(
      validate({ type: 'string', format: 'date-time' }, '2026-13-45T99:00:00Z').length,
      1,
    );
  });

  test('numbers: minimum and maximum', () => {
    assert.equal(validate({ type: 'integer', minimum: 1 }, 0).length, 1);
    assert.equal(validate({ type: 'integer', maximum: 1 }, 2).length, 1);
  });

  test('arrays: items, size and uniqueness, with the failing index in the path', () => {
    const schema = {
      type: 'array',
      minItems: 1,
      maxItems: 2,
      uniqueItems: true,
      items: { type: 'integer' },
    };
    assert.deepEqual(validate(schema, [1, 2]), []);
    assert.equal(validate(schema, []).length, 1);
    assert.equal(validate(schema, [1, 2, 3]).length, 1);
    assert.match(validate(schema, [1, 1])[0], /unique/);
    assert.match(validate(schema, [1, 'x'])[0], /^\/1:/);
  });

  test('objects: required, nested properties and additionalProperties: false', () => {
    const schema = {
      type: 'object',
      additionalProperties: false,
      required: ['a'],
      properties: { a: { type: 'object', properties: { b: { type: 'integer' } } } },
    };
    assert.deepEqual(validate(schema, { a: { b: 1 } }), []);
    assert.match(validate(schema, {})[0], /missing required property "a"/);
    assert.match(validate(schema, { a: {}, z: 1 })[0], /unexpected property "z"/);
    assert.match(validate(schema, { a: { b: 'x' } })[0], /^\/a\/b:/);
  });

  test('local $ref into $defs', () => {
    const schema = {
      $defs: { n: { type: 'integer' } },
      type: 'array',
      items: { $ref: '#/$defs/n' },
    };
    assert.deepEqual(validate(schema, [1]), []);
    assert.equal(validate(schema, ['x']).length, 1);
    assert.throws(() => validate({ $ref: '#/$defs/missing' }, 1), /doesn't resolve/);
  });

  test('fails closed on keywords and formats it does not implement', () => {
    assert.throws(() => validate({ oneOf: [] }, 1), /keyword "oneOf"/);
    assert.throws(() => validate({ type: 'string', format: 'email' }, 'a@b.c'), /format "email"/);
  });

  test('the ledger schema uses only supported keywords', () => {
    const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));
    assert.doesNotThrow(() => validate(schema, {}));
  });
});

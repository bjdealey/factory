// @ts-check
// A small JSON Schema validator for the subset of draft 2020-12 that the factory's own schemas
// use. The plugin has no runtime dependencies, so this stands in for a library such as ajv.
// It fails closed: a keyword it doesn't implement throws, so editing a schema can never
// silently stop a rule from being enforced.

/** @typedef {{ [keyword: string]: any }} Schema */

const ANNOTATIONS = new Set([
  '$schema',
  '$id',
  '$comment',
  '$defs',
  'title',
  'description',
  'examples',
  'default',
]);
const SUPPORTED = new Set([
  '$ref',
  'type',
  'const',
  'enum',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'if',
  'then',
  'else',
]);
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Validates `value` against `schema` and returns one message per problem; an empty list means
 * the value is valid. Throws if the schema uses a keyword this validator doesn't support.
 * @param {Schema} schema
 * @param {unknown} value
 * @returns {string[]}
 */
export function validate(schema, value) {
  /** @type {string[]} */
  const errors = [];
  check(schema, value, '', schema, errors);
  return errors;
}

/**
 * @param {Schema} schema
 * @param {unknown} value
 * @param {string} path JSON Pointer to `value`; '' is the root
 * @param {Schema} root
 * @param {string[]} errors
 */
function check(schema, value, path, root, errors) {
  const at = path || '/';
  for (const keyword of Object.keys(schema)) {
    if (!SUPPORTED.has(keyword) && !ANNOTATIONS.has(keyword)) {
      throw new Error(`schema keyword "${keyword}" at ${at} is not supported by schema.mjs`);
    }
  }
  if (typeof schema.$ref === 'string') {
    check(resolveRef(root, schema.$ref), value, path, root, errors);
  }

  if (schema.if !== undefined) {
    /** @type {string[]} */
    const unmet = [];
    check(schema.if, value, path, root, unmet);
    const branch = unmet.length ? schema.else : schema.then;
    if (branch !== undefined) check(branch, value, path, root, errors);
  } else if (schema.then !== undefined || schema.else !== undefined) {
    throw new Error(`schema at ${at} has "then" or "else" without "if"`);
  }

  const actual = typeOf(value);
  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const matches =
      allowed.includes(actual) || (actual === 'integer' && allowed.includes('number'));
    if (!matches) {
      errors.push(`${at}: expected ${allowed.join(' or ')}, got ${actual}`);
      return;
    }
  }
  if ('const' in schema && !deepEqual(value, schema.const)) {
    errors.push(`${at}: must be ${JSON.stringify(schema.const)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => deepEqual(option, value))) {
    const options = schema.enum.map((option) => JSON.stringify(option)).join(', ');
    errors.push(`${at}: must be one of ${options}, got ${JSON.stringify(value)}`);
  }

  if (typeof value === 'string') checkString(schema, value, at, errors);
  else if (typeof value === 'number') checkNumber(schema, value, at, errors);
  else if (Array.isArray(value)) checkArray(schema, value, path, root, errors);
  else if (actual === 'object') {
    checkObject(schema, /** @type {Record<string, unknown>} */ (value), path, root, errors);
  }
}

/**
 * @param {Schema} schema
 * @param {string} value
 * @param {string} at
 * @param {string[]} errors
 */
function checkString(schema, value, at, errors) {
  if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
    errors.push(`${at}: must be at least ${schema.minLength} characters`);
  }
  if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
    errors.push(`${at}: must be at most ${schema.maxLength} characters`);
  }
  if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern, 'u').test(value)) {
    errors.push(`${at}: ${JSON.stringify(value)} doesn't match ${schema.pattern}`);
  }
  if (
    schema.format === 'date-time' &&
    !(DATE_TIME.test(value) && !Number.isNaN(Date.parse(value)))
  ) {
    errors.push(`${at}: ${JSON.stringify(value)} is not an ISO 8601 date-time`);
  } else if (schema.format !== undefined && schema.format !== 'date-time') {
    throw new Error(`schema format "${schema.format}" at ${at} is not supported by schema.mjs`);
  }
}

/**
 * @param {Schema} schema
 * @param {number} value
 * @param {string} at
 * @param {string[]} errors
 */
function checkNumber(schema, value, at, errors) {
  if (typeof schema.minimum === 'number' && value < schema.minimum) {
    errors.push(`${at}: must be ≥ ${schema.minimum}`);
  }
  if (typeof schema.maximum === 'number' && value > schema.maximum) {
    errors.push(`${at}: must be ≤ ${schema.maximum}`);
  }
}

/**
 * @param {Schema} schema
 * @param {unknown[]} value
 * @param {string} path
 * @param {Schema} root
 * @param {string[]} errors
 */
function checkArray(schema, value, path, root, errors) {
  const at = path || '/';
  if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
    errors.push(`${at}: must have at least ${schema.minItems} item(s)`);
  }
  if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
    errors.push(`${at}: must have at most ${schema.maxItems} items`);
  }
  if (schema.uniqueItems === true) {
    const seen = new Set(value.map((item) => JSON.stringify(item)));
    if (seen.size !== value.length) errors.push(`${at}: items must be unique`);
  }
  if (schema.items && typeof schema.items === 'object') {
    value.forEach((item, index) => check(schema.items, item, `${path}/${index}`, root, errors));
  }
}

/**
 * @param {Schema} schema
 * @param {Record<string, unknown>} value
 * @param {string} path
 * @param {Schema} root
 * @param {string[]} errors
 */
function checkObject(schema, value, path, root, errors) {
  const at = path || '/';
  const properties = schema.properties ?? {};
  for (const key of schema.required ?? []) {
    if (!(key in value)) errors.push(`${at}: missing required property "${key}"`);
  }
  for (const [key, child] of Object.entries(value)) {
    if (key in properties) {
      check(properties[key], child, `${path}/${key}`, root, errors);
    } else if (schema.additionalProperties === false) {
      errors.push(`${at}: unexpected property "${key}"`);
    }
  }
}

/**
 * @param {Schema} root
 * @param {string} ref
 * @returns {Schema}
 */
function resolveRef(root, ref) {
  if (!ref.startsWith('#/')) throw new Error(`only local $ref values are supported, got "${ref}"`);
  /** @type {any} */
  let node = root;
  for (const part of ref.slice(2).split('/')) {
    node = node?.[part.replaceAll('~1', '/').replaceAll('~0', '~')];
  }
  if (!node || typeof node !== 'object') throw new Error(`$ref "${ref}" doesn't resolve`);
  return node;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/**
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) =>
    deepEqual(
      /** @type {Record<string, unknown>} */ (a)[key],
      /** @type {Record<string, unknown>} */ (b)[key],
    ),
  );
}

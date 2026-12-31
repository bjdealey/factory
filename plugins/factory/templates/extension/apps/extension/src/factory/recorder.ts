// The build puts this first in the service worker and in each page of the extension. It keeps what goes
// wrong there, in memory, so that a flow can fail for it: a worker that throws while it starts looks
// healthy from outside. It sends nothing. Don't edit it: the release's evidence rests on it.
const errors: string[] = [];
const MOST = 100;

function keep(text: string): void {
  if (errors.length < MOST) errors.push(text);
}

function say(reason: unknown): string {
  return reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason);
}

/**
 * Chrome catches what a listener or a callback of its own functions throws, so no 'error' event tells of it.
 * This keeps the error and throws it again. One listener always gets the same wrapper, so that removing it works.
 */
type Any = (...args: unknown[]) => unknown;
type Api = Record<string, unknown>;
const wrappers = new WeakMap<Any, Any>();
function wrap(listener: unknown): unknown {
  if (typeof listener !== 'function') return listener;
  const known = wrappers.get(listener as Any);
  if (known) return known;
  const wrapper: Any = function (this: unknown, ...args) {
    try {
      return Reflect.apply(listener, this, args.map(port));
    } catch (error) {
      keep(`uncaught ${say(error)}`);
      throw error;
    }
  };
  wrappers.set(listener as Any, wrapper);
  return wrapper;
}

/** A Port has events of its own. One comes from connect(), or to a listener for onConnect. */
const ports = new WeakSet<object>();
function port(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || ports.has(value)) return value;
  if (!('postMessage' in value && 'onMessage' in value && 'onDisconnect' in value)) return value;
  ports.add(value);
  watch(value.onMessage as Api, 0);
  watch(value.onDisconnect as Api, 0);
  return value;
}

/** Wraps the functions that every function in Chrome's API is given. */
function watch(api: Api, depth: number): void {
  for (const name in api) {
    try {
      const value = api[name];
      if (typeof value === 'function') {
        const call = value as Any;
        api[name] = (...args: unknown[]) => port(Reflect.apply(call, api, args.map(wrap)));
      } else if (typeof value === 'object' && value !== null && depth > 0) {
        watch(value as Api, depth - 1);
      }
    } catch {
      // One that can't be read or replaced stays as it is.
    }
  }
}
// chrome.storage.local.onChanged.addListener is the deepest.
watch(chrome as unknown as Api, 3);

Object.defineProperty(globalThis, '__factoryErrors', { value: errors });
globalThis.addEventListener('error', (event) => {
  keep(`uncaught ${event.error ? say(event.error) : event.message}`);
});
globalThis.addEventListener('unhandledrejection', (event) => {
  keep(`unhandled rejection: ${say(event.reason)}`);
});
globalThis.addEventListener('securitypolicyviolation', (event) => {
  keep(`the policy stopped ${event.blockedURI} (${event.effectiveDirective})`);
});

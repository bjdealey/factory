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
const wrappers = new WeakMap<Any, Any>();
function wrap(listener: unknown): unknown {
  if (typeof listener !== 'function') return listener;
  const known = wrappers.get(listener as Any);
  if (known) return known;
  const wrapper: Any = function (this: unknown, ...args) {
    try {
      return Reflect.apply(listener, this, args);
    } catch (error) {
      keep(`uncaught ${say(error)}`);
      throw error;
    }
  };
  wrappers.set(listener as Any, wrapper);
  return wrapper;
}

/** Wraps the functions that every function in Chrome's API is given. */
function watch(api: Record<string, unknown>, depth: number): void {
  for (const name in api) {
    try {
      const value = api[name];
      if (typeof value === 'function') {
        const call = value as Any;
        api[name] = (...args: unknown[]) => Reflect.apply(call, api, args.map(wrap));
      } else if (typeof value === 'object' && value !== null && depth > 0) {
        watch(value as Record<string, unknown>, depth - 1);
      }
    } catch {
      // One that can't be read or replaced stays as it is.
    }
  }
}
// chrome.storage.local.onChanged.addListener is the deepest.
watch(chrome as unknown as Record<string, unknown>, 3);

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

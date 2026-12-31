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

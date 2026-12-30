// What the preview reads from the app (.github/workflows/mobile-preview.yml): the commit it was
// built from, and the type of each uncaught error. Never a message or a stack: the log of a public
// repo's workflow is public, and those can hold a user's data.
//
// The factory's own file: a pull request can't change it, because Verify rests on what it logs.

/** An error's type, or a plain word when the name isn't one. */
export function errorType(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error;
  return /^[A-Za-z][A-Za-z0-9_]{0,59}$/.test(name) ? name : 'Error';
}

function logError(error: unknown): void {
  console.log(`factory:error ${JSON.stringify({ type: errorType(error) })}`);
}

/**
 * Starts reporting, in a preview build only: it is the one that has its commit built in. Call it
 * after initSentry: it passes thrown errors on to Sentry, but takes its place for promises that
 * nobody handled, which Sentry then doesn't see from a preview.
 */
export function startReport(sha: string | undefined = process.env.EXPO_PUBLIC_FACTORY_SHA): void {
  if (!sha) return;
  const previous = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error: unknown, isFatal?: boolean) => {
    logError(error);
    previous(error, isFatal);
  });
  const { HermesInternal } = globalThis as {
    HermesInternal?: {
      enablePromiseRejectionTracker?: (options: {
        allRejections: boolean;
        onUnhandled: (id: number, error: unknown) => void;
      }) => void;
    };
  };
  HermesInternal?.enablePromiseRejectionTracker?.({
    allRejections: true,
    onUnhandled: (_id, error) => logError(error),
  });
  console.log(`factory:app ${JSON.stringify({ sha })}`);
}

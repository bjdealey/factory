/** What the extension keeps in the browser. A later version must still read what this one saved. */
export interface Settings {
  showTitle: boolean;
}

export const defaults: Settings = { showTitle: true };

/** The settings in what was stored, whatever that is: another version, or nothing, may have been there. */
export function parseSettings(stored: unknown): Settings {
  const found = typeof stored === 'object' && stored !== null ? stored : {};
  return {
    showTitle:
      'showTitle' in found && typeof found.showTitle === 'boolean'
        ? found.showTitle
        : defaults.showTitle,
  };
}

export async function readSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get('settings');
  return parseSettings(settings);
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ settings });
}

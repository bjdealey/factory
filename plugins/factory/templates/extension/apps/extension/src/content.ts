import { showBadge } from './badge.ts';
import { parseSettings, readSettings } from './stored.ts';

// Runs on the sites in .factory/product.json, inside the page. It makes no network call: the browser
// doesn't limit where one from here could go, so it would ask the worker, with a message.
async function start(): Promise<void> {
  const { showTitle } = await readSettings();
  showBadge(document, showTitle);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) {
      showBadge(document, parseSettings(changes.settings.newValue).showTitle);
    }
  });
}

void start();

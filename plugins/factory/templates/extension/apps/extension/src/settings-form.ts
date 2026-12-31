import { readSettings, saveSettings } from './stored.ts';

/** Fills the settings page in, and saves each change. */
export async function setUp(page: Document): Promise<void> {
  const box = page.querySelector<HTMLInputElement>('#show-title');
  const status = page.querySelector('#status');
  if (!box || !status) throw new Error('settings.html has no #show-title or no #status');

  box.checked = (await readSettings()).showTitle;
  box.addEventListener('change', async () => {
    const showTitle = box.checked;
    status.textContent = '';
    try {
      await saveSettings({ showTitle });
      status.textContent = 'Saved.';
    } catch {
      // Nothing reports errors for the user, so the page says it.
      box.checked = !showTitle;
      status.textContent = "That couldn't be saved. Try again.";
    }
  });
}

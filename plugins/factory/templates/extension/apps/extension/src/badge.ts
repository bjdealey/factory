import { productName } from '@{{name}}/shared';

const ID = 'extension-title';

/** Shows or removes the product's title on a page. */
export function showBadge(page: Document, visible: boolean): void {
  const shown = page.getElementById(ID);
  if (!visible) {
    shown?.remove();
    return;
  }
  if (shown) return;
  // A shadow root keeps the site's styles out of the badge, and the badge's out of the site.
  const host = page.createElement('aside');
  host.id = ID;
  host.setAttribute('aria-label', productName);
  host.style.cssText = 'position: fixed; right: 1rem; bottom: 1rem; z-index: 2147483647;';
  const text = page.createElement('p');
  text.textContent = productName;
  text.style.cssText =
    'margin: 0; padding: 0.5rem 0.75rem; border-radius: 0.375rem; background: #1f2937; color: #ffffff;' +
    'font: 0.875rem/1.4 system-ui, sans-serif;';
  host.attachShadow({ mode: 'open' }).append(text);
  page.body.append(host);
}

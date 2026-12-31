import { readFileSync } from 'node:fs';

const settings = JSON.parse(
  readFileSync(new URL('../../../.factory/product.json', import.meta.url), 'utf8'),
);

/** An address on the first site that the extension runs on: `https://*.example.com/shop/*` gives `https://example.com/shop/`. */
export const address: string = settings.extension.sites[0]
  .replace('//*.', '//')
  .replaceAll('*', '');

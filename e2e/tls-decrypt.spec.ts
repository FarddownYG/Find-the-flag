import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';

// TLS session decryptor through the real UI: drop a pcap, the built-in test-key
// library decrypts the RSA session with zero configuration and the flag appears.

const sample = (name: string) =>
  fileURLToPath(new URL(`../public/samples/${name}`, import.meta.url));
const out = (page: Page) => page.locator('.pane-out');

test('dropping a TLS pcap decrypts it via the key library and shows the flag', async ({ page }) => {
  await page.goto('./#/tool/tls-decrypt');
  await page.locator('.input-box input[type=file]').setInputFiles(sample('tls-rsa-library.pcap'));
  await expect(out(page)).toContainText('TLS_RSA_WITH_AES_128_CBC_SHA');
  await expect(out(page)).toContainText('FTF{known_key_from_library}');
});

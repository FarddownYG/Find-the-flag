import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// WPA handshake and NTLM hash extractors through the real UI.

const sample = (name: string) =>
  fileURLToPath(new URL(`../public/samples/${name}`, import.meta.url));

test('a Wi-Fi capture gives the hashcat 22000 handshake line', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./#/tool/wpa-handshake');
  await page.locator('input[type=file]').setInputFiles(sample('wpa-handshake.pcap'));
  await page.locator('.btn-run').click();
  const out = page.locator('.pane-out');
  await expect(out).toContainText('WPA*02*');
  await expect(out).toContainText('ftflab');
  await expect(out).toContainText('M1 M2 M3 M4');
  expect(errors).toEqual([]);
});

test('an SMB capture gives the NetNTLMv2 hashcat line', async ({ page }) => {
  await page.goto('./#/tool/ntlm-hashes');
  await page.locator('input[type=file]').setInputFiles(sample('ntlm-smb.pcap'));
  await page.locator('.btn-run').click();
  const out = page.locator('.pane-out');
  await expect(out).toContainText('jdoe::CORP:');
  await expect(out).toContainText('NetNTLMv2');
});

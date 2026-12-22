import { expect, test } from '@playwright/test';

// MAC/OUI vendor lookup (offline table loaded on demand) and the Wireshark filter helper, driven
// through the real UI.

test('MAC lookup resolves a vendor from the offline registry', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./#/tool/oui-lookup');
  await page.locator('.input-text').fill('00:00:0c:12:34:56');
  await expect(page.locator('.pane-out')).toContainText('Cisco');
  expect(errors).toEqual([]);
});

test('MAC lookup reads several addresses and flags the broadcast', async ({ page }) => {
  await page.goto('./#/tool/oui-lookup');
  await page.locator('.input-text').fill('00:00:0c:00:00:01\nff:ff:ff:ff:ff:ff\n08:00:27:ab:cd:ef');
  const out = page.locator('.pane-out');
  await expect(out).toContainText('Cisco');
  await expect(out).toContainText('Broadcast');
  await expect(out).toContainText('Cadmus');
});

test('Wireshark helper builds a display filter from BPF clauses', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./#/tool/wireshark-filter');
  await page.locator('.input-text').fill('tcp port 80\nhost 10.0.0.1');
  await expect(page.locator('.pane-out')).toContainText('tcp.port == 80 && ip.addr == 10.0.0.1');
  expect(errors).toEqual([]);
});

test('Wireshark helper explains a filter and catches the ip.addr != trap', async ({ page }) => {
  await page.goto('./#/tool/wireshark-filter');
  await page.locator('.options').getByRole('button', { name: 'Explain', exact: true }).click();
  await page.locator('.input-text').fill('ip.addr != 10.0.0.1');
  const out = page.locator('.pane-out');
  await expect(out).toContainText('IPv4 address');
  await expect(out.locator('.note-warn')).toContainText('Wireshark 3.6');
});

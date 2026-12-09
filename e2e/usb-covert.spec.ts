import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// USB HID decoder and covert-channel finder through the real UI.

const sample = (name: string) =>
  fileURLToPath(new URL(`../public/samples/${name}`, import.meta.url));

test('a usbmon keyboard capture gives the typed text', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./#/tool/usb-hid');
  await page.locator('input[type=file]').setInputFiles(sample('usb-keyboard.pcap'));
  await page.locator('.btn-run').click();
  await expect(page.locator('.pane-out')).toContainText('ftf_usb{k3yb0ard_typed}');
  expect(errors).toEqual([]);
});

test('USB: a mouse capture draws the path', async ({ page }) => {
  await page.goto('./#/tool/usb-hid');
  await page.locator('input[type=file]').setInputFiles(sample('usb-mouse.pcap'));
  await page.locator('.btn-run').click();
  const out = page.locator('.pane-out');
  await expect(out).toContainText('Drawn with the button held');
  await expect(out).toContainText('1 clicks');
});

test('USB: pasted leftover data lines', async ({ page }) => {
  await page.goto('./#/tool/usb-hid');
  await page
    .locator('.input-text')
    .fill(
      '00:00:09:00:00:00:00:00\n00:00:00:00:00:00:00:00\n00:00:17:00:00:00:00:00\n00:00:00:00:00:00:00:00',
    );
  await page.locator('.btn-run').click();
  await expect(page.locator('.pane-out')).toContainText('2 key presses');
});

test('covert channels: the three hidden flags of the sample capture', async ({ page }) => {
  await page.goto('./#/tool/covert-channels');
  await page.locator('input[type=file]').setInputFiles(sample('covert-headers.pcap'));
  await page.locator('.btn-run').click();
  const out = page.locator('.pane-out');
  await expect(out).toContainText('Flag ftf{ip_id_covert}');
  await expect(out).toContainText('Flag ftf{ttl_bits}');
  await expect(out).toContainText('Flag ftf{t1m1ng}');
  await expect(out).toContainText('7000, 8000, 9000, 22');
});

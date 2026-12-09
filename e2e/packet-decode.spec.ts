import { expect, test } from '@playwright/test';

// Packet / frame decoder through the real UI: home triage, direct page, dump formats.

const SYN =
  '00 1a 2b 3c 4d 5e 00 11 22 33 44 55 08 00 45 00 00 3c 1c 46 40 00 40 06 26 e9 c0 a8 01 0a 5d b8 d8 22 c8 22 00 50 a1 b2 c3 d4 00 00 00 00 a0 02 fa f0 e5 38 00 00 02 04 05 b4 04 02 08 0a 00 0f 42 40 00 00 00 00 01 03 03 07';

test('pasting a frame on the home page suggests the packet decoder', async ({ page }) => {
  await page.goto('./');
  await page.locator('.triage-input').fill(SYN);
  const guess = page.locator('.guess', { hasText: 'Packet / frame decoder' });
  await expect(guess).toBeVisible();
  // Base64 and Hex also accept any hex text: the checksum-validated frame must rank first.
  await expect(page.locator('.guess .guess-name').first()).toHaveText('Packet / frame decoder');
  await guess.click();
  await expect(page).toHaveURL(/#\/tool\/packet-decode/);
  const out = page.locator('.pane-out');
  await expect(out).toContainText('Ethernet II → IPv4 → TCP');
  await expect(out).toContainText('192.168.1.10:51234 → 93.184.216.34:80 [SYN]');
  await expect(out).toContainText('0x26e9 (correct)');
});

test('ordinary hex still offers the Hex tool first', async ({ page }) => {
  await page.goto('./');
  await page
    .locator('.triage-input')
    .fill('666c61677b6865787d666c61677b6865787d666c61677b6865787d');
  await expect(page.locator('.guess .guess-name').first()).toHaveText('Hex');
  await expect(page.locator('.guess', { hasText: 'Packet / frame decoder' })).toHaveCount(0);
});

test('direct page: an xxd dump whose ASCII column looks like hex, and a bad checksum warning', async ({
  page,
}) => {
  await page.goto('./#/tool/packet-decode');
  const dump =
    '00000000: 4500 0073 0000 4000 4011 b861 c0a8 0001  E..s..@.@..a....\n' +
    '00000010: c0a8 00c7                                dead beef';
  await page.locator('.input-text').fill(dump);
  const out = page.locator('.pane-out');
  await expect(out).toContainText('192.168.0.199');
  await expect(out).toContainText('0xb861 (correct)');
  await page.locator('.input-text').fill(SYN.replace('26 e9', '26 e8'));
  await expect(out.locator('.note-warn').first()).toContainText('checksum is wrong');
});

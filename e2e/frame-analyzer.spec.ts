import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { FX } from '../src/tools/forensics/_frame-fixtures';

// Frame analyzer through the real UI: home triage with masked frames, direct page, pcap file.

test('masked frames pasted on the home page open the frame analyzer and give the flag', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./');
  await page.locator('.triage-input').fill(FX.vlan.text);
  const guess = page.locator('.guess', { hasText: 'Frame analyzer' });
  await expect(guess).toBeVisible();
  await expect(page.locator('.guess .guess-name').first()).toContainText('Frame analyzer');
  await guess.click();
  await expect(page).toHaveURL(/#\/tool\/frame-analyzer/);
  const out = page.locator('.pane-out');
  await expect(out).toContainText(FX.vlan.flag);
  await expect(out).toContainText('matches: reply Type = 129');
  await expect(out).toContainText('INGRESS / EGRESS');
  expect(errors).toEqual([]);
});

test('direct page: an altered checksum is flagged, malformed hex gives a clear error', async ({
  page,
}) => {
  await page.goto('./#/tool/frame-analyzer');
  await page.locator('.input-text').fill(FX.altered.text);
  await page.locator('.btn-run').click();
  const out = page.locator('.pane-out');
  await expect(out).toContainText('ICMP is ALTERED');
  await expect(out).toContainText(`0x${FX.altered.expected.toString(16).padStart(4, '0')}`);
  await page.locator('.input-text').fill('00 11 zz 33');
  await page.locator('.btn-run').click();
  await expect(out).toContainText('Not hex: unexpected character "z"');
});

test('a pcap file is read frame by frame', async ({ page }) => {
  await page.goto('./#/tool/frame-analyzer');
  await page
    .locator('input[type=file]')
    .setInputFiles(
      fileURLToPath(new URL('../public/samples/frames-vlan-icmpv6.pcap', import.meta.url)),
    );
  await page.locator('.btn-run').click();
  const out = page.locator('.pane-out');
  await expect(out).toContainText('Checksum delta test');
  await expect(out).toContainText('0x0100');
  await expect(out).not.toContainText('ALTERED');
});

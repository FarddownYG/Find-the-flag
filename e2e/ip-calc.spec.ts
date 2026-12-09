import { expect, test } from '@playwright/test';

test('an IP with a prefix pasted on the home page opens the subnet calculator', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./');
  await page.getByLabel('Paste data to identify').fill('192.168.1.10/24');
  const guess = page.locator('.guess', { hasText: 'IP / subnet calculator' });
  await expect(guess).toBeVisible();
  await guess.click();
  await expect(page).toHaveURL(/#\/tool\/ip-calc/);
  const out = page.locator('.pane-out');
  await expect(out).toContainText('192.168.1.255');
  await expect(out).toContainText('192.168.1.0/24');
  await expect(out).toContainText('255.255.255.0');
  await expect(out).toContainText('10.1.168.192.in-addr.arpa');
  expect(errors).toEqual([]);
});

test('an IPv6 address pasted on the home page is recognised', async ({ page }) => {
  await page.goto('./');
  await page.getByLabel('Paste data to identify').fill('2001:db8:0:0:0:0:0:1/64');
  const guess = page.locator('.guess', { hasText: 'IP / subnet calculator' });
  await expect(guess).toBeVisible();
  await guess.click();
  await expect(page.locator('.pane-out')).toContainText('2001:db8::1');
});

test('a MAC address and a time are not taken for IP addresses', async ({ page }) => {
  await page.goto('./');
  const box = page.getByLabel('Paste data to identify');
  for (const s of ['aa:bb:cc:dd:ee:ff', '10:30:00', '1.2.3']) {
    await box.fill(s);
    await expect(page.locator('.guess', { hasText: 'IP / subnet calculator' })).toHaveCount(0);
  }
});

test('directly: one address per line, a netmask and an integer', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./#/tool/ip-calc');
  await page.locator('.input-text').fill('10.0.0.1 255.255.0.0\n3232235786');
  const out = page.locator('.pane-out');
  await expect(out).toContainText('10.0.0.0/16');
  await expect(out).toContainText('192.168.1.10');
  await page.locator('.input-text').fill('10.0.0.1 255.0.255.0');
  await expect(out.locator('.note-error')).toContainText('not contiguous');
  expect(errors).toEqual([]);
});

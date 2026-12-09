import { expect, test } from '@playwright/test';

// The programmer calculator through the real UI: the home box offers it for a hex subtraction and
// for a lone 0x literal, and the page shows the decimal rewriting that answers "what is 0x0af0 - 0x09f0".

test('home triage: a hex subtraction opens the calculator with the answer', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./');
  await page.getByLabel('Paste data to identify').fill('0x0af0 − 0x09f0 = ?');
  const guess = page.locator('.guess', { hasText: 'Programmer calculator' });
  await expect(guess).toBeVisible();
  await guess.click();
  await expect(page).toHaveURL(/#\/tool\/prog-calc/);
  const out = page.locator('.pane-out');
  await expect(out).toContainText('2800 - 2544 = 256');
  await expect(out).toContainText('0x100');
  expect(errors).toEqual([]);
});

test('home triage: a lone 0x literal is offered for conversion', async ({ page }) => {
  await page.goto('./');
  await page.getByLabel('Paste data to identify').fill('0x0af0');
  const guess = page.locator('.guess', { hasText: 'Programmer calculator' });
  await expect(guess).toBeVisible();
  await guess.click();
  await expect(page.locator('.pane-out')).toContainText('2800');
});

test('home triage: dates, times and phone numbers are not calculations', async ({ page }) => {
  await page.goto('./');
  for (const s of ['2024-12-09', '10:30', '06 12 34 56 78']) {
    await page.getByLabel('Paste data to identify').fill(s);
    await page.waitForTimeout(300);
    await expect(page.locator('.guess', { hasText: 'Programmer calculator' })).toHaveCount(0);
  }
});

test('direct: width, signedness and bare-hex options', async ({ page }) => {
  await page.goto('./#/tool/prog-calc');
  const out = page.locator('.pane-out');
  await page.locator('.input-text').fill('0xffffffff + 1');
  await page.locator('#opt-prog-calc-width').selectOption('32');
  await page.locator('.options').getByRole('button', { name: 'Unsigned', exact: true }).click();
  await expect(out).toContainText('Decimal: 0');
  await page.locator('#opt-prog-calc-width').selectOption('unbounded');
  await page.locator('.input-text').fill('af0 - 9f0');
  await expect(out.locator('.note-error')).toContainText('af0');
  await page.locator('.options').getByRole('button', { name: 'Hex', exact: true }).click();
  await expect(out).toContainText('2800 - 2544 = 256');
  await page.locator('.input-text').fill('1 / 0');
  await expect(out.locator('.note-error')).toContainText('Division by zero');
});

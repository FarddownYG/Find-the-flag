import { expect, test } from '@playwright/test';

// The shell around the tools, used the way a visitor does: with the keyboard, on a phone, going
// back and forth between pages. Expected values are what a person must see, not internal state.

const B64 = 'aGVsbG8gd29ybGQgZnJvbSBob21l'; // printf 'hello world from home' | base64

test('the skip link stays on the page and moves the focus to it', async ({ page }) => {
  await page.goto('./#/tool/base64');
  await expect(page.locator('main h1')).toHaveText('Base64');
  await page.keyboard.press('Tab');
  await expect(page.locator('.skip')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
  await expect(page).toHaveURL(/#\/tool\/base64$/);
  await expect(page.locator('main h1')).toHaveText('Base64');
});

test('a link followed with the keyboard puts the focus on the new page', async ({ page }) => {
  await page.goto('./#/tool/base64');
  await page.locator('.toollist a', { hasText: /^Base32$/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('main h1')).toHaveText('Base32');
  await expect(page.locator('main')).toBeFocused();
});

test('a new page starts at its top, and the tool list stays where it was', async ({ page }) => {
  await page.goto('./#/resources');
  await expect(page.locator('.res-card').first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 1500));
  await page.evaluate(() => (location.hash = '#/cracking'));
  await expect(page.locator('main h1')).toHaveText('Password cracking');
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  await page.locator('.navsec > summary', { hasText: 'Decode and convert' }).click();
  const link = page.locator('.toollist a', { hasText: 'Text transforms' });
  await link.scrollIntoViewIfNeeded();
  const before = await page.locator('.sidebar').evaluate((e) => e.scrollTop);
  expect(before).toBeGreaterThan(100);
  await link.click();
  await expect(page.locator('main h1')).toHaveText('Text transforms');
  expect(await page.locator('.sidebar').evaluate((e) => e.scrollTop)).toBe(before);
});

test('what was pasted on the home page survives a visit to a tool and a change of language', async ({
  page,
}) => {
  await page.goto('./');
  const box = page.locator('.triage-input');
  await box.fill(B64);
  await page.locator('.guess').first().click();
  await expect(page.locator('main h1')).toHaveText('Base64');
  await page.goBack();
  await expect(box).toHaveValue(B64);
  await expect(page.locator('.guess').first()).toContainText('Base64');

  await page.locator('#lang-side').focus();
  await page.selectOption('#lang-side', 'fr');
  await expect(page.locator('main h1')).toHaveText('Qu’as-tu trouvé ?');
  await expect(box).toHaveValue(B64);
  await expect(page.locator('#lang-side')).toBeFocused();

  await page.getByRole('button', { name: 'Effacer' }).click();
  await expect(box).toHaveValue('');
  await expect(page.locator('.guess')).toHaveCount(0);
});

test('an address with no page says so; the case of a tool name does not matter', async ({
  page,
}) => {
  await page.goto('./#/tool/does-not-exist');
  await expect(page.locator('main .note-warn')).toContainText('#/tool/does-not-exist');
  await expect(page.locator('main h1')).toHaveText('What did you find?');
  await page.evaluate(() => (location.hash = '#/tool/Base64'));
  await expect(page.locator('main h1')).toHaveText('Base64');
  await page.evaluate(() => (location.hash = '#/'));
  await expect(page.locator('main h1')).toHaveText('What did you find?');
  await expect(page.locator('main .note-warn')).toHaveCount(0);
});

test('copying twice in a row gives the button its label back', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('./#/tool/base64');
  await page.locator('.input-text').fill('ZmxhZ3t0d2ljZX0='); // flag{twice}
  const chip = page.locator('.flag-chip');
  await expect(chip).toHaveText('flag{twice}');
  await chip.click();
  await expect(chip).toHaveText('Copied');
  await chip.click();
  await expect(chip).toHaveText('flag{twice}');
});

test('Copy in the hex view copies hex, not binary decoded as text', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('./#/tool/base64');
  await page.locator('.input-text').fill('/wCA/g=='); // bytes ff 00 80 fe
  await expect(page.locator('.out-bytes .hex')).toContainText('ff 00 80 fe');
  await page.locator('.out-bytes').getByRole('button', { name: 'Copy' }).click();
  await expect(page.locator('.out-bytes').getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('ff 00 80 fe');
});

test('a flag format that is not a valid expression is refused out loud', async ({ page }) => {
  await page.goto('./');
  await page.locator('.settings summary').click();
  const input = page.locator('.flag-pattern');
  await input.fill('RM{([');
  await input.press('Tab');
  await expect(page.locator('.flag-pattern-error')).toBeVisible();
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await input.fill('RM_[0-9]+');
  await input.press('Tab');
  await expect(page.locator('.flag-pattern-error')).toBeHidden();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the open menu shows the search box, and closes', async ({ page }) => {
    await page.goto('./#/tool/base64');
    const menu = page.locator('.menu-btn');
    await menu.tap();
    // Nothing covers the box: the element drawn at its centre is the box itself.
    const top = await page.locator('.search').evaluate((e) => {
      const r = e.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === e;
    });
    expect(top).toBe(true);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.sidebar')).toBeHidden();
    // Choosing the tool already on screen closes it too.
    await menu.tap();
    await page.locator('.toollist a[aria-current="page"]').tap();
    await expect(page.locator('.sidebar')).toBeHidden();
  });

  test('a table with a long first column still shows the next one', async ({ page }) => {
    await page.goto('./#/cracking');
    const table = page.locator('.crk-table-wrap').nth(2);
    await table.scrollIntoViewIfNeeded();
    const cut = await table.evaluate((wrap) => {
      const second = wrap.querySelector('tbody td:nth-child(2)')!.getBoundingClientRect();
      return second.right - wrap.getBoundingClientRect().right;
    });
    expect(cut).toBeLessThanOrEqual(0);
  });
});

test('an option hint opens from the keyboard and closes with Escape', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./#/tool/request-forge');
  const hint = page.locator('.opt-hint').first();
  const tip = page.locator('.opt-tip').first();
  await expect(tip).toBeHidden();
  await hint.focus();
  await page.keyboard.press('Enter');
  await expect(tip).toBeVisible();
  await expect(tip).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
  await hint.click();
  await expect(tip).toBeVisible();
  await hint.click();
  await expect(tip).toBeHidden();
});

test('typing then leaving the page at once does not disturb the next tool', async ({ page }) => {
  await page.goto('./#/tool/base64');
  await page.locator('.input-text').fill('Zmxhz');
  await page.evaluate(() => (location.hash = '#/tool/rsa'));
  await page.locator('.examples button').first().click();
  await expect(page.locator('.pane-out .out-stack')).not.toBeEmpty();
  await expect(page.locator('.pane-out .out-stack .analysing')).toHaveCount(0, { timeout: 15_000 });
});

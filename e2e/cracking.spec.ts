import { expect, test } from '@playwright/test';

test.describe('cracking directory', () => {
  test('lists the password-recovery tools and links to them', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('./#/cracking');

    await expect(page.locator('.crk-title')).toBeVisible();
    // The four workflow steps.
    await expect(page.locator('.crk-steps li')).toHaveCount(4);
    // Every group renders a table with rows.
    const rows = page.locator('.crk-row');
    expect(await rows.count()).toBeGreaterThan(10);

    // The heavy crackers are present and link into the tool.
    const kerb = page.locator('.crk-tool a[href="#/tool/kerberos-extract"]');
    await expect(kerb).toBeVisible();
    await kerb.click();
    await expect(page).toHaveURL(/#\/tool\/kerberos-extract$/);

    expect(errors).toEqual([]);
  });

  test('is reachable from the sidebar link', async ({ page }) => {
    await page.goto('./');
    await page.locator('.sidebar .side-link[href="#/cracking"]').click();
    await expect(page).toHaveURL(/#\/cracking$/);
    await expect(page.locator('.crk-title')).toBeVisible();
  });
});

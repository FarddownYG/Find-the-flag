import { expect, test } from '@playwright/test';

// The generic interactive table (src/ui/outputs.ts): sort by clicking a header, a /regex/ search,
// the "X of N" count and Reset. Frequency's letter table is a stable 26-row table to drive them.

test('a table sorts by header, filters by regex, counts and resets', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./#/tool/frequency');
  await page
    .locator('.examples')
    .getByRole('button', { name: 'Plain English', exact: true })
    .click();

  const sect = page.locator('.pane-out section.out-table').first();
  const rows = sect.locator('tbody tr');
  await expect(rows).toHaveCount(26);

  // Default order is by count, most frequent first: English text starts with E.
  const firstLetter = () => rows.first().locator('td').first().innerText();
  expect((await firstLetter()).trim().toLowerCase()).toBe('e');

  // Click the Count header: ascending puts the smallest count first, so the top letter changes.
  const countHeader = sect.locator('th', { hasText: 'Count' }).locator('.th-btn');
  await countHeader.click();
  await expect(sect.locator('th', { hasText: 'Count' })).toHaveAttribute('aria-sort', 'ascending');
  expect((await firstLetter()).trim().toLowerCase()).not.toBe('e');
  // Second click: descending — E (most frequent) is back on top.
  await countHeader.click();
  await expect(sect.locator('th', { hasText: 'Count' })).toHaveAttribute('aria-sort', 'descending');
  expect((await firstLetter()).trim().toLowerCase()).toBe('e');

  // A /regex/ search keeps only vowels; the count becomes "X of 26".
  const search = sect.locator('.out-filter');
  await search.fill('/^[aeiou]\\b/i');
  await expect(rows).toHaveCount(5);
  await expect(sect.locator('.out-meta')).toContainText('of 26');

  // Reset clears the filter and the sort.
  await sect.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(rows).toHaveCount(26);
  await expect(sect.locator('th', { hasText: 'Count' })).toHaveAttribute('aria-sort', 'none');
  expect((await firstLetter()).trim().toLowerCase()).toBe('e');

  expect(errors).toEqual([]);
});

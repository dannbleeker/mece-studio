import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { resetApp } from './helpers';

test('Presentation mode opens from the menu and exits on Escape', async ({ page }) => {
  await resetApp(page);
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('button', { name: 'Present' }).click();

  await expect(page.getByText('MECE Studio · Presentation')).toBeVisible();
  await expect(page.getByText(/^\d+ \/ \d+$/)).toBeVisible(); // step counter

  await page.keyboard.press('Escape');
  await expect(page.getByText('MECE Studio · Presentation')).toBeHidden();
});

test('Print preview opens from the menu and closes', async ({ page }) => {
  await resetApp(page);
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('button', { name: 'Print…' }).click();

  await expect(page.getByText('Print preview')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByText('Print preview')).toBeHidden();
});

test('A tree longer than a page prints over several pages', async ({ page }) => {
  await resetApp(page);
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('button', { name: 'Quick add issues…' }).click();
  await page
    .getByLabel('Issues to add, one per line')
    .fill(Array.from({ length: 80 }, (_, i) => `Issue ${i}`).join('\n'));
  await page.keyboard.press('Control+Enter');
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('button', { name: 'Print…' }).click();
  await expect(page.getByText('Print preview')).toBeVisible();

  const pdf = await PDFDocument.load(await page.pdf({ format: 'A4' }));
  expect(pdf.getPageCount()).toBeGreaterThan(1);
});

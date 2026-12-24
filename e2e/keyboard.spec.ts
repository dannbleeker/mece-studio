import { expect, type Page, test } from '@playwright/test';
import { activeDoc, resetApp } from './helpers';

// The editor's shortcuts listen on the window, so they hear keys meant for
// something else: a focused button, a dialog, a node that isn't the selected one.

const node = (page: Page, text: string) => page.locator('.react-flow__node', { hasText: text });

/** Root with two children, Revenue and Costs, Costs selected. */
async function twoSiblings(page: Page) {
  await resetApp(page);
  await page.locator('.react-flow__node').first().click();
  await page.keyboard.press('Tab');
  await page.locator('.react-flow__node textarea').fill('Revenue');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Shift+Enter');
  await page.locator('.react-flow__node textarea').fill('Costs');
  await page.keyboard.press('Enter');
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
}

test('Delete behind an open dialog leaves the tree alone', async ({ page }) => {
  await twoSiblings(page);
  await node(page, 'Costs').click();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Escape');
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
});

test('Enter on a focused button presses the button', async ({ page }) => {
  await twoSiblings(page);
  await node(page, 'Costs').click();
  await page.getByRole('button', { name: 'parked', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.react-flow__node textarea')).toHaveCount(0);
  const doc = await activeDoc(page);
  // biome-ignore lint/suspicious/noExplicitAny: test-only structural read
  const costs = Object.values(doc.nodes).find((n: any) => n.label === 'Costs') as any;
  expect(costs.status).toBe('parked');
});

test('arrows move the selection and focus, never the boxes', async ({ page }) => {
  await twoSiblings(page);
  const costs = node(page, 'Costs');
  const revenue = node(page, 'Revenue');
  await costs.click();
  const before = await costs.boundingBox();
  await page.keyboard.press('ArrowDown'); // last sibling: nowhere to go
  expect(await costs.boundingBox()).toEqual(before);

  await page.keyboard.press('ArrowUp');
  await expect(revenue).toHaveAttribute('aria-selected', 'true');
  await expect(revenue).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(revenue.locator('textarea')).toHaveValue('Revenue');
});

test('Ctrl-click adds to the selection', async ({ page }) => {
  await twoSiblings(page);
  await node(page, 'Revenue').click();
  await node(page, 'Costs').click({ modifiers: ['Control'] });
  await expect(page.getByText('2 selected')).toBeVisible();
});

test('adding to a folded branch opens it, and find reaches inside one', async ({ page }) => {
  await twoSiblings(page);
  const costs = node(page, 'Costs');
  await costs.click();
  await page.keyboard.press('Tab');
  await page.locator('.react-flow__node textarea').fill('Rent');
  await page.keyboard.press('Enter');
  await costs.getByRole('button', { name: 'Collapse subtree' }).click();
  await expect(node(page, 'Rent')).toHaveCount(0);

  const find = page.getByLabel('Find nodes');
  await find.fill('rent');
  await expect(page.getByText('1 match')).toBeVisible();
  await find.press('Enter');
  await expect(node(page, 'Rent')).toBeInViewport({ ratio: 1 });

  await costs.getByRole('button', { name: 'Collapse subtree' }).click();
  await costs.click();
  await page.keyboard.press('Tab');
  await expect(page.locator('.react-flow__node textarea')).toBeFocused();
  await expect(node(page, 'Rent')).toBeVisible();
});

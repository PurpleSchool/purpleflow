import { expect, test } from '@playwright/test';
import { launch, makeSandbox, quit } from './harness';

test('подсказки нижней панели помещаются в узкий сайдбар', async () => {
  const box = makeSandbox();
  const app = await launch(box);
  try {
    const row = app.page.locator('.side-settings');
    await expect(row).toBeVisible();
    await row.evaluate((el) => (el.style.width = '200px'));
    await expect(row.locator('.side-bug')).toHaveCount(3);
    for (const button of await row.locator('.side-bug').all()) {
      await button.hover();
      const tip = button.getByRole('tooltip');
      await expect(tip).toHaveCSS('opacity', '1');
      expect(
        await tip.evaluate((el) => {
          const bounds = el.getBoundingClientRect();
          const parent = el.closest('.side-settings')!.getBoundingClientRect();
          return bounds.left >= parent.left && bounds.right <= parent.right;
        }),
      ).toBe(true);
    }
  } finally {
    await quit(app);
    box.cleanup();
  }
});

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { launch, makeSandbox, quit } from './harness';

// Чат — две панели со вкладками, как в терминале: в первой всегда чат (вкладку «Чат» не закрыть), рядом с ним и во
// второй — любые инструменты. Вкладки переезжают между панелями, не перемонтируясь: терминал не теряет вывод,
// страница в браузере не перезагружается.
async function startChat(page: Page) {
  await page.getByRole('button', { name: 'Создать', exact: true }).click();
  await page.getByRole('menuitem', { name: /Чат/ }).click();
  await page.locator('.chat-compose textarea').fill('Привет');
  await page.keyboard.press('Enter');
  await page.locator('.chat-msg.is-assistant').waitFor();
}

test('панели чата: вкладки во второй панели, перенос к чату, чат — вкладкой, закрытие', async () => {
  const server = http.createServer((_q, r) =>
    r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<title>Split</title><h1>Страница</h1>'),
  );
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const box = makeSandbox();
  const l = await launch(box, { PURPLEFLOW_CHAT_BROWSER: 'on' });
  try {
    const page = l.page;
    await startChat(page);
    const rail = page.getByRole('navigation', { name: 'Вкладки панели' });
    const sideTabs = page.getByRole('tablist', { name: 'Вкладки второй панели' });
    const mainTabs = page.getByRole('tablist', { name: 'Вкладки первой панели' });
    const feed = page.locator('.chat-main');

    // Терминал с выводом — по нему видно, что при переездах он не перезапускается.
    await rail.getByRole('button', { name: 'Терминал' }).click();
    await expect(sideTabs.getByRole('tab', { name: 'Терминал' })).toHaveAttribute('aria-selected', 'true');
    // В первой панели — только вкладка «Чат» (и «+» рядом).
    await expect(mainTabs.getByRole('tab')).toHaveText(['Чат']);
    await expect(mainTabs.getByRole('button', { name: 'Добавить вкладку' })).toBeVisible();
    const term = page.locator('.term-host:visible .xterm');
    await term.waitFor();
    await term.click();
    await page.keyboard.type('echo split-$((20+1))');
    await page.keyboard.press('Enter');
    const termText = () => page.locator('.term-host:visible .xterm-rows').innerText();
    await expect.poll(termText, { timeout: 20_000 }).toContain('split-21');

    // «+» — второй инструмент вкладкой в той же панели; терминал скрыт, но жив.
    await sideTabs.getByRole('button', { name: 'Добавить вкладку' }).click();
    await page.getByRole('menuitem', { name: /^Браузер/ }).click();
    await expect(sideTabs.getByRole('tab', { name: 'Браузер' })).toHaveAttribute('aria-selected', 'true');
    await expect(rail.getByRole('button', { name: 'Браузер', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(rail.getByRole('button', { name: 'Терминал' })).toHaveAttribute('aria-pressed', 'false');
    const address = page.locator('.chat-side-body:not([hidden]) .browser-address input');
    await address.fill(`127.0.0.1:${port}/`);
    await address.press('Enter');
    const view = page.locator('.chatweb-layer.is-shown webview:not(.is-hidden)');
    await expect.poll(() => view.evaluate((w: Electron.WebviewTag) => w.getTitle())).toBe('Split');
    await view.evaluate((w: Electron.WebviewTag) => w.executeJavaScript('window.__kept = 1'));

    // «Перенести к чату»: браузер — в первой панели вместо чата, терминал — во второй, рядом.
    await sideTabs.getByRole('button', { name: 'Перенести к чату' }).click();
    await expect(mainTabs.getByRole('tab', { name: 'Браузер' })).toHaveAttribute('aria-selected', 'true');
    await expect(mainTabs.getByRole('tab', { name: 'Чат' })).toHaveAttribute('aria-selected', 'false');
    await expect(feed).toBeHidden();
    await expect(sideTabs.getByRole('tab', { name: 'Терминал' })).toHaveAttribute('aria-selected', 'true');
    await expect.poll(termText).toContain('split-21');
    // Браузер слева от терминала, страница — над своей панелью и не перезагружалась.
    const b = (await page.locator('.chat-side-body:not([hidden]):has(.browser-address)').boundingBox())!;
    const t = (await page.locator('.chat-side-body:not([hidden]):has(.term-host)').boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(t.x);
    await expect.poll(async () => Math.abs((await view.boundingBox())!.x - b.x)).toBeLessThan(40);
    expect(await view.evaluate((w: Electron.WebviewTag) => w.executeJavaScript('window.__kept'))).toBe(1);
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: 'e2e-results/pf-panes.png' });

    // Вкладка «Чат» — снова лента; у неё нет крестика.
    await mainTabs.getByRole('tab', { name: 'Чат' }).click();
    await expect(feed).toBeVisible();
    await expect(mainTabs.locator('.chat-tab.is-chat .chat-tab-close')).toHaveCount(0);
    // Подложка панели не перекрывает ленту: колесо и клики — ленте (иначе она не прокручивалась бы).
    const hit = await page.locator('.chat-list').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 80));
    });
    expect(hit).toBe(true);
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: 'e2e-results/pf-panes-chat.png' });

    // Значок полосы на видимом инструменте — закрыть его вкладку; последняя во второй панели — панель уходит.
    await rail.getByRole('button', { name: 'Терминал' }).click();
    await expect(sideTabs).toHaveCount(0);
    // Крестик на вкладке браузера — в первой панели снова только чат.
    await mainTabs.getByRole('tab', { name: 'Браузер' }).click();
    await mainTabs.locator('.chat-tab', { hasText: 'Браузер' }).getByRole('button', { name: 'Закрыть вкладку' }).click();
    await expect(mainTabs.getByRole('tab')).toHaveText(['Чат']);
    await expect(feed).toBeVisible();
  } finally {
    await quit(l);
    server.close();
  }
});

test('панели чата: вкладку и значок полосы перетаскивают в другую панель и на новое место', async () => {
  const box = makeSandbox();
  const l = await launch(box, { PURPLEFLOW_CHAT_BROWSER: 'on' });
  try {
    const page = l.page;
    await startChat(page);
    const rail = page.getByRole('navigation', { name: 'Вкладки панели' });
    const sideTabs = page.getByRole('tablist', { name: 'Вкладки второй панели' });
    const mainTabs = page.getByRole('tablist', { name: 'Вкладки первой панели' });
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x - 12, from.y + 4, { steps: 3 });
      await page.mouse.move(to.x, to.y, { steps: 8 });
      await expect(page.locator('.pane-drop')).toBeVisible();
      await page.mouse.up();
      await expect(page.locator('.pane-drop')).toHaveCount(0);
    };
    const center = async (sel: Locator) => {
      const r = (await sel.boundingBox())!;
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    };

    // Значок «Сессия» из полосы — на правую треть чата: открывается вторая панель.
    const feed = (await page.locator('.chat-main').boundingBox())!;
    await drag(await center(page.getByRole('button', { name: 'Сессия', exact: true })), {
      x: feed.x + feed.width * 0.9,
      y: feed.y + feed.height / 2,
    });
    await expect(sideTabs.getByRole('tab', { name: 'Сессия' })).toHaveAttribute('aria-selected', 'true');

    // Значок «Терминал» — на ленту чата: вкладкой рядом с чатом.
    const feed2 = (await page.locator('.chat-main').boundingBox())!;
    await drag(await center(rail.getByRole('button', { name: 'Терминал' })), { x: feed2.x + 120, y: feed2.y + feed2.height / 2 });
    await expect(mainTabs.getByRole('tab', { name: 'Терминал' })).toHaveAttribute('aria-selected', 'true');

    // Вкладку «Терминал» — во вторую панель перед «Сессией».
    const before = (await sideTabs.locator('[data-tab="session"]').boundingBox())!;
    await drag(await center(mainTabs.locator('[data-tab="terminal"]')), { x: before.x + 4, y: before.y + before.height / 2 });
    await expect(mainTabs.locator('[data-tab]')).toHaveCount(0);
    await expect(sideTabs.locator('[data-tab]')).toHaveText(['Терминал', 'Сессия']);
    await expect(sideTabs.getByRole('tab', { name: 'Терминал' })).toHaveAttribute('aria-selected', 'true');

    // Esc во время перетаскивания — ничего не меняется.
    const from = await center(sideTabs.locator('[data-tab="session"]'));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x - 300, from.y + 200, { steps: 6 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(sideTabs.locator('[data-tab]')).toHaveText(['Терминал', 'Сессия']);
  } finally {
    await quit(l);
  }
});

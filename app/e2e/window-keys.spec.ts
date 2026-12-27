import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { launch, makeSandbox, quit, type Launched } from './harness';

// ⌘W и ⌘R — пункты меню: Playwright нажимает клавиши мимо меню, поэтому жмём сами пункты.
const press = (l: Launched, id: 'close-tab' | 'reload-page') =>
  l.app.evaluate(({ BrowserWindow, Menu }, id) => {
    const item = Menu.getApplicationMenu()!.getMenuItemById(id)!;
    item.click(undefined, BrowserWindow.getAllWindows()[0]);
  }, id);

test('⌘R обновляет страницу браузера, ⌘W закрывает вкладки, а потом прячет окно — само окно не перезагружается', async () => {
  let hits = 0;
  const server = http.createServer((q, r) => {
    if (q.url === '/') hits++;
    r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<title>Keys</title><h1>Страница</h1>');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const box = makeSandbox();
  const l = await launch(box, { PURPLEFLOW_CHAT_BROWSER: 'on' });
  try {
    const page = l.page;
    // Стандартных ролей, которые закрывают и перезагружают окно, на ⌘W и ⌘R в меню не осталось.
    const taken = await l.app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()!
        .items.flatMap((m) => m.submenu?.items ?? [])
        .filter((i) => ['close', 'reload'].includes((i.role ?? '').toLowerCase()))
        .map((i) => i.role),
    );
    expect(taken).toEqual([]);
    // Скрытое в тестах окно по-настоящему не спрячешь — считаем вызовы.
    await l.app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      const g = globalThis as unknown as { __hidden: number };
      g.__hidden = 0;
      w.hide = w.minimize = () => void g.__hidden++;
    });
    const hidden = () => l.app.evaluate(() => (globalThis as unknown as { __hidden: number }).__hidden);

    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('Привет');
    await page.keyboard.press('Enter');
    await page.locator('.chat-msg.is-assistant').waitFor();
    await input.fill('недописанное');
    await page.evaluate(() => ((window as unknown as { __kept: number }).__kept = 1));

    // Браузера нет — ⌘R не трогает ничего.
    await press(l, 'reload-page');

    const rail = page.getByRole('navigation', { name: 'Вкладки панели' });
    const sideTabs = page.getByRole('tablist', { name: 'Вкладки второй панели' });
    await rail.getByRole('button', { name: 'Терминал' }).click();
    await page.locator('.term-host:visible .xterm').waitFor();
    await rail.getByRole('button', { name: 'Браузер', exact: true }).click();
    const address = page.locator('.chat-side-body:not([hidden]) .browser-address input');
    await address.fill(`127.0.0.1:${port}/`);
    await address.press('Enter');
    await expect.poll(() => hits).toBe(1);
    const tabs = page.getByRole('tablist', { name: 'Вкладки браузера' });
    await expect(tabs.getByRole('tab', { name: 'Keys' })).toBeVisible();

    // ⌘R — из любого места окна, пока браузер на экране.
    await input.focus();
    await press(l, 'reload-page');
    await expect.poll(() => hits).toBe(2);

    // ⌘W на самой странице — её вкладка; инструмент остаётся.
    await page.locator('.chatweb-layer.is-shown webview:not(.is-hidden)').click();
    await press(l, 'close-tab');
    await expect(tabs.getByRole('tab', { name: 'Keys' })).toHaveCount(0);
    await expect(sideTabs.locator('[data-tab]')).toHaveText(['Терминал', 'Браузер']);

    // Фокус в чате — закрывается выбранный инструмент рядом.
    await input.focus();
    await press(l, 'close-tab');
    await expect(sideTabs.locator('[data-tab]')).toHaveText(['Терминал']);
    // Фокус в терминале — сначала его вкладка.
    await page.locator('.term-host:visible .xterm').click();
    await press(l, 'close-tab');
    await expect(page.getByRole('tablist', { name: 'Терминалы' }).getByRole('tab')).toHaveCount(0);
    await expect(sideTabs.locator('[data-tab]')).toHaveText(['Терминал']);
    await press(l, 'close-tab');
    await expect(sideTabs).toHaveCount(0);
    expect(await hidden()).toBe(0);

    // Диалог открыт — ⌘W ничего не делает.
    await page.keyboard.press('ControlOrMeta+Slash');
    await page.locator('.keys-help').waitFor();
    await press(l, 'close-tab');
    await page.keyboard.press('Escape');
    await expect(page.locator('.keys-help')).toHaveCount(0);
    expect(await hidden()).toBe(0);

    // Закрывать нечего — окно прячется, набранное и состояние на месте.
    await press(l, 'close-tab');
    await expect.poll(hidden).toBe(1);
    await expect(input).toHaveValue('недописанное');
    expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    server.close();
    box.cleanup();
  }
});

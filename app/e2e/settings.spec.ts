import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { PurpleFlowBridge } from '../src/shared/ipc';
import { launch, makeSandbox, quit, type Launched } from './harness';

type AppWindow = { purpleflow: PurpleFlowBridge };

test('настройки моделей применяются сразу и сохраняются после перезапуска', async () => {
  const box = makeSandbox({
    settings: {
      diagnostics: false,
      seenVersion: '999.0.0',
      enabledAgents: ['codex'],
      agents: { planner: 'codex', executor: 'codex', reviewer: 'codex', visual: 'codex', manager: 'codex', scan: 'codex' },
      models: {
        planner: 'gpt-6-sol',
        executor: 'gpt-6.1-terra',
        reviewer: 'gpt-6-sol',
        visual: 'gpt-6-luna',
        manager: 'gpt-6.1-terra',
        scan: 'gpt-6-luna',
      },
      efforts: { planner: 'xhigh', executor: 'high', reviewer: 'high' },
    },
  });
  const env = { PURPLEFLOW_ACCOUNT: 'off', PURPLEFLOW_USAGE_EVENTS: 'off', PURPLEFLOW_ERROR_REPORTS: 'off' };
  let launched: Launched | undefined;
  const openModels = async ({ page }: Launched) => {
    await page.getByRole('button', { name: 'Настройки' }).click();
    await page.getByRole('tab', { name: 'Модели' }).click();
  };
  try {
    launched = await launch(box, env);
    await openModels(launched);
    const { page } = launched;
    const planner = page.getByRole('combobox', { name: 'Модель: Планировщик' });
    const reviewer = page.getByRole('combobox', { name: 'Модель: Ревьюер' });
    const effort = page.getByRole('button', { name: 'Уровень рассуждений: Ревьюер' });
    const settings = () => page.evaluate(() => (window as unknown as AppWindow).purpleflow.settings.get());

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.clock.install();
    await expect(page.getByRole('button', { name: 'Сохранить', exact: true })).toHaveCount(0);
    await planner.click();
    await planner.press('Escape');
    await expect(planner).toBeFocused();
    await expect(planner).toHaveAttribute('aria-expanded', 'false');
    await planner.click();
    await page.getByRole('option', { name: /^gpt-6-astra\b/ }).click();
    await expect(planner).toHaveAttribute('aria-expanded', 'false');
    const notice = page.getByRole('list', { name: 'Уведомления' }).getByRole('listitem');
    await expect(notice).toBeVisible();
    await expect(notice.getByText('Сохранено', { exact: true })).toBeVisible();
    await expect(notice.getByText('Настройки моделей', { exact: true })).toBeVisible();
    const quickSetup = page.getByRole('button', { name: 'Быстрая настройка' });
    await quickSetup.scrollIntoViewIfNeeded();
    const bounds = (await notice.boundingBox())!;
    const rightGap = (await page.evaluate(() => window.innerWidth)) - bounds.x - bounds.width;
    expect(bounds.y).toBeLessThan(100);
    expect(rightGap).toBeGreaterThanOrEqual(0);
    expect(rightGap).toBeLessThan(40);
    for (const control of [page.getByRole('tab', { name: 'Модели' }), quickSetup]) {
      const { x, y, width, height } = (await control.boundingBox())!;
      const overlaps = x < bounds.x + bounds.width && x + width > bounds.x && y < bounds.y + bounds.height && y + height > bounds.y;
      expect(overlaps).toBe(false);
    }
    if (process.env.PURPLEFLOW_SHOTS) {
      await notice.evaluate((card) => Promise.all(card.getAnimations().map((animation) => animation.finished)));
      await page.screenshot({ path: test.info().outputPath('models-save-toast.png') });
      await notice.screenshot({ path: test.info().outputPath('models-save-toast-detail.png'), omitBackground: true });
    }
    await expect.poll(settings).toMatchObject({ models: { planner: 'gpt-6-astra' } });
    await page.clock.fastForward(2500);
    await expect(notice).toBeVisible();
    await planner.click();
    await planner.fill('luna');
    await expect(page.getByRole('option', { name: /^gpt-6-astra\b/ })).toHaveCount(0);
    await page.getByRole('option', { name: /^gpt-6-luna\b/ }).click();
    await expect.poll(settings).toMatchObject({ models: { planner: 'gpt-6-luna' } });
    await page.clock.fastForward(2000);
    await expect(notice).toHaveCount(1);
    await expect(notice).toBeVisible();
    const fadingCard = await notice.elementHandle();
    await fadingCard.evaluate((card) => {
      // Electron может удалить карточку после animation.finished до доставки transitionend.
      const observer = new MutationObserver(() => {
        if (!card.hasAttribute('data-closing')) return;
        for (const animation of card.getAnimations()) {
          if (animation.effect instanceof KeyframeEffect && Number(animation.effect.getKeyframes().at(-1)?.opacity) === 0) {
            card.dataset.finalOpacity = '0';
          }
        }
        observer.disconnect();
      });
      observer.observe(card, { attributes: true, attributeFilter: ['data-closing'] });
    });
    await page.clock.fastForward(2100);
    await expect(notice).toBeHidden();
    expect(await fadingCard.getAttribute('data-final-opacity')).toBe('0');
    await fadingCard.dispose();

    const blockedWrite = path.join(box.profile, 'settings.json.tmp');
    fs.mkdirSync(blockedWrite);
    try {
      await reviewer.fill('gpt-review-local');
      await expect.poll(settings).toMatchObject({ models: { reviewer: 'gpt-6-sol' } });
      await effort.click();
      await page.getByRole('option', { name: /^как в CLI/ }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Не удалось сохранить' })).toBeVisible();
      await expect(notice).toBeHidden();
      await expect.poll(settings).toMatchObject({ models: { reviewer: 'gpt-6-sol' }, efforts: { reviewer: 'high' } });
      await expect(reviewer).toHaveValue('gpt-review-local');
    } finally {
      fs.rmdirSync(blockedWrite);
    }
    await page.getByRole('button', { name: 'Повторить' }).click();
    await expect.poll(async () => (await settings()).efforts.reviewer).toBeUndefined();
    await expect.poll(settings).toMatchObject({ models: { reviewer: 'gpt-review-local' } });
    const closeNotice = notice.getByRole('button', { name: 'Закрыть уведомление' });
    await closeNotice.focus();
    await page.clock.fastForward(5000);
    await expect(notice).toBeVisible();
    await closeNotice.click();
    await expect(notice).toBeHidden();

    await page.getByRole('spinbutton', { name: /Одновременно прогонов/ }).fill('6');
    await page.getByRole('tab', { name: 'Инструменты' }).click();
    await expect(page.getByRole('button', { name: 'Сохранить', exact: true })).toBeVisible();
    await expect(notice).toBeVisible();
    await page.getByRole('tab', { name: 'Модели' }).click();
    await expect(page.getByRole('spinbutton', { name: /Одновременно прогонов/ })).toHaveValue('6');
    await expect.poll(settings).toMatchObject({ maxParallel: 6 });

    expect(launched.errors).toEqual([]);
    await quit(launched);
    launched = undefined;
    launched = await launch(box, env);
    await openModels(launched);
    await expect(launched.page.getByRole('combobox', { name: 'Модель: Планировщик' })).toHaveValue('gpt-6-luna');
    await expect(launched.page.getByRole('combobox', { name: 'Модель: Ревьюер' })).toHaveValue('gpt-review-local');
    await expect(launched.page.getByRole('button', { name: 'Уровень рассуждений: Ревьюер' })).toHaveText('как в CLI');
    await expect(launched.page.getByRole('spinbutton', { name: /Одновременно прогонов/ })).toHaveValue('6');
    const reopened = launched.page;
    await reopened.getByRole('button', { name: 'Быстрая настройка' }).click();
    const dialog = reopened.getByRole('dialog');
    const applyPreset = dialog.getByRole('button', { name: 'Применить' });
    fs.mkdirSync(blockedWrite);
    try {
      await applyPreset.click();
      await expect(dialog.getByRole('alert')).toContainText('Не удалось сохранить');
    } finally {
      fs.rmdirSync(blockedWrite);
    }
    await dialog.getByRole('button', { name: 'Отмена' }).click();
    await expect(dialog).toBeHidden();
    await expect(reopened.getByRole('combobox', { name: 'Модель: Ревьюер' })).toHaveValue('gpt-review-local');
    await reopened.getByRole('button', { name: 'Быстрая настройка' }).click();
    await applyPreset.click();
    await expect(dialog).toBeHidden();
    expect(launched.errors).toEqual([]);
  } finally {
    try {
      if (launched) await quit(launched);
    } finally {
      box.cleanup();
    }
  }
});

test('временная ошибка чтения не стирает сохранённые настройки', async () => {
  test.skip(process.platform === 'win32' || process.getuid?.() === 0, 'тест требует ограничения доступа через chmod');
  const box = makeSandbox({
    settings: {
      diagnostics: false,
      seenVersion: '999.0.0',
      maxParallel: 7,
      sound: true,
      proxy: { apiKeyEnc: 'fixture-key', enabled: false },
      account: { tokenEnc: 'fixture-token' },
    },
  });
  let launched: Launched | undefined;
  try {
    const file = path.join(box.profile, 'settings.json');
    const original = fs.readFileSync(file, 'utf8');
    fs.chmodSync(file, 0o000);
    expect(() => fs.readFileSync(file)).toThrow(/EACCES/);

    const l = await launch(box, { PURPLEFLOW_ACCOUNT: 'off', PURPLEFLOW_USAGE_EVENTS: 'off', PURPLEFLOW_ERROR_REPORTS: 'off' });
    launched = l;
    await l.page.evaluate(() => (window as unknown as AppWindow).purpleflow.whatsNew.versions());
    expect(fs.statSync(file).mode & 0o777).toBe(0);
    // Неизвестный onboarded не принимается за первый запуск: окно сообщает о проблеме, а не открывает первую настройку.
    await expect(l.page.evaluate(() => (window as unknown as AppWindow).purpleflow.settings.get())).resolves.toMatchObject({
      unreadable: true,
    });
    await expect(l.page.getByText('Настроим PurpleFlow')).toHaveCount(0);
    await expect(l.page.evaluate(() => (window as unknown as AppWindow).purpleflow.settings.set({ sound: false }))).rejects.toThrow(
      /EACCES/,
    );

    fs.chmodSync(file, 0o600);
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    expect(fs.readdirSync(box.profile).filter((name) => name.startsWith('settings.json.broken-'))).toEqual([]);

    const settings = await l.page.evaluate(() => (window as unknown as AppWindow).purpleflow.settings.get());
    expect(settings).toMatchObject({ onboarded: true, maxParallel: 7, unreadable: false });
    await l.page.evaluate(() => (window as unknown as AppWindow).purpleflow.settings.set({ sound: false }));
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ ...JSON.parse(original), sound: false });
    expect(l.errors).toEqual([]);
  } finally {
    try {
      if (launched) await quit(launched);
    } finally {
      box.cleanup();
    }
  }
});

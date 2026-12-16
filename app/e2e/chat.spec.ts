// Чат: режим, агент и модель под полем ввода; ответ с таблицей и блоком кода с подсветкой и копированием.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { expect, test } from '@playwright/test';
import { launch, makeSandbox, quit, openRepoProject } from './harness';

test('чат: улучшение запроса и возврат исходного текста', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    const original = 'хочу чтобы при клике на модель открывался список';
    await input.fill(original);
    const improve = page.getByRole('button', { name: 'Улучшить запрос' });
    await improve.click();
    await expect(input).toHaveValue('Открой список моделей при клике на поле выбора.');
    const undo = page.getByRole('button', { name: 'Вернуть исходный текст' });
    if (process.env.PURPLEFLOW_SHOTS) {
      await undo.hover();
      await page.locator('.chat-compose').screenshot({ path: '/tmp/purpleflow-prompt-improved.png' });
    }
    await undo.click();
    await expect(input).toHaveValue(original);
    if (process.env.PURPLEFLOW_SHOTS) await page.locator('.chat-compose').screenshot({ path: '/tmp/purpleflow-prompt-original.png' });
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: улучшение сохраняет команду картинки и отклоняет потерю элемента', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    const improve = page.getByRole('button', { name: 'Улучшить запрос' });
    await input.fill('/картинка кот в тумане');
    await improve.click();
    await expect(input).toHaveValue('/картинка Уточнение: кот в тумане');
    const imagePrompt = box.calls().find((call) => call.prompt.includes('Запрос на изображение:'))?.prompt;
    expect(imagePrompt?.split('\nЧерновик:\n')[1]?.trim()).toBe('кот в тумане');
    await page.getByRole('button', { name: 'Вернуть исходный текст' }).click();
    await expect(input).toHaveValue('/картинка кот в тумане');

    const original = 'Потерянный элемент ⌖Button «Продолжить»';
    await input.fill(original);
    await improve.click();
    await expect(page.locator('.chat-error')).toContainText('изменились команды или упоминания');
    await expect(input).toHaveValue(original);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: ссылка с параметром сохраняет черновик, ссылка на якорь работает', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('Покажи ссылки Markdown');
    await input.press('Enter');

    const answer = page.locator('.chat-msg.is-assistant');
    const queryLink = answer.getByRole('link', { name: 'Параметр' });
    await expect(queryLink).toBeVisible();
    await input.fill('Несохранённый черновик');
    const url = new URL('#example', page.url()).href;
    await answer.getByRole('link', { name: 'Якорь' }).click();
    await expect(page).toHaveURL(url);
    await expect(input).toHaveValue('Несохранённый черновик');

    // Playwright waits for a navigation that Electron cancels in the main process.
    await queryLink.click({ noWaitAfter: true });
    const afterClick = await l.app.evaluate(async ({ BrowserWindow }) => {
      const { webContents } = BrowserWindow.getAllWindows()[0];
      return webContents.executeJavaScript(`({ url: location.href, draft: document.querySelector('.chat-compose textarea')?.value })`);
    });
    expect(afterClick).toEqual({ url, draft: 'Несохранённый черновик' });

    // Перезагрузка окна (кнопка в ErrorBoundary) по-прежнему работает.
    await page.evaluate(() => Object.assign(window, { beforeReload: true }));
    await Promise.all([page.waitForEvent('load'), page.evaluate(() => setTimeout(() => location.reload()))]);
    expect(await page.evaluate(() => 'beforeReload' in window)).toBe(false);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: агент без вызова просит полный доступ текстом (как codex) — карточка запроса есть', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('Закоммить молча');
    await input.press('Enter');
    await expect(page.getByRole('button', { name: 'Дать доступ и повторить' })).toBeVisible();
    if (process.env.PURPLEFLOW_SHOTS) {
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(box.root, '..', 'pf-chat-access.png') });
    }
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: песочница правок не пустила команду — запрос полного доступа, после него повтор без песочницы', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('Закоммить правки');
    await input.press('Enter');

    const grant = page.getByRole('button', { name: 'Дать доступ и повторить' });
    await expect(grant).toBeVisible();
    await grant.click();
    await expect(page.getByRole('button', { name: 'Режим' })).toContainText('Полный доступ');
    await expect(page.locator('.chat-msg.is-assistant').last()).toContainText('Закоммитил.');
    // Карточка только у ответа, который ещё можно продолжить, и только в режиме правок.
    await expect(grant).toHaveCount(0);
    const chats = box.calls().filter((c) => /Закоммить правки|Включил полный доступ/.test(c.prompt));
    expect(chats.at(-1)!.args.join(' ')).not.toContain('"sandbox"');
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: панель под полем ввода, таблица и блок кода в ответе', async () => {
  const box = makeSandbox();
  // Свой HOME: github — ваш MCP-сервер claude, его можно изменить и удалить с вкладки «Сессия».
  const home = path.join(box.root, 'home');
  fs.mkdirSync(home);
  fs.writeFileSync(
    path.join(home, '.claude.json'),
    JSON.stringify({ mcpServers: { github: { type: 'http', url: 'https://gh.example/mcp' } } }),
  );
  // Модели по подписке — из кэша, а не с настоящего сервера: иначе тест зависит от сети.
  fs.writeFileSync(
    path.join(box.profile, 'proxy-models.json'),
    JSON.stringify({ anthropic: [], openai: [{ id: 'deepseek-v4-pro', displayName: 'DeepSeek V4 Pro' }] }),
  );
  const l = await launch(box, { HOME: home, PURPLEFLOW_API_URL: 'http://127.0.0.1:9' });
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();

    const bar = page.locator('.chat-compose-bar');
    // Режим — выпадающий список из трёх: по умолчанию правки.
    const mode = bar.getByRole('button', { name: 'Режим' });
    await expect(mode).toContainText('Правки');
    await mode.click();
    await expect(page.getByRole('listbox').getByRole('option')).toHaveText([/Вопросы/, /Правки/, /Полный доступ/]);
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-chat-mode.png') });
    await page.getByRole('option', { name: /Вопросы/ }).click();
    await expect(mode).toContainText('Вопросы');
    // Агент и модель — одна кнопка; своей модели у чата нет — на ней модель по умолчанию из настроек, а не пустота.
    const picker = bar.getByRole('button', { name: 'Агент и модель' });
    await expect(picker).toHaveText(/claude\s*·\s*Sonnet/);
    await expect(picker.locator('.amp-model')).toHaveClass(/is-default/);
    // Два уровня: слева агенты, справа модели выбранного (сначала — текущего); выбор модели выбирает и агента.
    await picker.click();
    const pop = page.locator('.amp-pop');
    await expect(pop.getByRole('tab', { name: 'claude', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(pop.getByRole('group', { name: 'claude' })).toBeVisible();
    await expect(pop.getByRole('group', { name: 'codex' })).toHaveCount(0);
    await pop.getByRole('tab', { name: 'codex', exact: true }).hover();
    await expect(pop.getByRole('group', { name: 'codex' })).toBeVisible();
    await expect(pop.getByRole('group', { name: 'claude' })).toHaveCount(0);
    // Модели по подписке PurpleSchool — не в списке агента, а своими пунктами по семействам.
    await expect(pop.getByRole('group', { name: 'codex' }).getByRole('option', { name: /DeepSeek/ })).toHaveCount(0);
    await pop.getByRole('tab', { name: 'codex: DeepSeek' }).hover();
    await expect(pop.getByRole('group', { name: 'codex' }).getByRole('option').first()).toContainText('DeepSeek');
    if (process.env.PURPLEFLOW_SHOTS) {
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(box.root, '..', 'pf-chat-picker-ps.png') });
    }
    await pop.getByRole('tab', { name: 'codex', exact: true }).hover();
    await expect(pop.getByRole('tab', { name: 'codex', exact: true })).toHaveAttribute('aria-selected', 'true');
    if (process.env.PURPLEFLOW_SHOTS) {
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(box.root, '..', 'pf-chat-picker.png') });
    }
    await pop.getByRole('group', { name: 'codex' }).getByRole('option').nth(1).click();
    await expect(picker).toHaveText(/codex\s*·\s*GPT/);
    // Поиск: колонки агентов нет, совпадения у всех агентов — по разделам; своего имени ввести нельзя.
    await picker.click();
    await pop.getByLabel('Найти модель').fill('gpt 6');
    await expect(pop.getByRole('tablist', { name: 'Агенты' })).toHaveCount(0);
    await expect(pop.getByRole('group', { name: 'codex' })).toBeVisible();
    await pop.getByLabel('Найти модель').fill('dd-несуществующая');
    await expect(pop.getByText('Ничего не найдено')).toBeVisible();
    await expect(pop.getByRole('option')).toHaveCount(0);
    await pop.getByLabel('Найти модель').fill('');
    await expect(pop.getByRole('tablist', { name: 'Агенты' })).toBeVisible();
    // Назад на claude по умолчанию.
    await pop.getByRole('tab', { name: 'claude', exact: true }).click();
    await pop.getByRole('group', { name: 'claude' }).getByRole('option', { name: 'по умолчанию' }).click();
    await expect(picker).toHaveText(/claude\s*·\s*Sonnet/);

    await page.locator('.chat-compose textarea').fill('Как устроены контейнеры?');
    await page.keyboard.press('Enter');

    const answer = page.locator('.chat-msg.is-assistant');
    await expect(answer.locator('.md-table table td', { hasText: 'cgroups' })).toBeVisible({ timeout: 30_000 });
    const code = answer.locator('.md-code');
    await expect(code.locator('.md-code-lang')).toHaveText('ts');
    await expect(code.locator('.hljs-keyword', { hasText: 'const' })).toBeVisible();

    // «Копировать» — иконка; после клика — галочка и текст блока в буфере.
    const copy = code.getByRole('button', { name: 'Копировать' });
    await expect(copy.locator('svg.md-copy-icon')).toHaveCount(1);
    await code.hover();
    await copy.click();
    await expect(copy).toHaveClass(/is-done/);
    await expect(copy.locator('svg.md-copy-done')).toBeVisible();
    expect(await l.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('const a: number = 1;');
    // Чат был в режиме «Вопросы»: агенту ушёл только набор инструментов для чтения.
    expect(box.calls().at(-1)?.args.join(' ')).toMatch(/--tools Read,Grep,Glob,WebSearch,WebFetch/);
    expect(box.calls().at(-1)?.args.join(' ')).toMatch(/--model sonnet/);

    // Свёрнутая панель показывает заполнение контекста; по клику — вкладка «Сессия».
    const rail = page.getByRole('button', { name: 'Сессия' });
    await expect(rail).toContainText('25%');
    await rail.click();
    const ses = page.locator('.ses');
    await expect(ses.locator('.ses-ctx-num')).toHaveText('50 тыс. из 200 тыс.');
    // Полоса значков всегда на месте: «Сессия» открыта слева от неё вкладкой второй панели, значок нажат.
    const sideTab = (name: string) => page.getByRole('tablist', { name: 'Вкладки второй панели' }).getByRole('tab', { name });
    await expect(sideTab('Сессия')).toHaveAttribute('aria-selected', 'true');
    await expect(rail).toHaveAttribute('aria-pressed', 'true');
    const railBox = (await page.getByRole('complementary', { name: 'Панель чата' }).boundingBox())!;
    expect((await page.locator('.chat-panes > .chat-side-body:not([hidden])').boundingBox())!.x).toBeLessThan(railBox.x);
    // Чат без проекта: «Файлы» — рабочая папка чата.
    await page.getByRole('navigation', { name: 'Вкладки панели' }).getByRole('button', { name: 'Файлы чата' }).click();
    await expect(sideTab('Файлы чата')).toHaveAttribute('aria-selected', 'true');
    await rail.click();
    await expect(sideTab('Сессия')).toHaveAttribute('aria-selected', 'true');
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-chat-side-tabs.png') });
    await expect(ses).toContainText('занято 25% окна модели');
    const gh = ses.locator('.ses-mcp li', { hasText: 'github' });
    await expect(gh).toContainText('подключён');
    await gh.getByRole('button', { name: 'Изменить github' }).click();
    const edit = page.getByRole('dialog', { name: 'Изменить github' });
    await expect(edit.getByLabel('Адрес')).toHaveValue('https://gh.example/mcp');
    await edit.getByRole('button', { name: 'Отмена' }).click();
    await expect(edit).toHaveCount(0);
    await expect(ses.getByText('Вопросы — только чтение')).toBeVisible();
    await expect(ses.getByText('fake')).toBeVisible();

    // «Сжать контекст»: /compact в той же сессии, в ленте — уведомление, заполнение — после сжатия.
    await ses.getByRole('button', { name: 'Сжать контекст' }).click();
    await expect(page.locator('.chat-msg.is-assistant').last()).toContainText('Контекст переписки сжат (50 тыс. → 9 тыс. токенов)');
    await expect(ses.locator('.ses-ctx-num')).toHaveText('9 тыс. из 200 тыс.');
    await expect(ses.getByText('В этой сессии контекст уже сжимался.')).toBeVisible();
    expect(box.calls().at(-1)?.prompt).toBe('/compact');

    // «Сжимать при»: порог уходит claude окном авто-сжатия; «как в CLI» — снова без него.
    expect(box.calls().at(-1)?.compactWindow).toBeUndefined();
    await ses.getByRole('button', { name: 'Максимальный контекст' }).click();
    await page.getByRole('option', { name: '100 тыс. токенов' }).click();
    await expect(ses.getByRole('button', { name: 'Максимальный контекст' })).toContainText('100 тыс.');
    await expect(ses).toContainText('Агент сам сожмёт переписку, подходя к этому порогу');
    // Порог больше окна (200 тыс.) не предлагаем.
    await ses.getByRole('button', { name: 'Максимальный контекст' }).click();
    await expect(page.getByRole('option', { name: '300 тыс. токенов' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.locator('.chat-compose textarea').fill('Ещё вопрос');
    await page.keyboard.press('Enter');
    await expect.poll(() => box.calls().at(-1)?.prompt ?? '').toContain('Ещё вопрос');
    expect(box.calls().at(-1)?.compactWindow).toBe('100000');
    expect(box.calls().at(-1)?.args.join(' ')).toMatch(/--resume /);

    // Удалить MCP-сервер прямо из сессии: два шага, агент подхватит при следующем запуске.
    await gh.getByRole('button', { name: 'Удалить github' }).click();
    await ses.getByRole('button', { name: 'Удалить у claude во всех проектах?' }).click();
    await expect(ses.locator('.ses-mcp li', { hasText: 'github' })).toHaveCount(0);
    await expect(ses).toContainText('Агент подхватит изменения при следующем запуске.');
    expect(box.calls().some((c) => c.args.join(' ') === 'mcp remove github -s user')).toBe(true);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: «@» подставляет файл проекта, «/» — скилл; агенту уходят их пути', async () => {
  const box = makeSandbox();
  const skill = path.join(box.repo, '.claude', 'skills', 'review', 'SKILL.md');
  fs.mkdirSync(path.dirname(skill), { recursive: true });
  fs.writeFileSync(skill, '---\ndescription: Ревью по чек-листу\n---\n');
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    // Проект — через «Выбрать папку…»: системный диалог в обвязке отвечает папкой песочницы.
    await page.getByRole('button', { name: 'Проект', exact: true }).click();
    await page.getByRole('option', { name: /Выбрать папку/ }).click();
    await expect(page.getByRole('heading', { name: /Спросите о demo/ })).toBeVisible();

    const input = page.locator('.chat-compose textarea');
    await input.click();
    await page.keyboard.type('/re');
    const skills = page.getByRole('listbox', { name: 'Скиллы' });
    await expect(skills.getByRole('option', { name: /\/review.*Ревью по чек-листу.*проект/ })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue('/review ');

    await page.keyboard.type('@mat');
    const files = page.getByRole('listbox', { name: 'Файлы проекта' });
    await expect(files.getByRole('option', { name: /math\.js/ })).toBeVisible();
    // Escape закрывает список, а следующая буква снова его открывает.
    await page.keyboard.press('Escape');
    await expect(files).toHaveCount(0);
    await page.keyboard.type('h');
    await expect(files.getByRole('option', { name: /math\.js/ })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(input).toHaveValue('/review @src/math.js ');

    await page.keyboard.type('что тут?');
    await page.keyboard.press('Enter');
    await expect(page.locator('.chat-msg.is-user')).toContainText('/review @src/math.js что тут?');
    await expect.poll(() => box.calls().at(-1)?.prompt ?? '').toContain(`- /review: ${skill}`);
    expect(box.calls().at(-1)!.prompt).toContain(`- ${path.join(box.repo, 'src', 'math.js')}`);

    // «Сессия»: скиллы рядом с MCP; незакоммиченный помечен — прогон в отдельной копии его не увидит.
    await page.getByRole('button', { name: 'Сессия' }).click();
    const ses = page.locator('.ses-skills');
    await expect(ses.locator('li').filter({ has: page.locator('.skill-name', { hasText: /^review$/ }) })).toContainText('не в git');

    // Экран проекта: те же скиллы и какие агенты найдут их сами.
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('tab', { name: 'Обзор' }).click();
    const panel = page.locator('.overview-skills');
    // Скиллы — вкладками по агентам с числом скиллов: review из .claude/skills — у claude. Вкладки есть, только когда
    // агентов со скиллами больше одного: без codex на машине (как в CI) список claude показан сразу.
    const claudeTab = panel.getByRole('tab', { name: /^claude\s*\d+$/ });
    if (await claudeTab.count()) await claudeTab.click();
    const review = panel.locator('.skill-list li').filter({ has: page.locator('.skill-name', { hasText: /^review$/ }) });
    await expect(review).toContainText('Ревью по чек-листу');
    // «Проект» раскрыт; заголовок сворачивает и снова разворачивает список. Ваши (если есть) — свёрнуты.
    const projectHead = panel.getByRole('button', { name: /^Проект\s*\d+$/ });
    await expect(projectHead).toHaveAttribute('aria-expanded', 'true');
    await projectHead.click();
    await expect(review).toHaveCount(0);
    await projectHead.click();
    await expect(review).toBeVisible();
    const userHead = panel.getByRole('button', { name: /^Ваши — для всех проектов/ });
    if (await userHead.count()) await expect(userHead).toHaveAttribute('aria-expanded', 'false');
    if (process.env.PF_SHOT) {
      await panel.scrollIntoViewIfNeeded();
      await page.screenshot({ path: process.env.PF_SHOT });
    }

    // Копирование другому агенту: review из .claude/skills — для codex в .agents/skills.
    await review.getByRole('button', { name: 'Скопировать review другому агенту' }).click();
    await review.getByRole('button', { name: 'в codex' }).click();
    await expect.poll(() => fs.existsSync(path.join(box.repo, '.agents', 'skills', 'review', 'SKILL.md'))).toBe(true);
    await panel.getByRole('tab', { name: /^codex\s*\d+$/ }).click();
    await expect(panel.locator('.skill-list .skill-name', { hasText: /^review$/ })).toBeVisible();
    fs.rmSync(path.join(box.repo, '.agents', 'skills', 'review'), { recursive: true });
    await claudeTab.click();

    // Удаление: положенный руками скилл уходит в корзину системы (здесь — заглушка), после подтверждения.
    await l.app.evaluate(({ shell }) => {
      shell.trashItem = (async (p: string) => {
        const fs = process.getBuiltinModule('node:fs');
        fs.rmSync(p, { recursive: true, force: true });
      }) as typeof shell.trashItem;
    });
    // Кнопка удаления видна сразу, без наведения.
    await expect(review.getByRole('button', { name: 'Удалить review' })).toBeVisible();
    await review.getByRole('button', { name: 'Удалить review' }).click();
    await review.getByRole('button', { name: 'Удалить из проекта?' }).click();
    await expect(panel.locator('.skill-name', { hasText: /^review$/ })).toHaveCount(0);
    expect(fs.existsSync(path.dirname(skill))).toBe(false);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: вкладка «Файлы» — дерево проекта, содержимое файла по клику, «@путь» перетаскиванием и кнопкой «+»', async () => {
  const box = makeSandbox();
  // Картинка 1×1 — вкладка показывает её, а не «двоичный файл».
  fs.writeFileSync(
    path.join(box.repo, 'pixel.png'),
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
  );
  box.git('add', 'pixel.png');
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await page.getByRole('button', { name: 'Проект', exact: true }).click();
    await page.getByRole('option', { name: /Выбрать папку/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('привет');
    await input.press('Enter');
    await expect(page.locator('.chat-msg.is-assistant')).toBeVisible();

    // Панель справа свёрнута в полосу — разворачиваем и открываем «Файлы».
    // Свёрнутая панель: иконка вкладки открывает сразу её.
    await page.getByRole('navigation', { name: 'Вкладки панели' }).getByRole('button', { name: 'Файлы проекта' }).click();
    const tree = page.getByRole('tree', { name: 'Файлы проекта' });
    // Инструмент — слева от полосы, с заголовком; самая узкая ширина — полоса остаётся на месте.
    const filesPanel = page.locator('.chat-panes > .chat-side-body:not([hidden])');
    await expect(page.getByRole('tablist', { name: 'Вкладки второй панели' }).getByRole('tab', { name: 'Файлы проекта' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    // Панель выезжает с анимацией — тянем ручку, когда она встала на место.
    await page.waitForTimeout(500);
    const grip = (await page.locator('.side-resize').boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + 2000, grip.y + grip.height / 2, { steps: 5 });
    await page.mouse.up();
    const narrow = (await filesPanel.boundingBox())!;
    expect(narrow.width).toBeLessThan(420);
    const strip = (await page.getByRole('complementary', { name: 'Панель чата' }).boundingBox())!;
    expect(narrow.x + narrow.width).toBeLessThanOrEqual(strip.x);
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-chat-side-narrow.png') });
    const src = tree.getByRole('treeitem', { name: 'src' });
    await src.getByRole('button', { name: 'src', exact: true }).click();
    const math = src.getByRole('treeitem', { name: 'math.js' }).getByRole('button', { name: 'math.js', exact: true });
    await math.dragTo(input);
    await expect(input).toHaveValue('@src/math.js ');
    // Папку — тоже перетаскиванием; файл — ещё и кликом.
    await src.getByRole('button', { name: 'src', exact: true }).first().dragTo(input);
    await expect(input).toHaveValue('@src/math.js @src ');
    // Курсор возвращается в поле на следующем кадре — иначе поиск ниже набрался бы в чат.
    await expect(input).toBeFocused();
    // «+» при наведении — в контекст; клик по файлу — его содержимое.
    await page.getByRole('textbox', { name: 'Найти файл' }).fill('math');
    const hit = page.getByRole('list', { name: 'Найденные файлы' }).getByRole('listitem', { name: 'src/math.js' });
    await hit.getByRole('button', { name: 'Добавить в контекст: src/math.js' }).click();
    await expect(input).toHaveValue('@src/math.js @src @src/math.js ');
    await hit.getByRole('button', { name: 'src/math.js', exact: true }).click();
    await expect(page.locator('.chat-file-view')).toContainText('export const add');
    // Подсветка есть: ключевое слово — отдельным токеном с цветом.
    await expect(page.locator('.chat-file-view .view-line span[class*="mtk"]').filter({ hasText: 'export' })).not.toHaveClass(/mtk1\b/);
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-chat-files.png') });
    await page.getByRole('button', { name: 'Файлы', exact: true }).last().click();
    await expect(page.getByRole('textbox', { name: 'Найти файл' })).toBeVisible();
    // JSON тоже подсвечен: ключи — строками, не простым текстом.
    await page.getByRole('textbox', { name: 'Найти файл' }).fill('package');
    await page
      .getByRole('list', { name: 'Найденные файлы' })
      .getByRole('listitem', { name: 'package.json' })
      .getByRole('button', { name: 'package.json', exact: true })
      .click();
    await expect(page.locator('.chat-file-view .view-line span[class*="mtk"]').filter({ hasText: '"name"' })).not.toHaveClass(/mtk1\b/);
    await page.getByRole('button', { name: 'Файлы', exact: true }).last().click();
    await page.getByRole('textbox', { name: 'Найти файл' }).fill('pixel');
    await page
      .getByRole('list', { name: 'Найденные файлы' })
      .getByRole('listitem', { name: 'pixel.png' })
      .getByRole('button', { name: 'pixel.png', exact: true })
      .click();
    const img = page.getByRole('img', { name: 'pixel.png' });
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1);
    await page.getByRole('button', { name: 'Файлы', exact: true }).last().click();

    await input.fill('@src/math.js что тут?');
    await input.press('Enter');
    await expect.poll(() => box.calls().at(-1)?.prompt ?? '').toContain(`- ${path.join(box.repo, 'src', 'math.js')}`);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('Git: переключение ветки и новая ветка из списка веток; мешающая правка — окно «Отмена» / «Перенести правки»', async () => {
  const box = makeSandbox();
  box.git('checkout', '-qb', 'feature');
  fs.writeFileSync(path.join(box.repo, 'src/math.js'), 'export const add = (a, b) => b + a;\n');
  box.git('commit', '-qam', 'Фича');
  box.git('checkout', '-q', 'main');
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты', exact: true }).click();
    await openRepoProject(page);
    await page.getByRole('tab', { name: 'Git' }).click();
    await page.getByRole('button', { name: /main · веток: 2/ }).click();
    const branches = page.getByRole('list', { name: 'Ветки' });
    // У текущей кнопки нет.
    await expect(branches.getByRole('button', { name: 'Переключиться на main' })).toHaveCount(0);
    const feature = branches.getByRole('listitem').filter({ hasText: 'feature' });
    await feature.hover();
    await feature.getByRole('button', { name: 'Переключиться на feature' }).click();
    await expect(page.getByRole('button', { name: /feature · веток: 2/ })).toBeVisible();
    expect(box.git('branch', '--show-current').toString().trim()).toBe('feature');
    await expect(branches.getByRole('listitem').filter({ hasText: 'feature' })).toContainText('открыта');

    // Новая ветка — от текущего коммита, сразу открыта.
    await branches.getByRole('textbox', { name: 'Имя новой ветки' }).fill('hotfix/login');
    await branches.getByRole('button', { name: 'Создать' }).click();
    await expect(page.getByRole('button', { name: /hotfix\/login · веток: 3/ })).toBeVisible();
    expect(box.git('branch', '--show-current').toString().trim()).toBe('hotfix/login');
    await expect(branches.getByRole('textbox', { name: 'Имя новой ветки' })).toHaveValue('');

    // Правка, которую переключение на main затёрло бы, — окно: «Отмена» ничего не меняет, «Перенести правки» —
    // stash, переключение и правка обратно уже на main.
    fs.writeFileSync(path.join(box.repo, 'src/math.js'), 'export const add = 0;\n');
    const main = branches.getByRole('listitem').filter({ hasText: /^main/ });
    await main.hover();
    await main.getByRole('button', { name: 'Переключиться на main' }).click();
    const dialog = page.getByRole('dialog', { name: 'Незакоммиченные правки' });
    await expect(dialog).toContainText('Переключиться на main?');
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-git-switch.png') });
    await dialog.getByRole('button', { name: 'Отмена' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(branches.getByRole('alert')).toHaveCount(0);
    expect(box.git('branch', '--show-current').toString().trim()).toBe('hotfix/login');
    await main.hover();
    await main.getByRole('button', { name: 'Переключиться на main' }).click();
    await dialog.getByRole('button', { name: 'Перенести правки' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: /main · веток: 3/ })).toBeVisible();
    expect(box.git('branch', '--show-current').toString().trim()).toBe('main');
    // Правка задевает ту же строку, что отличает ветки: переключились, спорное место помечено, копия — в «Отложено».
    await expect(branches.getByRole('alert')).toContainText('правки конфликтуют');
    expect(fs.readFileSync(path.join(box.repo, 'src/math.js'), 'utf8')).toMatch(/<<<<<<<[\s\S]*export const add = 0;/);
    expect(box.git('stash', 'list').toString()).toContain('перенос правок с hotfix/login на main');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('Git (просмотр): ветки, история с графом и дифф коммита — на странице проекта и в чате', async () => {
  const box = makeSandbox();
  // Ветка с одним коммитом поверх main и слияние — чтобы в графе были две линии.
  box.git('checkout', '-qb', 'feature');
  fs.writeFileSync(path.join(box.repo, 'src/feature.js'), 'export const f = 1;\n');
  box.git('add', '-A');
  box.git('commit', '-qm', 'Фича');
  box.git('checkout', '-q', 'main');
  fs.writeFileSync(path.join(box.repo, 'src/math.js'), 'export const add = (a, b) => a + b + 0;\n');
  box.git('commit', '-qam', 'Правка в main');
  box.git('checkout', '-qb', 'later');
  fs.writeFileSync(path.join(box.repo, 'later.txt'), 'потом\n');
  box.git('add', '-A');
  box.git('commit', '-qm', 'Позже');
  box.git('checkout', '-q', 'main');
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты', exact: true }).click();
    await openRepoProject(page);
    await page.getByRole('tab', { name: 'Git' }).click();
    const log = page.getByRole('list', { name: 'История коммитов' });
    await expect(log.getByRole('listitem')).toHaveCount(4);
    // Первый коммит репозитория — внизу: родители ниже детей.
    await expect(log.getByRole('listitem').last()).toContainText('Начало');
    await expect(page.locator('.git-graph circle')).toHaveCount(4);

    // Ветки: текущая, отставание и опережение относительно main.
    await page.getByRole('button', { name: /main · веток: 3/ }).click();
    const branches = page.getByRole('list', { name: 'Ветки' });
    await expect(branches.getByRole('listitem').filter({ hasText: 'later' })).toContainText('↑1 ↓0');
    await expect(branches.getByRole('listitem').filter({ hasText: 'feature' })).toContainText('↑1 ↓1');
    // Ревью — у веток со своими коммитами; у основной его нет.
    await expect(branches.getByRole('button', { name: 'Ревью ветки feature' })).toBeVisible();
    await expect(branches.getByRole('button', { name: 'Ревью ветки main' })).toHaveCount(0);
    await branches.getByRole('listitem').filter({ hasText: 'feature' }).getByRole('button', { name: 'feature', exact: true }).click();
    await expect(log.locator('.git-row.is-marked')).toContainText('Фича');
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-git.png') });

    // Коммит — его дифф.
    await log.getByRole('listitem').filter({ hasText: 'Правка в main' }).click();
    await expect(page.locator('.git-commit-title')).toHaveText('Правка в main');
    await expect(page.locator('.git-diff')).toContainText('math.js');
    await page.getByRole('button', { name: 'История' }).click();
    await expect(log).toBeVisible();

    // В чате — та же вкладка.
    await page.getByRole('button', { name: 'Чат', exact: true }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('привет');
    await input.press('Enter');
    await expect(page.locator('.chat-msg.is-assistant')).toBeVisible();
    const gitRail = page.getByRole('navigation', { name: 'Вкладки панели' }).getByRole('button', { name: 'Git' });
    await gitRail.hover();
    await expect(page.getByRole('tooltip', { name: /^Git \((⌘|Ctrl\+)4\)$/ })).toBeVisible();
    await gitRail.click();
    const sideLog = page.locator('.chat-side').getByRole('list', { name: 'История коммитов' });
    await expect(sideLog.getByRole('listitem')).toHaveCount(4);

    // «Ревью» у коммита — новая задача сразу в режиме ревью кода с этим коммитом.
    await sideLog.getByRole('listitem').filter({ hasText: 'Правка в main' }).click();
    await page.getByRole('button', { name: 'Ревью', exact: true }).click();
    await expect(page.getByRole('radio', { name: 'Ревью кода', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('radiogroup', { name: 'Что проверить' }).getByRole('radio', { name: 'Коммит' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Коммит' }).last()).toContainText('Правка в main');
    await expect(page.getByRole('button', { name: 'Запустить прогон' })).toBeEnabled();
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: уровень рассуждений — в меню модели, виден на кнопке и уходит claude флагом --effort', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const picker = page.getByRole('button', { name: 'Агент и модель' });
    // По умолчанию — как в CLI: флаг не передаётся, на кнопке уровня нет.
    await expect(picker).not.toContainText('high');
    await picker.click();
    const bar = page.getByRole('radiogroup', { name: 'Уровень рассуждений' });
    await expect(bar.getByRole('radio', { name: 'CLI', exact: true })).toHaveAttribute('aria-checked', 'true');
    // Уровень выбирается, не закрывая меню: можно тут же выбрать и модель.
    await bar.getByRole('radio', { name: 'high', exact: true }).click();
    await expect(bar.getByRole('radio', { name: 'high', exact: true })).toHaveAttribute('aria-checked', 'true');
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-chat-effort.png') });
    await page.keyboard.press('Escape');
    await expect(bar).toBeHidden();
    await expect(picker).toContainText('high');

    const input = page.locator('.chat-compose textarea');
    await input.fill('подумай');
    await input.press('Enter');
    await expect(page.locator('.chat-msg.is-user')).toContainText('подумай');
    await expect.poll(() => box.calls().at(-1)?.args.join(' ') ?? '').toContain('--effort high');

    // В настройках — тот же ряд кнопок у каждой роли на claude.
    await page.getByRole('button', { name: 'Настройки' }).click();
    await page.getByRole('tab', { name: 'Модели' }).click();
    await expect(
      page.getByRole('radiogroup', { name: 'Уровень рассуждений: Исполнитель' }).getByRole('radio', { name: 'CLI', exact: true }),
    ).toHaveAttribute('aria-checked', 'true');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('проект: кнопка «Чат» открывает новый чат с этим проектом, а на «Обзоре» — чаты проекта', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Чат', exact: true }).click();
    // Проект уже выбран — не нужно искать его в списке.
    await expect(page.getByRole('button', { name: 'Проект', exact: true })).toContainText('demo');
    await expect(page.getByRole('heading', { name: /Спросите о demo/ })).toBeVisible();

    const input = page.locator('.chat-compose textarea');
    await input.fill('что тут?');
    await input.press('Enter');
    await expect(page.locator('.chat-msg.is-user')).toContainText('что тут?');

    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    // Чаты проекта — на вкладке «Статистика».
    await page.getByRole('tab', { name: 'Статистика' }).click();
    const chats = page.locator('.overview-chats');
    await expect(chats.getByRole('button')).toHaveCount(1);
    await chats.getByRole('button').click();
    await expect(page.locator('.chat-msg.is-user')).toContainText('что тут?');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('боковая панель: «Проекты» раскрывает последние проекты и «Все проекты»', async () => {
  const box = makeSandbox();
  // Подключённый проект — как после настройки команд.
  fs.mkdirSync(path.join(box.profile, 'data'), { recursive: true });
  fs.writeFileSync(
    path.join(box.profile, 'data', 'projects.json'),
    JSON.stringify({
      [box.repo]: {
        setupCommand: '',
        lintCommand: '',
        testCommand: '',
        notes: { setup: '', lint: '', test: '' },
        updatedAt: new Date().toISOString(),
      },
    }),
  );
  const l = await launch(box);
  const { page } = l;
  try {
    const projects = page.getByRole('button', { name: 'Проекты', exact: true });
    await expect(projects).toHaveAttribute('aria-haspopup', 'menu');
    await projects.click();
    const menu = page.getByRole('menu', { name: 'Последние проекты' });
    await menu.getByRole('menuitem', { name: /demo/ }).click();
    await expect(page.getByRole('tab', { name: 'Обзор' })).toBeVisible();
    await expect(menu).toHaveCount(0);
    if (process.env.PURPLEFLOW_SHOTS) {
      await projects.click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(box.root, '..', 'pf-side-projects.png') });
      await page.locator('.side-create-scrim').click();
    }

    await projects.click();
    await menu.getByRole('menuitem', { name: 'Все проекты' }).click();
    // На экране проектов «Новый проект» бывает и в шапке, и в списке.
    await expect(page.getByRole('button', { name: 'Новый проект', exact: true }).first()).toBeVisible();
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: «Указать элемент» в браузере — правка у элемента, набор уходит агенту с описаниями элементов', async () => {
  const page0 = `<!doctype html><html><body style="margin:0;font:16px sans-serif">
    <main><section class="hero"><a class="btn btn-primary" href="/signup" style="display:inline-block;margin:120px;padding:20px 40px;background:#fcc">Создать</a></section></main>
    <script>document.querySelector('a').addEventListener('click', () => { document.title = 'clicked'; });</script>
  </body></html>`;
  const server = http.createServer((_q, r) => r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page0));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('Привет');
    await page.keyboard.press('Enter');
    await expect(page.locator('.chat-msg.is-assistant')).toBeVisible({ timeout: 30_000 });

    await page.getByRole('navigation', { name: 'Вкладки панели' }).getByRole('button', { name: 'Браузер' }).click();
    const side = page.getByRole('region', { name: 'Код и браузер' });
    await side.getByLabel('Адрес').fill(`127.0.0.1:${port}`);
    await side.getByRole('button', { name: 'Открыть адрес' }).click();
    const view = side.locator('webview');
    await expect(view).toBeVisible();
    // Ждём, пока страница внутри webview загрузится.
    await expect
      .poll(() => view.evaluate((w: Electron.WebviewTag) => !w.isLoading() && w.getURL()), { timeout: 15_000 })
      .toContain(String(port));

    await input.fill('Сделай кнопку синей');
    await side.getByRole('button', { name: 'Указать элемент' }).click();
    await expect(side.getByText(/Наведите на элемент/)).toBeVisible();
    // Кнопка на странице — с отступом 120 px от угла webview; клик выбирает её, а не нажимает.
    const vb = (await view.boundingBox())!;
    await page.mouse.move(vb.x + 150, vb.y + 140);
    await page.mouse.move(vb.x + 160, vb.y + 145);
    await page.mouse.click(vb.x + 160, vb.y + 145);

    // У элемента — окно правки с коротким чипом; Enter добавляет правку в набор и снова включает выбор.
    const pop = page.getByRole('dialog', { name: 'Правка элемента' });
    await expect(pop.locator('.msg-chip.is-pick')).toHaveText('⌖Ссылка «Создать»');
    await expect(pop.getByLabel('Что поменять')).toBeFocused();
    await page.keyboard.type('сделай синей');
    await page.keyboard.press('Enter');
    await expect(pop).toHaveCount(0);
    await expect(side.getByText(/Наведите на элемент/)).toBeVisible();
    await side.getByRole('button', { name: 'Указать элемент' }).click();
    await expect(side.getByText(/Наведите на элемент/)).toBeHidden();
    // Клик ушёл в выбор, а не в обработчик страницы.
    expect(await view.evaluate((w: Electron.WebviewTag) => w.getTitle())).not.toBe('clicked');

    // Набор — одним сообщением; набранное в поле остаётся. Агенту — правка и полное описание элемента.
    const tray = side.getByRole('region', { name: 'Набор правок' });
    await expect(tray.locator('.pick-edits-count')).toHaveText('1');
    await tray.getByRole('button', { name: 'Отправить', exact: true }).click();
    await expect.poll(() => box.calls().at(-1)?.prompt ?? '').toContain('— Элементы со страницы —');
    const prompt = box.calls().at(-1)!.prompt;
    expect(prompt).toContain('Правка на странице:\n1. ⌖Ссылка «Создать» — сделай синей');
    expect(prompt).toMatch(/Элемент на странице 127\.0\.0\.1:\d+: <a\.btn\.btn-primary> «Создать»/);
    expect(prompt).toContain('- селектор: main > section.hero > a.btn.btn-primary');
    expect(prompt).toContain('- ссылка: /signup');
    await expect(input).toHaveValue('Сделай кнопку синей');
    const bubble = page.locator('.chat-msg.is-user').last();
    await expect(bubble.locator('.msg-chip.is-pick')).toHaveText('⌖Ссылка «Создать»');
    await expect(bubble).not.toContainText('Элементы со страницы');
  } finally {
    await quit(l);
    box.cleanup();
    server.close();
  }
});

test('чат: вкладка «Запуск» — старт, вывод сервера, браузер и стоп без просьб агенту', async () => {
  const box = makeSandbox();
  fs.writeFileSync(
    path.join(box.repo, 'server.cjs'),
    "const http = require('http');\nconsole.log('сервер стартует');\nhttp.createServer((q, s) => { console.log('запрос ' + q.url); s.end('<h1>demo app</h1>'); }).listen(process.env.PORT, '127.0.0.1');\n",
  );
  const l = await launch(box);
  const { page } = l;
  try {
    await page.evaluate(
      (repo) =>
        (
          window as unknown as { purpleflow: { core: { saveProjectConfig(dir: string, cfg: object): Promise<unknown> } } }
        ).purpleflow.core.saveProjectConfig(repo, {
          setupCommand: '',
          lintCommand: '',
          testCommand: '',
          runCommand: 'node server.cjs',
          appUrl: 'http://127.0.0.1:{port}/',
          notes: { setup: '', lint: '', test: '' },
        }),
      box.repo,
    );
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await page.getByRole('button', { name: 'Проект', exact: true }).click();
    await page.getByRole('option', { name: /Выбрать папку/ }).click();
    await page.locator('.chat-compose textarea').fill('Привет');
    await page.keyboard.press('Enter');
    await expect(page.locator('.chat-msg.is-assistant')).toBeVisible({ timeout: 30_000 });

    const side = page.getByRole('region', { name: 'Код и браузер' });
    const toRun = () => page.getByRole('navigation', { name: 'Вкладки панели' }).getByRole('button', { name: 'Запуск приложения' }).click();
    await toRun();
    await expect(side.getByRole('status')).toHaveText('Не запущено');
    await expect(side.getByText('node server.cjs')).toBeVisible();

    await side.getByRole('button', { name: 'Запустить' }).click();
    await expect(side.getByRole('status')).toHaveText('Работает', { timeout: 30_000 });
    await expect(side.getByLabel('Вывод сервера')).toContainText('сервер стартует');
    const url = (await side.locator('.chat-run-code').nth(1).textContent())!;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(await (await fetch(url)).text()).toContain('demo app');
    // Вывод обновляется, пока сервер работает.
    await expect(side.getByLabel('Вывод сервера')).toContainText('запрос /');

    await side.getByRole('button', { name: 'В браузере' }).click();
    await expect(side.locator('webview')).toBeVisible();
    await toRun();
    await side.getByRole('button', { name: 'Остановить', exact: true }).click();
    await expect(side.getByRole('status')).toHaveText('Не запущено');
    await expect
      .poll(() =>
        fetch(url).then(
          () => 'up',
          () => 'down',
        ),
      )
      .toBe('down');
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат на agy в «Правках»: агент просит разрешение — карточка с командой, ответ уходит агенту', async () => {
  const pre = makeSandbox();
  const agyLog = path.join(pre.root, 'agy.jsonl');
  const agy = path.join(pre.root, 'bin', 'agy');
  fs.writeFileSync(agy, `#!/bin/sh\nFAKE_AGY_LOG="${agyLog}" exec "${process.execPath}" "${path.join(__dirname, 'fake-agy.mjs')}" "$@"\n`, {
    mode: 0o755,
  });
  const settingsFile = path.join(pre.profile, 'settings.json');
  const cur = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  fs.writeFileSync(
    settingsFile,
    JSON.stringify({
      ...cur,
      toolPaths: { ...cur.toolPaths, agy },
      enabledAgents: ['claude', 'agy'],
      agents: { ...cur.agents, executor: 'agy' },
    }),
  );
  const l = await launch(pre);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('Отправь ветку');
    await input.press('Enter');

    const card = page.getByRole('group', { name: 'Агент просит разрешение' });
    await expect(card).toBeVisible();
    await expect(card.locator('.chat-permission-cmd')).toHaveText('git push origin main');
    if (process.env.PURPLEFLOW_SHOTS) {
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(pre.root, '..', 'pf-chat-permission.png') });
    }
    await card.getByRole('button', { name: 'Разрешать в этом чате' }).click();
    const answer = page.locator('.chat-msg.is-assistant').last();
    await expect(answer).toContainText('Отправил ветку.');
    await expect(answer.locator('.chat-permission-done')).toContainText('Разрешено в этом чате');
    await expect(card).toHaveCount(0);
    // Разрешение — не отказ песочницы: карточки полного доступа нет.
    await expect(page.getByRole('button', { name: 'Дать доступ и повторить' })).toHaveCount(0);
    const answers = fs
      .readFileSync(agyLog, 'utf8')
      .trim()
      .split('\n')
      .map((x) => JSON.parse(x));
    expect(answers.at(-1).answer.outcome.optionId).toBe('allow');
  } finally {
    await quit(l);
    pre.cleanup();
  }
});

test('чат: папка в контексте — значок над полем, агенту путь и --add-dir; папку можно убрать', async () => {
  const box = makeSandbox();
  const docs = path.join(box.root, 'docs');
  fs.mkdirSync(docs);
  const l = await launch(box);
  const { page } = l;
  try {
    await l.app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as typeof dialog.showOpenDialog;
    }, docs);
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await page.getByRole('button', { name: 'Добавить папку в контекст' }).click();
    const chip = page.locator('.chat-file.is-dir');
    await expect(chip).toHaveText('docs');
    await expect(chip).toHaveAttribute('title', docs);
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-chat-dir.png') });

    const input = page.locator('.chat-compose textarea');
    await input.fill('Что в документации?');
    await input.press('Enter');
    await expect(page.locator('.chat-msg.is-assistant').last()).not.toBeEmpty();
    const call = box.calls().find((c) => /Что в документации/.test(c.prompt))!;
    expect(call.prompt).toContain(`- ${docs}`);
    expect(call.args.join(' ')).toContain(`--add-dir ${docs}`);
    // Папка остаётся в чате и после отправки; убрать — кнопкой на значке.
    await expect(chip).toBeVisible();
    await page.getByRole('button', { name: 'Убрать папку docs из контекста' }).click();
    await expect(chip).toHaveCount(0);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('боковая панель: «Все · Чаты · Задачи» фильтруют историю, выбор запоминается', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('фильтр истории');
    await input.press('Enter');
    await expect(page.locator('.chat-msg.is-assistant')).toBeVisible({ timeout: 30_000 });

    const history = page.getByRole('navigation', { name: 'История' });
    const filter = page.locator('.side-filter');
    await expect(filter.getByRole('tab', { name: 'Все' })).toHaveAttribute('aria-selected', 'true');
    await expect(history).toContainText('фильтр истории');
    await filter.getByRole('tab', { name: 'Задачи' }).click();
    await expect(history).toContainText('Задач пока нет.');
    await expect(history).not.toContainText('фильтр истории');
    await filter.getByRole('tab', { name: 'Чаты' }).click();
    await expect(history).toContainText('фильтр истории');
    // Неактивные вкладки — значками, у выбранной — подпись.
    await expect(filter.getByRole('tab', { name: 'Все' }).locator('.tab-label')).toBeHidden();
    await expect(filter.getByRole('tab', { name: 'Чаты' }).locator('.tab-label')).toBeVisible();
    // Поиск — круглой кнопкой: нет совпадений — «Ничего не нашлось», Esc закрывает и очищает.
    await filter.getByRole('button', { name: 'Поиск по истории' }).click();
    const search = page.getByRole('searchbox', { name: 'Поиск по истории' });
    await expect(search).toBeFocused();
    await search.fill('несуществующий');
    await expect(history).toContainText('Ничего не нашлось.');
    await search.fill('ФИЛЬТР');
    await expect(history).toContainText('фильтр истории');
    await search.fill('xyz');
    await search.press('Escape');
    await expect(search).toHaveCount(0);
    await expect(history).toContainText('фильтр истории');
    // ⌘⇧F / Ctrl+Shift+F — снова поиск (⌘K теперь палитра команд).
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+f' : 'Control+Shift+f');
    await expect(search).toBeFocused();
    await search.press('Escape');
    // Ширина панели тянется за край и запоминается.
    const side = page.locator('aside.side');
    const before = (await side.boundingBox())!.width;
    const grip = (await page.getByRole('separator', { name: 'Ширина панели' }).boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + 100, grip.y + grip.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await side.boundingBox())!.width).toBeGreaterThan(before + 80);
    if (process.env.PURPLEFLOW_SHOTS) {
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(box.root, '..', 'pf-side-filter.png') });
    }
    // После перезапуска окна — та же вкладка.
    await page.reload();
    await expect(page.locator('.side-filter').getByRole('tab', { name: 'Чаты' })).toHaveAttribute('aria-selected', 'true');
    await expect.poll(async () => (await page.locator('aside.side').boundingBox())!.width).toBeGreaterThan(before + 80);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('история: удалить выбранный чат после подтверждения в меню', async () => {
  const box = makeSandbox();
  const dir = path.join(box.profile, 'data', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  for (const [id, title] of [
    ['keep', 'Открытый чат'],
    ['remove', 'Чат для удаления'],
  ]) {
    const chat = { id, title, agent: 'claude', model: '', edits: false, createdAt: at, updatedAt: at, messages: [] };
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(chat));
  }
  const l = await launch(box);
  const { page } = l;
  try {
    const history = page.getByRole('navigation', { name: 'История' });
    const keep = history.getByRole('button', { name: /Открытый чат/ });
    const remove = history.getByRole('button', { name: /Чат для удаления/ });
    const menu = page.getByRole('menu', { name: 'Чат для удаления' });
    await keep.click();
    await expect(keep).toHaveClass(/is-on/);
    await remove.click({ button: 'right' });
    const item = menu.getByRole('menuitem', { name: 'Удалить', exact: true });
    // Фокус — на первом пункте («Закрепить»), к «Удалить» — стрелками: оно последнее, ↑ идёт по кругу.
    await expect(menu.getByRole('menuitem', { name: 'Закрепить' })).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(item).toBeFocused();
    const confirm = menu.getByRole('menuitem', { name: 'Удалить чат?' });
    await page.keyboard.down('Enter');
    await expect(confirm).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(confirm).toBeFocused();
    await expect(remove).toBeVisible();
    await expect(keep).toHaveClass(/is-on/);
    await page.keyboard.press('Tab');
    await expect(menu).toBeHidden();

    await remove.click({ button: 'right' });
    await item.click();
    await confirm.click();
    await expect(remove).toBeHidden();
    await expect(keep).toHaveClass(/is-on/);
    expect(fs.existsSync(path.join(dir, 'remove.json'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'keep.json'))).toBe(true);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('клавиатура: палитра команд, справка по клавишам, новый чат и поиск по истории', async () => {
  const box = makeSandbox();
  const dir = path.join(box.profile, 'data', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  const chat = {
    id: 'kbd',
    title: 'Разбор миграций',
    agent: 'claude',
    model: '',
    edits: false,
    createdAt: at,
    updatedAt: at,
    messages: [],
  };
  fs.writeFileSync(path.join(dir, 'kbd.json'), JSON.stringify(chat));
  const l = await launch(box);
  const { page } = l;
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  try {
    const history = page.getByRole('navigation', { name: 'История' });
    const row = history.getByRole('button', { name: /Разбор миграций/ });
    await expect(row).toBeVisible();

    // ⌘K — палитра: поле в фокусе, пустой запрос — действия с подсказками клавиш и свежая история.
    await page.keyboard.press(`${mod}+k`);
    const palette = page.getByRole('dialog', { name: 'Команды и поиск' });
    const input = palette.getByRole('combobox', { name: 'Команда или поиск' });
    await expect(input).toBeFocused();
    await expect(palette.getByRole('option', { name: /Новый чат/ })).toContainText(process.platform === 'darwin' ? '⌘N' : 'Ctrl+N');
    await expect(palette.getByRole('option', { name: /Разбор миграций/ })).toBeVisible();
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-palette.png') });
    // Поиск и Enter — открыть чат.
    await input.fill('миграц');
    await expect(palette.getByRole('option')).toHaveCount(1);
    await input.press('Enter');
    await expect(palette).toBeHidden();
    await expect(row).toHaveClass(/is-on/);

    // ⌘2 — вкладка «Файлы» в панели чата, ещё раз — закрыть. ⌘3 («Изменения») в чате без проекта ничего не делает.
    const rail = page.getByRole('complementary', { name: 'Панель чата' });
    const files = rail.getByRole('button', { name: 'Файлы чата' });
    await page.keyboard.press(`${mod}+2`);
    await expect(files).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press(`${mod}+2`);
    await expect(files).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press(`${mod}+3`);
    await expect(rail.getByRole('button', { pressed: true })).toHaveCount(0);
    await page.keyboard.press(`${mod}+1`);
    await expect(rail.getByRole('button', { name: 'Сессия' })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press(`${mod}+1`);

    // Стрелками — к вкладке настроек.
    await page.keyboard.press(`${mod}+k`);
    await input.fill('настройки модели');
    await input.press('ArrowDown');
    await input.press('ArrowUp');
    await input.press('Enter');
    await expect(page.getByRole('tab', { name: 'Модели' })).toHaveAttribute('aria-selected', 'true');

    // Esc закрывает палитру; ⌘K ещё раз — тоже.
    await page.keyboard.press(`${mod}+k`);
    await expect(palette).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await page.keyboard.press(`${mod}+k`);
    await page.keyboard.press(`${mod}+k`);
    await expect(palette).toBeHidden();

    // ⌘/ — справка: все сочетания; из неё же Esc.
    await page.keyboard.press(`${mod}+Slash`);
    const help = page.getByRole('dialog', { name: 'Горячие клавиши' });
    await expect(help).toContainText('Новая задача');
    await expect(help).toContainText('Отметить файл просмотренным');
    await expect(help.getByRole('region', { name: 'Панель чата' })).toContainText('Терминал');
    if (process.env.PURPLEFLOW_SHOTS)
      await page.screenshot({ path: path.join(box.root, '..', 'pf-keys-help.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(help).toBeHidden();
    // Справка открывается и кнопкой в панели.
    await page.getByRole('button', { name: 'Горячие клавиши' }).click();
    await expect(help).toBeVisible();
    await page.keyboard.press('Escape');

    // ⌘N — новый чат, ⌘, — настройки, ⌘⇧F — поиск по истории.
    await row.click();
    await page.keyboard.press(`${mod}+n`);
    await expect(page.locator('.side-new')).toHaveClass(/is-on/);
    await expect(row).not.toHaveClass(/is-on/);
    await page.keyboard.press(`${mod}+Comma`);
    await expect(page.getByRole('tab', { name: 'Модели' })).toBeVisible();
    await page.keyboard.press(`${mod}+Shift+f`);
    await expect(page.getByRole('searchbox', { name: 'Поиск по истории' })).toBeFocused();
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('папки и закреплённые: в папку из меню и перетаскиванием, закрепить, свернуть — всё переживает перезапуск', async () => {
  const box = makeSandbox();
  const dir = path.join(box.profile, 'data', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const titles = ['Счета клиентов', 'Релиз 2.0', 'Договор с подрядчиком', 'Просто вопрос'];
  titles.forEach((title, i) => {
    const at = new Date(now - i * 60_000).toISOString();
    const chat = { id: `f${i}`, title, agent: 'claude', model: '', edits: false, createdAt: at, updatedAt: at, messages: [] };
    fs.writeFileSync(path.join(dir, `f${i}.json`), JSON.stringify(chat));
  });
  let l = await launch(box);
  try {
    let page = l.page;
    const history = () => page.getByRole('navigation', { name: 'История' });
    const row = (t: string) => history().getByRole('button', { name: new RegExp(t) });
    const folder = () => history().getByRole('region', { name: 'Папка «Клиенты»' });
    const pinned = () => history().getByRole('region', { name: 'Закреплённые' });
    await expect(row('Счета клиентов')).toBeVisible();

    // Меню записи → «В новую папку»: имя вводится сразу.
    await row('Счета клиентов').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'В новую папку' }).click();
    const name = () => history().getByRole('textbox', { name: 'Название папки' });
    await expect(name()).toBeFocused();
    await name().fill('Клиенты');
    await name().press('Enter');
    await expect(folder().getByRole('button', { name: /Счета клиентов/ })).toBeVisible();

    // Перетаскиванием — тоже в папку.
    await row('Договор с подрядчиком').dragTo(folder().getByRole('button', { name: /^Клиенты/ }));
    await expect(folder().getByRole('button', { name: /Договор с подрядчиком/ })).toBeVisible();
    await expect(folder().locator('.side-folder-count')).toHaveText('2');

    // Закрепить: отдельный раздел сверху, свежие сверху.
    await row('Релиз 2.0').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Закрепить' }).click();
    await expect(pinned().getByRole('button', { name: /Релиз 2\.0/ })).toBeVisible();
    const sections = history().locator('section');
    await expect(sections.first()).toHaveAttribute('aria-label', 'Закреплённые');
    await expect(sections.nth(1)).toHaveAttribute('aria-label', 'Папка «Клиенты»');

    // Свернуть папку: записи скрыты, число видно.
    await folder()
      .getByRole('button', { name: /^Клиенты/ })
      .click();
    await expect(folder().getByRole('button', { name: /^Клиенты/ })).toHaveAttribute('aria-expanded', 'false');
    await expect(row('Счета клиентов')).toBeHidden();
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-folders.png'), animations: 'disabled' });

    // Перезапуск: папка, её состав, свёрнутость и закреплённое — на месте.
    const saved = JSON.parse(fs.readFileSync(path.join(box.profile, 'data', 'history-folders.json'), 'utf8'));
    expect(saved.pinned).toEqual(['chat:f1']);
    expect(Object.keys(saved.placed).sort()).toEqual(['chat:f0', 'chat:f2']);
    await quit(l);
    l = await launch(box);
    page = l.page;
    await expect(folder().getByRole('button', { name: /^Клиенты/ })).toHaveAttribute('aria-expanded', 'false');
    await expect(folder().locator('.side-folder-count')).toHaveText('2');
    await expect(pinned().getByRole('button', { name: /Релиз 2\.0/ })).toBeVisible();
    await folder()
      .getByRole('button', { name: /^Клиенты/ })
      .click();
    await expect(folder().getByRole('button', { name: /Счета клиентов/ })).toBeVisible();

    // Открепить и переименовать папку через её меню.
    await pinned()
      .getByRole('button', { name: /Релиз 2\.0/ })
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Открепить' }).click();
    await expect(pinned()).toHaveCount(0);
    await history().getByRole('button', { name: 'Действия с папкой «Клиенты»' }).click();
    await page.getByRole('menuitem', { name: 'Переименовать' }).click();
    await name().fill('Заказчики');
    await name().press('Enter');
    const renamed = history().getByRole('region', { name: 'Папка «Заказчики»' });
    await expect(renamed.locator('.side-folder-count')).toHaveText('2');

    // Удалить папку: записи возвращаются в историю, сами чаты не удаляются.
    await history().getByRole('button', { name: 'Действия с папкой «Заказчики»' }).click();
    await page.getByRole('menuitem', { name: 'Удалить папку' }).click();
    await page.getByRole('menuitem', { name: /Удалить папку\?/ }).click();
    await expect(renamed).toHaveCount(0);
    for (const t of titles) await expect(row(t)).toBeVisible();
    expect(fs.existsSync(path.join(dir, 'f0.json'))).toBe(true);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('боковая панель: группы по дате или по проектам сворачиваются и запоминаются, длинная история подгружается при прокрутке', async () => {
  const box = makeSandbox();
  // 130 чатов: 30 сегодня в проекте demo, остальные — раньше и без проекта.
  const dir = path.join(box.profile, 'data', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  for (let i = 0; i < 130; i++) {
    const at = new Date(now - (i < 30 ? i * 60_000 : 10 * 86_400_000 + i * 60_000)).toISOString();
    const chat = {
      id: `c${String(i).padStart(3, '0')}`,
      title: `Чат номер ${i}`,
      ...(i < 30 ? { projectPath: box.repo } : {}),
      agent: 'claude',
      model: '',
      edits: false,
      createdAt: at,
      updatedAt: at,
      messages: [],
    };
    fs.writeFileSync(path.join(dir, `${chat.id}.json`), JSON.stringify(chat));
  }
  const l = await launch(box);
  const { page } = l;
  try {
    const history = page.getByRole('navigation', { name: 'История' });
    const rows = history.locator('.side-chat-row');
    const titles = history.locator('.side-group-title');
    // По дате: «Сегодня» раскрыта, «Ранее» по умолчанию свёрнута — с числом записей.
    await expect(titles).toHaveText(['Сегодня', 'Ранее']);
    await expect(rows).toHaveCount(30);
    const earlier = history.getByRole('button', { name: 'Развернуть «Ранее»' });
    await expect(earlier).toHaveAttribute('aria-expanded', 'false');
    await expect(earlier).toContainText('100');
    // Развернули — длинная история рисуется частями: сначала 60 строк, докрутили до низа — следующие.
    await earlier.click();
    await expect(rows).toHaveCount(60);
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(120);
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(130);

    // По проектам: раскрыт только самый свежий проект, остальные свёрнуты.
    await history.getByRole('button', { name: 'Группировать историю' }).click();
    await page.getByRole('option', { name: 'По проектам' }).click();
    await expect(titles).toHaveText(['demo', 'Без проекта']);
    await expect(rows).toHaveCount(30);
    // В группе проекта под названием — дата, а не проект.
    await expect(rows.first().locator('.side-run-project')).toHaveText(/^сегодня, \d\d:\d\d$/);
    if (process.env.PURPLEFLOW_SHOTS) {
      await history.evaluate((n) => n.scrollTo(0, 0));
      await page.mouse.move(700, 600);
      await page.waitForTimeout(500);
      await page.locator('aside.side').screenshot({ path: path.join(box.root, '..', 'pf-side-group.png') });
    }
    // Шеврон сворачивает проект; выбор и группировка запоминаются.
    await history.getByRole('button', { name: 'Свернуть «demo»' }).click();
    await expect(rows).toHaveCount(0);
    await page.reload();
    const after = page.getByRole('navigation', { name: 'История' });
    await expect(after.locator('.side-group-title').first()).toHaveText('demo');
    await expect(after.getByRole('button', { name: 'Развернуть «demo»' })).toHaveAttribute('aria-expanded', 'false');
    await expect(after.locator('.side-chat-row')).toHaveCount(0);
    if (process.env.PURPLEFLOW_SHOTS)
      await page.locator('aside.side').screenshot({ path: path.join(box.root, '..', 'pf-side-group-collapsed.png') });
    // Название проекта — «Что делаем?» в нём: новое — в этом проекте, «Продолжить» — только его записи.
    await after.locator('.side-plain-title', { hasText: 'demo' }).click();
    const scope = page.getByRole('navigation', { name: 'Проект' });
    await expect(scope).toContainText('demo');
    await expect(page.locator('.home-recent-sub').first()).toContainText('demo');
    await expect(page.locator('.home-recent li')).toHaveCount(5);
    if (process.env.PURPLEFLOW_SHOTS) {
      await page.waitForTimeout(700);
      await page.screenshot({ path: path.join(box.root, '..', 'pf-home-project.png') });
    }
    await scope.getByRole('button', { name: 'Без привязки к проекту' }).click();
    await expect(scope).toHaveCount(0);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: очередь — тонкие полоски над полем: изменить, убрать, отправить сейчас', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('Подумай ДОЛГИЙ_ОТВЕТ');
    await input.press('Enter');
    // Пока агент отвечает — ⌘↵ ставит в очередь.
    await expect(page.getByRole('button', { name: 'Остановить ответ' })).toBeVisible();
    for (const t of ['Первое в очереди', 'Второе в очереди']) {
      await input.fill(t);
      await input.press('ControlOrMeta+Enter');
    }
    // Несколько в очереди — одна полоска «2 сообщения в очереди» с началом первого; нажал — раскрылся список.
    const queue = page.getByRole('group', { name: 'Очередь сообщений' });
    const head = queue.getByRole('button', { name: /сообщения в очереди/ });
    const rows = queue.getByRole('listitem');
    await expect(head).toContainText('2 сообщения в очереди');
    await expect(head).toContainText('Первое в очереди');
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await expect(rows).toHaveCount(0);
    await head.click();
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toContainText('Второе в очереди');
    // В ленте их нет — только очередь.
    await expect(page.locator('.chat-msg.is-user')).not.toContainText(['Первое в очереди']);
    // Изменить — текст обратно в поле, из очереди ушло; осталось одно — одной строкой с действиями.
    await rows.nth(1).getByRole('button', { name: 'Изменить' }).click();
    await expect(input).toHaveValue('Второе в очереди');
    await expect(queue).toContainText('1 сообщение в очереди');
    await expect(head).toHaveCount(0);
    await expect(queue.getByRole('button', { name: 'Убрать из очереди' })).toHaveCount(1);
    await input.press('ControlOrMeta+Enter');
    // Снова два — список свёрнут; раскрыли и убрали второе.
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await head.click();
    await rows.nth(1).getByRole('button', { name: 'Убрать из очереди' }).click();
    await expect(queue).toContainText('1 сообщение в очереди');
    // «Отправить сейчас» у второго — ответ прерывается, уходит именно оно; потом, отдельным ходом, первое.
    await input.fill('Третье в очереди');
    await input.press('ControlOrMeta+Enter');
    await head.click();
    await expect(rows).toHaveCount(2);
    await rows.nth(1).getByRole('button', { name: 'Отправить сейчас' }).click();
    const users = page.locator('.chat-msg.is-user');
    await expect(users.last()).toContainText('Третье в очереди', { timeout: 15_000 });
    // Первое не ушло вместе с ним — ждёт своего хода.
    await expect(queue).toContainText('1 сообщение в очереди');
    await expect(queue).toContainText('Первое в очереди');
    await expect(users).toHaveCount(2);
    // Ответ на третье остановлен — первое уходит отдельным ходом, за третьим и его ответом.
    await page.getByRole('button', { name: 'Остановить ответ' }).click();
    await expect(queue).toBeHidden({ timeout: 15_000 });
    await expect(users).toHaveCount(3);
    await expect(users.last()).toContainText('Первое в очереди');
    const order = await page
      .locator('.chat-msg')
      .evaluateAll((els) => els.map((e) => (e.classList.contains('is-user') ? 'u' : 'a')).join(''));
    expect(order).toMatch(/^uauau/);
    await expect(page.locator('.chat-msg.is-user')).not.toContainText(['Второе в очереди']);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('чат: агент поднимает приложение проекта инструментами (а не своим сервером), команда запоминается в проекте', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await page.getByRole('button', { name: 'Проект', exact: true }).click();
    await page.getByRole('option', { name: /Выбрать папку/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('Проверь вёрстку ПОДНИМИ_ПРИЛОЖЕНИЕ');
    await input.press('Enter');
    const answer = page.locator('.chat-msg.is-assistant').last();
    await expect(answer).toContainText('Стоп: Остановлено.', { timeout: 60_000 });
    await expect(answer).toContainText('Инструменты: app_start,app_status,app_logs,app_stop');
    await expect(answer).toContainText('До: Приложение не запущено');
    await expect(answer).toContainText('Без команды: В настройках проекта нет команды запуска и адреса');
    await expect(answer).toContainText(/Запуск: Приложение запущено: http:\/\/127\.0\.0\.1:\d+/);
    await expect(answer).toContainText('Страница: привет от приложения');
    await expect(answer).toContainText('Повтор: тот же адрес');
    // Команда и адрес — в настройках проекта: кнопка «Запуск» у человека теперь тоже знает, что запускать.
    const cfg = await page.evaluate(
      (repo) =>
        (window as unknown as { purpleflow: { core: { getProjectConfig(p: string): Promise<unknown> } } }).purpleflow.core.getProjectConfig(
          repo,
        ),
      box.repo,
    );
    expect(cfg).toMatchObject({ appUrl: 'http://127.0.0.1:{port}' });
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('чат: карточка агента (ui_show) — числа, график, таблица, форма и кнопки; ответ уходит агенту сообщением', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('Покажи КАРТОЧКА');
    await input.press('Enter');
    const answer = page.locator('.chat-msg.is-assistant').first();
    // Неверную карточку агент получил назад с объяснением, верная — в ответе.
    await expect(answer).toContainText('Ошибка: Карточка не показана: blocks[0].series[0].values');
    await expect(answer).toContainText('Показано: Карточка показана. Закончи ход');
    const card = answer.getByRole('region', { name: 'Настройка сервера' });
    await expect(card).toContainText('12 400');
    await expect(card).toContainText('за сутки');
    await expect(card.getByRole('img', { name: /Время ответа: p50 — пн 120 мс/ })).toBeVisible();
    await expect(card.locator('.chat-ui-legend')).toContainText('p95');
    await expect(card.getByRole('table')).toContainText('/api/orders');
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-chat-ui.png') });

    // Обязательное поле пустое — подсказка, ничего не ушло; заполнили — значения агенту одним сообщением.
    await card.getByRole('button', { name: 'Применить' }).click();
    await expect(card.getByRole('alert')).toHaveText('Заполните: Хост');
    await expect(page.locator('.chat-msg.is-user')).toHaveCount(1);
    await card.getByLabel('Хост').fill('api.local');
    await card.getByLabel('Порт').fill('70000');
    await card.getByRole('button', { name: 'Применить' }).click();
    await expect(card.getByRole('alert')).toHaveText('Порт: не больше 65535');
    await card.getByLabel('Порт').fill('8080');
    await card.getByLabel('Прод').check();
    await card.getByLabel('Перезапустить').check();
    await card.getByRole('button', { name: 'Применить' }).click();
    const sent = page.locator('.chat-msg.is-user').last();
    await expect(sent).toContainText('Настройка сервера:');
    await expect(sent).toContainText('- Хост: api.local');
    await expect(sent).toContainText('- Порт: 8080');
    await expect(sent).toContainText('- Среда: Прод (prod)');
    await expect(sent).toContainText('- Перезапустить: да');
    // На карточку уже ответили — только для чтения.
    await expect(card.getByRole('button', { name: 'Применить' })).toHaveCount(0);
    await expect(card.getByLabel('Хост')).toBeDisabled();
    await expect(page.locator('.chat-msg.is-assistant')).toHaveCount(2);

    // Кнопки: нажатие — сообщение со значением кнопки.
    await input.fill('Теперь КАРТОЧКА_КНОПКИ');
    await input.press('Enter');
    const buttons = page.locator('.chat-msg.is-assistant').nth(2).getByRole('region', { name: 'Что дальше' });
    await expect(buttons.locator('strong')).toHaveText('готова');
    await buttons.getByRole('button', { name: 'Выпустить' }).click();
    await expect(page.locator('.chat-msg.is-user').last()).toHaveText('release');
    await expect(buttons.getByRole('button', { name: 'Позже' })).toBeDisabled();

    // Плашка, файл, картинка и варианты с пояснением.
    await input.fill('И КАРТОЧКА_ФАЙЛЫ');
    await input.press('Enter');
    const fix = page.locator('.chat-msg.is-assistant').nth(4).getByRole('region', { name: 'Как чиним' });
    await expect(fix.locator('.chat-ui-note.is-warning')).toContainText('Тесты упали: 2 из 40.');
    const shot = fix.getByRole('img', { name: 'Скриншот страницы' });
    await expect(shot).toBeVisible();
    expect(await shot.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1);
    if (process.env.PURPLEFLOW_SHOTS) await fix.screenshot({ path: path.join(box.root, '..', 'pf-chat-ui-files.png') });
    // Ссылка на файл — вкладка «Файлы» с этим файлом.
    await fix.getByRole('button', { name: /notes\.md:2/ }).click();
    await expect(page.locator('.chat-file-path')).toHaveText('notes.md');
    await expect(page.locator('.chat-file-view')).toContainText('вторая строка');
    await fix.getByRole('button', { name: /Правильно/ }).click();
    await expect(page.locator('.chat-msg.is-user').last()).toHaveText('proper');
    await expect(fix.getByRole('button', { name: /Быстро/ })).toBeDisabled();

    // Кольцо долей, столбцы друг на друге и лёжа.
    await input.fill('И КАРТОЧКА_ГРАФИКИ');
    await input.press('Enter');
    const costs = page.locator('.chat-msg.is-assistant').nth(6).getByRole('region', { name: 'Расходы' });
    await expect(costs.getByRole('img', { name: /По моделям: opus 42 \$ \(51%\)/ })).toBeVisible();
    await expect(costs.locator('.chat-ui-donut-list')).toContainText('gpt-6-luna');
    await expect(costs.getByRole('img', { name: /Токены по дням: вход — пн 120 тыс/ })).toBeVisible();
    await expect(
      costs.getByRole('img', { name: /Самые медленные тесты: Время — e2e\/chat\.spec\.ts › карточка агента 4,2 с/ }),
    ).toBeVisible();
    if (process.env.PURPLEFLOW_SHOTS) await costs.screenshot({ path: path.join(box.root, '..', 'pf-chat-ui-charts.png') });
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('чат: браузер открыт только в своём чате — в других сам не открывается', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    const newChat = async (text: string) => {
      await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
      await page.getByRole('menuitem', { name: /Чат/ }).click();
      await page.locator('.chat-compose textarea').fill(text);
      await page.keyboard.press('Enter');
      await expect(page.locator('.chat-msg.is-assistant')).toBeVisible({ timeout: 30_000 });
    };
    // Прежние версии помнили браузер для всех чатов, а «Код» в чате без проекта подменяли браузером.
    await page.evaluate(() => localStorage.setItem('purpleflow.chatPane', 'browser'));
    await newChat('первый чат');
    const side = page.locator('.chat-panes > .chat-side-body:not([hidden])');
    await expect(side).toHaveCount(0);
    const rail = page.getByRole('navigation', { name: 'Вкладки панели' });
    await rail.getByRole('button', { name: 'Браузер' }).click();
    await expect(side.getByLabel('Адрес')).toBeVisible();
    await page.evaluate(() => localStorage.setItem('purpleflow.chatPane', 'code'));
    await newChat('второй чат');
    await expect(side).toHaveCount(0);
    // Вернулись в первый — браузер там, где его оставили.
    await page.getByRole('navigation', { name: 'История' }).getByText('первый чат').first().click();
    await expect(page.locator('.chat-msg.is-user').first()).toContainText('первый чат');
    await expect(side.getByLabel('Адрес')).toBeVisible();
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('свёрнутая панель: внизу — сколько в работе; клик раскрывает панель', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('Подумай ДОЛГИЙ_ОТВЕТ');
    await input.press('Enter');
    await expect(page.getByRole('button', { name: 'Остановить ответ' })).toBeVisible();
    await page.getByRole('button', { name: /^Скрыть панель/ }).click();
    const counter = page.getByRole('button', { name: 'В работе: 1' });
    await expect(counter).toBeVisible();
    await expect(counter).toHaveAttribute('title', /чаты, где отвечает агент: 1/);
    await counter.click();
    await expect(page.getByRole('button', { name: /^Скрыть панель/ })).toBeVisible();
    // Ответ пришёл — в свёрнутой панели счётчика больше нет.
    await page.getByRole('button', { name: 'Остановить ответ' }).click();
    await page.getByRole('button', { name: /^Скрыть панель/ }).click();
    await expect(page.getByRole('button', { name: /^В работе/ })).toHaveCount(0);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('чат: длинный текст в поле ввода переносится в подложке там же, где в textarea — курсор не уезжает', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    const phrase =
      'Смотрим, мы вчера созванились с Apple по поводу модерации, и нам нужно подготовиться к тому, чтобы отправить им обновление приложения. ';
    // Одинаковые переносы — одинаковая высота текста; заодно и полоса прокрутки у длинного текста не сужает только textarea.
    const same = () =>
      page.evaluate(() => {
        const t = document.querySelector('.chat-compose textarea') as HTMLTextAreaElement;
        const m = document.querySelector('.compose-mirror') as HTMLElement;
        const ls = (e: Element) => getComputedStyle(e).letterSpacing;
        return { spacing: ls(t) === ls(m), heights: [t.scrollHeight, m.scrollHeight] };
      });
    for (const n of [3, 12]) {
      await input.fill(phrase.repeat(n));
      await page.waitForTimeout(300);
      const r = await same();
      expect(r.spacing).toBe(true);
      expect(Math.abs(r.heights[0] - r.heights[1])).toBeLessThanOrEqual(2);
    }
  } finally {
    await quit(l);
  }
});

test('чат: после смены ветки в Git обновляются ветка, файлы и счётчик в «Изменениях»', async () => {
  const box = makeSandbox();
  // На feature файл остаётся на диске, но больше не входит в изменения.
  box.git('checkout', '-qb', 'feature');
  fs.writeFileSync(path.join(box.repo, '.gitignore'), 'notes.md\n');
  box.git('add', '.gitignore');
  box.git('commit', '-qm', 'Игнорировать заметки');
  box.git('checkout', '-q', 'main');
  fs.writeFileSync(path.join(box.repo, 'notes.md'), 'заметки\n');
  fs.appendFileSync(path.join(box.repo, 'src/math.js'), '// правка\n');
  box.git('add', 'src/math.js');
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Чат', exact: true }).click();
    const rail = page.getByRole('complementary', { name: 'Панель чата' });
    const changes = rail.getByRole('button', { name: /^Изменения/ });
    await changes.click();
    const branch = page.locator('.git-sync-branch');
    const files = page.locator('.chat-code .diff-files');
    const message = page.getByRole('textbox', { name: 'Сообщение коммита' });
    await expect(branch).toHaveText('main');
    await expect(files).toContainText('notes.md');
    await expect(changes).toHaveAccessibleName('Изменения: 2');
    await message.fill('Моя правка');

    await branch.click();
    await page.getByRole('button', { name: /main · веток: 2/ }).click();
    const feature = page.getByRole('list', { name: 'Ветки' }).getByRole('listitem').filter({ hasText: 'feature' });
    await feature.hover();
    await feature.getByRole('button', { name: 'Переключиться на feature' }).click();
    await expect(page.getByRole('button', { name: /feature · веток: 2/ })).toBeVisible();
    await changes.click();
    await expect(branch).toHaveText('feature');
    await expect(files).not.toContainText('notes.md');
    await expect(files.getByRole('button', { name: /math\.js/ }).locator('.file-staged')).toBeVisible();
    await expect(changes).toHaveAccessibleName('Изменения: 1');
    await expect(message).toHaveValue('Моя правка');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: «Изменения» — коммит с сообщением от модели, отправка; ветка сверху', async () => {
  const box = makeSandbox();
  // Удалённый репозиторий: main отправлена, отправлять пока нечего.
  const bare = path.join(box.root, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  box.git('remote', 'add', 'origin', bare);
  box.git('push', '-q', '-u', 'origin', 'main');
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Чат', exact: true }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('что тут?');
    await input.press('Enter');
    await expect(page.locator('.chat-msg.is-assistant')).toBeVisible();
    fs.writeFileSync(path.join(box.repo, 'src/math.js'), 'export const add = (a, b) => a - b;\n');
    fs.writeFileSync(path.join(box.repo, 'notes.md'), 'черновик\n');
    const rail = page.getByRole('complementary', { name: 'Панель чата' });
    await rail.getByRole('button', { name: /^Изменения/ }).click();
    await page.getByRole('button', { name: 'Обновить' }).click();
    const code = page.locator('.chat-code');
    await expect(code.locator('.diff-files').getByRole('button', { name: /math\.js/ })).toBeVisible();
    const branch = code.getByRole('button', { name: /^main/ });
    await expect(branch).toBeVisible();
    await expect(code.getByRole('button', { name: /^Отправить/ })).toHaveCount(0);

    // Без сообщения коммитить нельзя; «Придумать» — сообщение от модели по диффу.
    const box2 = code.getByRole('form', { name: 'Коммит' });
    const commitBtn = box2.getByRole('button', { name: /Закоммитить все 2/ });
    await expect(commitBtn).toBeDisabled();
    await box2.getByRole('button', { name: 'Придумать сообщение' }).click();
    const msg = box2.getByRole('textbox', { name: 'Сообщение коммита' });
    await expect(msg).toHaveValue(/^Правка (notes\.md|src\/math\.js)$/);

    // В индексе один файл — коммитится только он.
    const notes = code.locator('.diff-files').getByRole('button', { name: /notes\.md/ });
    await notes.click({ button: 'right' });
    await page
      .getByRole('menu', { name: 'notes.md' })
      .getByRole('menuitem', { name: /Добавить в индекс/ })
      .click();
    await msg.fill('Заметки');
    await box2.getByRole('button', { name: /Закоммитить 1 из индекса/ }).click();
    await expect(code.getByRole('status')).toContainText(/Коммит [0-9a-f]{7,} сделан/);
    await expect(msg).toHaveValue('');
    expect(box.git('log', '-1', '--format=%s')).toBe('Заметки');
    expect(box.git('status', '--porcelain')).toBe('M src/math.js');
    // Впереди на 1 — «Отправить 1».
    await expect(branch).toContainText('↑1 ↓0');
    if (process.env.PURPLEFLOW_SHOTS) {
      await msg.fill('Вычитание вместо сложения');
      await page.screenshot({ path: path.join(box.root, '..', 'pf-commit.png') });
    }

    // Закоммитить и отправить — оба коммита на удалённом.
    await msg.fill('Вычитание вместо сложения');
    await box2.getByRole('button', { name: 'Закоммитить и отправить' }).click();
    await expect(code.getByRole('status')).toContainText('сделан и отправлен');
    await expect(code.getByText('Изменений нет')).toBeVisible();
    expect(execFileSync('git', ['log', '-2', '--format=%s', 'main'], { cwd: bare, encoding: 'utf8' }).trim().split('\n')).toEqual([
      'Вычитание вместо сложения',
      'Заметки',
    ]);
    await expect(code.getByRole('button', { name: /^Отправить/ })).toHaveCount(0);
    // Клик по ветке — вкладка «Git».
    await branch.click();
    await expect(page.getByRole('list', { name: 'История коммитов' })).toBeVisible();
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: «Изменения» — кусок файла в индекс, всё в индекс и обратно, отложить и вернуть, дополнить и отменить коммит, PR', async () => {
  const box = makeSandbox();
  const lines = Array.from({ length: 40 }, (_, i) => `export const v${i + 1} = ${i + 1};`);
  fs.writeFileSync(path.join(box.repo, 'src/long.js'), lines.join('\n') + '\n');
  box.git('add', '-A');
  box.git('commit', '-qm', 'Длинный файл');
  const bare = path.join(box.root, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  box.git('remote', 'add', 'origin', bare);
  box.git('push', '-q', '-u', 'origin', 'main');
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Чат', exact: true }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('что тут?');
    await input.press('Enter');
    await expect(page.locator('.chat-msg.is-assistant')).toBeVisible();
    // Две правки далеко друг от друга — два куска.
    const next = [...lines];
    next[2] = 'export const v3 = 300;';
    next[34] = 'export const v35 = 3500;';
    fs.writeFileSync(path.join(box.repo, 'src/long.js'), next.join('\n') + '\n');
    fs.writeFileSync(path.join(box.repo, 'notes.md'), '# Заметки\n\nчерновик с **важным**\n');
    const rail = page.getByRole('complementary', { name: 'Панель чата' });
    await rail.getByRole('button', { name: /^Изменения/ }).click();
    await page.getByRole('button', { name: 'Обновить' }).click();
    const code = page.locator('.chat-code');
    await code
      .locator('.diff-files')
      .getByRole('button', { name: /long\.js/ })
      .click();

    // Кусок в индекс: только он, вторая правка — вне индекса. Строки Monaco прячет от дерева доступности — ищем по классам.
    const bars = code.locator('.hunk-bar');
    const stageBtn = (i: number) => bars.nth(i).locator('.hunk-btn.is-stage');
    const unstageBtn = (i: number) => bars.nth(i).locator('.hunk-btn.is-unstage');
    await expect(bars).toHaveCount(2);
    await stageBtn(0).click();
    await expect(bars.first()).toContainText('в индексе');
    await expect(unstageBtn(0)).toBeVisible();
    await expect(stageBtn(0)).toHaveCount(0);
    await expect(stageBtn(1)).toBeVisible();
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-hunks.png') });
    const cached = () => box.git('diff', '--cached');
    expect(cached()).toContain('v3 = 300');
    expect(cached()).not.toContain('v35 = 3500');
    await unstageBtn(0).click();
    await expect(stageBtn(0)).toBeVisible();
    expect(cached()).toBe('');

    // Markdown — свёрстанным по «Просмотр»; у кода такой кнопки нет. Выбор держится при переходе между .md.
    const preview = code.getByRole('button', { name: 'Просмотр', exact: true });
    await expect(preview).toHaveCount(0);
    await code
      .locator('.diff-files')
      .getByRole('button', { name: /notes\.md/ })
      .click();
    await preview.click();
    await expect(preview).toHaveAttribute('aria-pressed', 'true');
    const rendered = code.getByLabel('Просмотр Markdown');
    await expect(rendered.getByRole('heading', { name: 'Заметки' })).toBeVisible();
    await expect(rendered.locator('strong')).toHaveText('важным');
    await expect(code.locator('.monaco-diff-editor')).toBeHidden();
    await preview.click();
    await expect(rendered).toHaveCount(0);
    await expect(code.locator('.monaco-diff-editor')).toBeVisible();
    await code
      .locator('.diff-files')
      .getByRole('button', { name: /long\.js/ })
      .click();
    await expect(bars).toHaveCount(2);

    // Всё в индекс и обратно — из меню «Ещё».
    const moreBtn = code.getByRole('button', { name: 'Ещё действия git' });
    const gitMenu = page.getByRole('menu', { name: 'Git' });
    await moreBtn.click();
    await gitMenu.getByRole('menuitem', { name: /Добавить всё в индекс/ }).click();
    await expect.poll(() => box.git('diff', '--cached', '--name-only').split('\n').sort()).toEqual(['notes.md', 'src/long.js']);
    await moreBtn.click();
    await gitMenu.getByRole('menuitem', { name: /Убрать всё из индекса/ }).click();
    await expect.poll(() => box.git('diff', '--cached', '--name-only')).toBe('');

    // Отложить — рабочая копия чистая, в полосе «Отложено 1»; вернуть — правки на месте.
    await moreBtn.click();
    await gitMenu.getByRole('menuitem', { name: /Отложить изменения/ }).click();
    await expect(code.getByText('Изменений нет')).toBeVisible();
    expect(box.git('status', '--porcelain')).toBe('');
    await code.getByRole('button', { name: 'Отложенные изменения' }).click();
    await page
      .getByRole('menu', { name: 'Отложенные изменения' })
      .getByRole('menuitem', { name: /Вернуть/ })
      .click();
    await expect(code.locator('.diff-files').getByRole('button', { name: /notes\.md/ })).toBeVisible();
    await expect(code.getByRole('button', { name: 'Отложенные изменения' })).toHaveCount(0);

    // Коммит, потом дополнить его: сообщение подставляется, коммит один.
    const form = code.getByRole('form', { name: 'Коммит' });
    const msg = form.getByRole('textbox', { name: 'Сообщение коммита' });
    await code
      .locator('.diff-files')
      .getByRole('button', { name: /notes\.md/ })
      .click({ button: 'right' });
    await page
      .getByRole('menu', { name: 'notes.md' })
      .getByRole('menuitem', { name: /Добавить в индекс/ })
      .click();
    await msg.fill('Заметки');
    await form.getByRole('button', { name: /Закоммитить 1 из индекса/ }).click();
    await expect(code.getByRole('status')).toContainText('сделан');
    await form.getByRole('checkbox', { name: 'Дополнить последний коммит' }).check();
    await expect(msg).toHaveValue('Заметки');
    await msg.fill('Заметки и константы');
    await form.getByRole('button', { name: 'Дополнить последний коммит' }).click();
    await expect(code.getByRole('status')).toContainText('Коммит дополнен');
    expect(box.git('log', '-1', '--format=%s')).toBe('Заметки и константы');
    expect(box.git('rev-list', '--count', 'origin/main..HEAD')).toBe('1');
    expect(box.git('status', '--porcelain')).toBe('');

    // Отменить последний коммит — изменения в индексе, сообщение вернулось в поле.
    await moreBtn.click();
    await gitMenu.getByRole('menuitem', { name: /Отменить последний коммит/ }).click();
    await expect(code.getByRole('status')).toContainText('Коммит отменён');
    await expect(msg).toHaveValue('Заметки и константы');
    expect(box.git('rev-list', '--count', 'origin/main..HEAD')).toBe('0');
    // Отправленный коммит отменить нельзя — пункт выключен с причиной.
    await moreBtn.click();
    await expect(gitMenu.getByRole('menuitem', { name: /Отменить последний коммит/ })).toBeDisabled();
    await expect(gitMenu).toContainText('уже отправлен');
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-git-menu.png') });

    // PR с основной ветки — диалог объясняет, что нужна своя ветка.
    await gitMenu.getByRole('menuitem', { name: /Создать PR/ }).click();
    const dlg = page.getByRole('dialog', { name: 'Новый Pull Request' });
    await expect(dlg).toContainText('основной ветке main');
    await expect(dlg.getByRole('button', { name: 'Открыть PR' })).toBeDisabled();
    await dlg.getByRole('button', { name: 'Отмена' }).click();
    await expect(dlg).toHaveCount(0);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: «Изменения», открытые во время ответа агента, сразу показывают файлы — без «Обновить»', async () => {
  const box = makeSandbox({ delayMs: 15_000 });
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Чат', exact: true }).click();
    fs.writeFileSync(path.join(box.repo, 'src/math.js'), 'export const add = (a, b) => a - b;\n');
    const input = page.locator('.chat-compose textarea');
    await input.fill('посмотри math.js');
    await input.press('Enter');
    const rail = page.getByRole('complementary', { name: 'Панель чата' });
    await rail.getByRole('button', { name: /^Изменения/ }).click();
    await expect(page.locator('.chat-code .code-at')).toContainText('агент работает');
    await expect(page.locator('.chat-code .diff-files').getByRole('button', { name: /math\.js/ })).toBeVisible();
    await expect(page.locator('.chat-code .code-at')).toContainText(/^на \d\d:\d\d · агент работает/);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('чат: «Изменения» — правая кнопка по файлу: в индекс, из индекса, отменить изменения', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Чат', exact: true }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill('что тут?');
    await input.press('Enter');
    await expect(page.locator('.chat-msg.is-assistant')).toBeVisible();
    // Незакоммиченные правки: изменённый файл и новый.
    fs.writeFileSync(path.join(box.repo, 'src/math.js'), 'export const add = (a, b) => a - b;\n');
    fs.writeFileSync(path.join(box.repo, 'notes.md'), 'черновик\n');
    const rail = page.getByRole('complementary', { name: 'Панель чата' });
    await rail.getByRole('button', { name: /^Изменения/ }).click();
    await page.getByRole('button', { name: 'Обновить' }).click();
    const files = page.locator('.chat-code .diff-files');
    const math = files.getByRole('button', { name: /math\.js/ });
    await expect(math).toBeVisible();

    // В индекс — значок у файла; из индекса — значок пропал, правка на месте.
    await math.click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'src/math.js' });
    await menu.getByRole('menuitem', { name: /Добавить в индекс/ }).click();
    await expect(math.locator('.file-staged')).toBeVisible();
    await math.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: /Убрать из индекса/ }).click();
    await expect(math.locator('.file-staged')).toHaveCount(0);
    expect(fs.readFileSync(path.join(box.repo, 'src/math.js'), 'utf8')).toContain('a - b');

    // Отменить — в два нажатия: первое спрашивает, второе возвращает файл как в коммите.
    await math.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: /Отменить изменения/ }).click();
    await expect(menu.getByRole('menuitem', { name: /Это необратимо/ })).toBeVisible();
    expect(fs.readFileSync(path.join(box.repo, 'src/math.js'), 'utf8')).toContain('a - b');
    await menu.getByRole('menuitem', { name: /Это необратимо/ }).click();
    await expect(math).toHaveCount(0);
    expect(fs.readFileSync(path.join(box.repo, 'src/math.js'), 'utf8')).toContain('a + b');

    // Новый файл: пункт «Удалить новый файл»; Escape закрывает меню, ничего не трогая.
    const notes = files.getByRole('button', { name: /notes\.md/ });
    await notes.click({ button: 'right' });
    await expect(page.getByRole('menu', { name: 'notes.md' }).getByRole('menuitem', { name: /Удалить новый файл/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    expect(fs.existsSync(path.join(box.repo, 'notes.md'))).toBe(true);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('чат: фоновая команда агента — полоска «Выполняется» с таймером и выводом, метка «в фоне» у вызова', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  const mark = `t${Date.now()}`;
  const done = path.join(os.tmpdir(), `fake-bg-${mark}.done`);
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill(`Собери ФОНОВАЯ_КОМАНДА ${mark}`);
    await input.press('Enter');
    // Агент запустил сборку в фоне и сказал об этом — ход ещё идёт, над полем видно, что выполняется и сколько.
    const bar = page.getByRole('group', { name: 'Выполняется в фоне' });
    await expect(bar).toContainText('Выполняется', { timeout: 30_000 });
    await expect(bar).toContainText('Сборка APK для stage2');
    await expect(bar).toContainText(/\d:\d\d/);
    await expect(bar.getByRole('button', { name: 'Вывод команды' })).toBeVisible();
    if (process.env.PURPLEFLOW_SHOTS) {
      await page.locator('.chat-compose textarea').fill('Пока идёт сборка — сообщение в очередь');
      await page.locator('.chat-compose textarea').press('Enter');
      await expect(page.getByRole('group', { name: 'Очередь сообщений' })).toBeVisible();
      await page.waitForTimeout(400);
      const r = (await page.locator('.chat-compose-wrap').boundingBox())!;
      await page.screenshot({
        path: path.join(box.root, '..', 'pf-chat-bg.png'),
        clip: { x: r.x - 40, y: r.y - 60, width: r.width + 80, height: r.height + 80 },
      });
      await page.getByRole('group', { name: 'Очередь сообщений' }).getByRole('button', { name: 'Убрать из очереди' }).click();
    }
    await expect(page.locator('.chat-msg.is-assistant').last()).toContainText('Сборка запущена');
    await expect(page.locator('.chat-tool-bg')).toHaveText('в фоне');
    await expect(page.getByRole('button', { name: 'Остановить ответ' })).toBeVisible();
    // Команда кончилась — полоска уходит, агент отвечает на итог, у вызова — «готово».
    fs.writeFileSync(done, '');
    await expect(bar).toBeHidden({ timeout: 30_000 });
    await expect(page.locator('.chat-msg.is-assistant').last()).toContainText('APK собран.');
    await expect(page.locator('.chat-tool-bg')).toHaveText('в фоне · готово');
    expect(l.errors).toEqual([]);
  } finally {
    fs.rmSync(done, { force: true });
    await quit(l);
    box.cleanup();
  }
});

test('чат: несказанное в поле — у каждого чата своё: текст и вложения на месте после перехода в другой чат', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  const history = page.getByRole('navigation', { name: 'История' });
  const input = page.locator('.chat-compose textarea');
  const files = page.locator('.chat-compose .chat-file');
  const newChat = async (say: string) => {
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await input.fill(say);
    await input.press('Enter');
    await expect(page.locator('.chat-msg.is-assistant').last()).not.toBeEmpty({ timeout: 30_000 });
  };
  try {
    await newChat('Первый чат');
    await newChat('Второй чат');
    // Во втором набрали и приложили файл — и ушли в первый.
    await input.fill('Недописанное во втором');
    const note = path.join(box.root, 'заметка.txt');
    fs.writeFileSync(note, 'привет');
    await page.locator('.chat-compose input[type="file"]').setInputFiles(note);
    await expect(files).toContainText('заметка.txt');
    await history.getByText('Первый чат').first().click();
    await expect(page.locator('.chat-msg.is-user').first()).toContainText('Первый чат');
    // Первый — со своим (пустым) полем, а не с чужим черновиком.
    await expect(input).toHaveValue('');
    await expect(files).toHaveCount(0);
    await input.fill('Своё в первом');
    // Вернулись во второй — текст и вложение на месте; в первом — его текст.
    await history.getByText('Второй чат').first().click();
    await expect(page.locator('.chat-msg.is-user').first()).toContainText('Второй чат');
    await expect(input).toHaveValue('Недописанное во втором');
    await expect(files).toContainText('заметка.txt');
    await history.getByText('Первый чат').first().click();
    await expect(input).toHaveValue('Своё в первом');
    // Новый чат: набранное ждёт и там; после отправки следующий новый — чистый.
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await expect(input).toHaveValue('');
    await input.fill('Черновик нового');
    await history.getByText('Второй чат').first().click();
    await expect(input).toHaveValue('Недописанное во втором');
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await expect(input).toHaveValue('Черновик нового');
    await input.press('Enter');
    await expect(page.locator('.chat-msg.is-user').first()).toContainText('Черновик нового');
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await expect(input).toHaveValue('');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

/** PNG одного цвета w×h — для проверки, как картинки уходят агенту. */
function solidPng(w: number, h: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0x80)]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('чат: картинки — прямо в сообщении агенту, крупные уменьшены до 2000 точек, шагов Read нет', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const small = path.join(box.root, 'small.png');
    const big = path.join(box.root, 'retina.png');
    const note = path.join(box.root, 'заметка.txt');
    fs.writeFileSync(small, solidPng(64, 32));
    fs.writeFileSync(big, solidPng(3000, 40));
    fs.writeFileSync(note, 'привет');
    await page.locator('.chat-compose input[type="file"]').setInputFiles([small, big, note]);
    await expect(page.locator('.chat-compose .chat-file')).toHaveCount(3);
    const input = page.locator('.chat-compose textarea');
    await input.fill('КАРТИНКИ_ВХОД');
    await input.press('Enter');
    // Обе картинки — в сообщении (без шагов Read), большая — 2000 по большей стороне; заметка — не картинка, её список свой.
    await expect(page.locator('.chat-msg.is-assistant').last()).toContainText('В сообщении картинок: 2, стороны: 64,2000; путями: 0', {
      timeout: 30_000,
    });
  } finally {
    await quit(l);
    box.cleanup();
  }
});

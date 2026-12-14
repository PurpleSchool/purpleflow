import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launch, makeSandbox, openRepoProject, quit } from './harness';

// Сессия «Доска»: доска .canvas из проекта (формат Obsidian), ноды и связи на полотне, заметка двойным кликом,
// файл из «Файлов», ⌘Z, правка снаружи, «В чат» и чат на всю доску, фильтр истории и вкладка «Доски».
const NOTE_LINE = '\t\t{"id":"n1","type":"text","text":"Главная мысль урока","x":-500,"y":0,"width":260,"height":120}';
const BOARD = `{
\t"nodes":[
\t\t{"id":"g1","type":"group","label":"Источники","x":-540,"y":-80,"width":360,"height":260},
${NOTE_LINE},
\t\t{"id":"d1","type":"file","file":"docs/lesson.md","x":0,"y":0,"width":400,"height":400}
\t],
\t"edges":[
\t\t{"id":"e1","fromNode":"n1","fromSide":"right","toNode":"d1","toSide":"left","label":"для введения"}
\t]
}
`;

const onDisk = (file: string) =>
  JSON.parse(fs.readFileSync(file, 'utf8')) as { nodes: { id: string; type: string; text?: string; file?: string }[] };

/** Поле ввода: внизу доски, а при открытой панели «Чат» — в ней, под лентой. */
const composer = (page: Page) =>
  page.locator('.design-compose .chat-compose textarea, .design-side-chat .chat-compose-wrap:not([hidden]) .chat-compose textarea');

/** Пункт меню «Ещё» в шапке доски: открыть, проверить, закрыть. */
async function expectMore(page: Page, name: RegExp): Promise<void> {
  const more = page.getByRole('button', { name: 'Ещё', exact: true });
  await more.click();
  await expect(page.getByRole('menuitem', { name })).toBeVisible();
  await more.click();
  await expect(page.getByRole('menu')).toHaveCount(0);
}

test('доска: «Создать → Доска», ноды и связи, заметка, файл из «Файлов», ⌘Z, правка снаружи, «В чат», история и «Доски»', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'docs'));
  fs.writeFileSync(path.join(box.repo, 'docs', 'lesson.md'), '# Урок 1\n\nВведение в тему урока.\n');
  fs.writeFileSync(path.join(box.repo, 'docs', 'plan.md'), '# План\n');
  const file = path.join(box.repo, 'docs', 'board.canvas');
  fs.writeFileSync(file, BOARD);
  const l = await launch(box);
  const { page } = l;
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Доска/ }).click();
    await expect(page.getByRole('heading', { name: 'Новая доска' })).toBeVisible();
    await page
      .getByRole('list', { name: 'Доски в проекте' })
      .getByRole('button', { name: /board\.canvas/ })
      .click();

    // Полотно: рамка, заметка, документ с превью и подпись связи. Путь документа — от корня проекта (как в Obsidian).
    await expect(page.getByLabel('Название сессии')).toHaveValue('board');
    const board = page.getByRole('application', { name: 'Доска' });
    await expect(board.locator('.canvas-node.is-group')).toContainText('Источники');
    await expect(board.locator('.canvas-node.is-note')).toContainText('Главная мысль урока');
    await expect(board.locator('.canvas-node.is-document')).toContainText('lesson.md');
    await expect(board.locator('.canvas-node.is-document')).toContainText('Введение в тему урока');
    await expect(board.locator('.canvas-edge-label')).toHaveText('для введения');
    await expect(board.locator('.canvas-edge')).toHaveCount(1);
    // Открыли и ничего не правили — файл как был.
    expect(fs.readFileSync(file, 'utf8')).toBe(BOARD);

    // Двойной клик по пустому месту — новая заметка, текст сразу пишется; файл сохраняется сам.
    const vb = (await board.boundingBox())!;
    await page.mouse.dblclick(vb.x + vb.width - 160, vb.y + 140);
    const edit = board.locator('textarea.canvas-note-edit');
    await expect(edit).toBeFocused();
    await edit.pressSequentially('Идея для второго урока');
    await edit.press('Escape');
    await expect.poll(() => onDisk(file).nodes.find((n) => n.text === 'Идея для второго урока')?.type).toBe('text');
    // Нетронутые ноды остались строками как были — дифф в git только про новую.
    expect(fs.readFileSync(file, 'utf8')).toContain(`${NOTE_LINE},`);

    // «Файлы»: «+» у файла кладёт его на доску ссылкой на месте (путь от папки доски); ⌘Z убирает.
    await page.getByRole('tab', { name: 'Файлы' }).click();
    const tree = page.getByRole('tree', { name: 'Файлы проекта' });
    await tree.getByRole('treeitem', { name: 'docs' }).locator('.chat-tree-open').first().click();
    await tree.getByRole('button', { name: 'Добавить в контекст: docs/plan.md' }).click();
    await expect(board.locator('.canvas-node.is-document', { hasText: 'plan.md' })).toBeVisible();
    await expect.poll(() => onDisk(file).nodes.some((n) => n.file === 'plan.md')).toBe(true);
    await board.focus();
    await page.keyboard.press(`${mod}+z`);
    await expect(board.locator('.canvas-node.is-document', { hasText: 'plan.md' })).toHaveCount(0);
    await expect.poll(() => onDisk(file).nodes.some((n) => n.file === 'plan.md')).toBe(false);

    // Правка снаружи (Obsidian, git pull) — доска подхватывает её сама.
    const outside = onDisk(file);
    outside.nodes.push({ id: 'x1', type: 'text', text: 'Добавлено в Obsidian', ...{ x: 600, y: 0, width: 260, height: 120 } });
    fs.writeFileSync(file, JSON.stringify(outside, null, '\t'));
    await expect(board.locator('.canvas-node.is-note', { hasText: 'Добавлено в Obsidian' })).toBeVisible();

    // Выбрали документ — «В чат»: в поле чипом ссылка на ноду, агенту — id, путь и связи.
    await board.locator('.canvas-node.is-document').click();
    await page.getByRole('toolbar', { name: 'Выбранные ноды' }).getByRole('button', { name: /В чат/ }).click();
    const input = composer(page);
    await expect(input).toHaveValue('⌖Документ «lesson.md» ');
    await input.pressSequentially('Допиши введение');
    // Занятое окно получает быстрый ход одной порцией, уже законченным (начало и конец сливаются в одну отрисовку) —
    // ответ всё равно должен всплыть. Повторяем это точно: промежуточные события чата в окно не доходят.
    await l.app.evaluate(({ BrowserWindow }) => {
      type Ev = { type?: string; chat?: { messages: { role: string; pending?: boolean }[] } };
      const wc = BrowserWindow.getAllWindows()[0]!.webContents;
      const send = wc.send.bind(wc);
      wc.send = (channel: string, ...args: unknown[]) => {
        const e = args[0] as Ev | undefined;
        const last = e?.type === 'chat.updated' ? e.chat?.messages.at(-1) : undefined;
        if (last && (last.role !== 'assistant' || last.pending)) return;
        send(channel, ...args);
      };
    });
    await input.press('Enter');
    await expect
      .poll(() =>
        box
          .calls()
          .some(
            (c) =>
              c.prompt.includes('id `d1`') && c.prompt.includes('материал для этой ноды: заметка «Главная мысль урока» (для введения)'),
          ),
      )
      .toBe(true);
    // Системный промпт — о доске и её файле; сам .canvas агенту править нельзя.
    await expect
      .poll(() => box.calls().some((c) => c.args.join(' ').includes('Сессия доски') && c.args.join(' ').includes(file)))
      .toBe(true);
    // Слева открыты «Файлы» — ответ всплывает над полем; «Открыть чат» показывает ленту.
    await expect(page.getByRole('status', { name: 'Ответ агента' })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Открыть чат' }).click();
    await expect(page.locator('.canvas-side .chat-msg.is-assistant')).toBeVisible();
    // Чат открыт — поле ввода переехало в панель, под ленту; на доске его больше нет.
    await expect(page.locator('.canvas-side .chat-compose')).toBeVisible();
    await expect(page.locator('.design-compose')).toHaveCount(0);

    // Первый запрос дал доске название по задаче (фейковая модель отвечает началом сообщения), а не по файлу.
    await expect(page.getByLabel('Название сессии')).toHaveValue(/Допиши введение/);
    // История: строка «Доска», фильтр «Доски» — только сессии досок.
    const history = page.getByRole('navigation', { name: 'История' });
    await expect(history.locator('.side-chat-row.is-canvas')).toContainText('Допиши введение');
    await page.locator('.side-filter').getByRole('tab', { name: /Доски/ }).click();
    await expect(history.locator('.side-run')).toHaveCount(1);

    // Вкладка «Доски» проекта: файл и «Продолжить» в ту же сессию.
    await page.getByRole('button', { name: 'Проекты' }).click();
    await page.getByRole('menuitem', { name: 'Все проекты' }).click();
    await page.locator('.project-card', { hasText: 'demo' }).first().click();
    await page.getByRole('main').getByRole('tab', { name: 'Доски' }).click();
    const boards = page.getByRole('region', { name: 'Доски проекта' });
    await expect(boards).toContainText('board.canvas');
    await boards.getByRole('button', { name: 'Продолжить' }).click();
    await expect(
      page.getByRole('application', { name: 'Доска' }).locator('.canvas-node.is-note', { hasText: 'Добавлено в Obsidian' }),
    ).toBeVisible();
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('документ на доске: одинарный клик — превью прокручивается, двойной — документ крупно; комментарий к выделенному, «Исправить по комментариям», правка', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'docs'));
  const long = Array.from({ length: 60 }, (_, i) => `Абзац номер ${i + 1} про оплату по счёту.`).join('\n\n');
  const md = path.join(box.repo, 'docs', 'lesson.md');
  const original = `# Урок 1\n\nВведение в тему урока.\n\n${long}\n`;
  fs.writeFileSync(md, original);
  const file = path.join(box.repo, 'docs', 'board.canvas');
  fs.writeFileSync(file, BOARD);
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Доска/ }).click();
    await page
      .getByRole('list', { name: 'Доски в проекте' })
      .getByRole('button', { name: /board\.canvas/ })
      .click();
    const board = page.getByRole('application', { name: 'Доска' });
    const node = board.locator('.canvas-node.is-document');
    await expect(node).toContainText('Введение в тему урока');

    // Одинарный клик — нода выбрана, текст на месте (ничего не вставилось сверху); колесо крутит превью.
    const top = async () => (await node.locator('.canvas-doc-preview h1').boundingBox())!.y;
    // Экран въезжает анимацией — меряем, когда она кончилась. Не «сдвинулся ли за 150 мс»: скрытое окно в CI рисует
    // около кадра в секунду, и между кадрами всё стоит.
    await page.locator('.screen-enter').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const was = await top();
    await node.click();
    expect(await top()).toBe(was);
    await node.locator('.canvas-doc-preview').hover();
    await page.mouse.wheel(0, 300);
    await expect.poll(() => node.locator('.canvas-doc-preview').evaluate((el) => el.scrollTop)).toBeGreaterThan(50);

    // Двойной клик — документ крупно поверх доски: прокручивается сам, доска не едет.
    await node.dblclick();
    const view = page.locator('.canvas-doc-overlay').getByRole('document', { name: 'Документ lesson.md' });
    await expect(view).toBeVisible();
    const bodyEl = view.locator('.canvas-doc-body');
    await expect(bodyEl).toContainText('Абзац номер 60');
    // Окно ещё проявляется (анимация) — дождаться: иначе наведение докручивает его в кадр и сдвигает всё на пиксель.
    await page.locator('.canvas-doc-overlay').evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    const before = await board.locator('.canvas-node.is-note').boundingBox();
    await bodyEl.hover();
    await page.mouse.wheel(0, 600);
    await expect.poll(() => bodyEl.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
    expect(await board.locator('.canvas-node.is-note').boundingBox()).toEqual(before);

    // Выделили текст — «Комментировать» → комментарий: подсвечен и в списке.
    await bodyEl.evaluate((el) => {
      el.scrollTop = 0;
      const p = [...el.querySelectorAll('p')].find((x) => x.textContent === 'Введение в тему урока.')!;
      const r = document.createRange();
      r.setStart(p.firstChild!, 0);
      r.setEnd(p.firstChild!, 'Введение в тему'.length);
      const s = window.getSelection()!;
      s.removeAllRanges();
      s.addRange(r);
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await page.getByRole('button', { name: 'Комментировать' }).click();
    const c = page.getByRole('textbox', { name: 'Комментарий' });
    await c.fill('Сделай введение короче и живее');
    await c.press('Enter');
    const list = page.getByRole('complementary', { name: 'Комментарии к документу' });
    await expect(list.locator('.canvas-doc-note')).toHaveCount(1);
    await expect(list.locator('.canvas-doc-note blockquote')).toHaveText('Введение в тему');
    await expect(view.getByRole('button', { name: 'Комментарии' })).toContainText('1');
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(box.root, '..', 'pf-canvas-doc.png') });

    // «Исправить по комментариям» — агенту: цитата, комментарий, нода документа.
    await list.getByRole('button', { name: /Исправить по комментариям \(1\)/ }).click();
    await expect
      .poll(() =>
        box
          .calls()
          .some(
            (x) =>
              x.prompt.includes('Исправь документ по моим комментариям (1)') &&
              x.prompt.includes('К тексту «Введение в тему»') &&
              x.prompt.includes('Сделай введение короче и живее') &&
              x.prompt.includes('id `d1`'),
          ),
      )
      .toBe(true);
    await expect(list.getByRole('button', { name: 'Все отправлены агенту' })).toBeDisabled();
    await expect(list.locator('.canvas-doc-note')).toContainText('отправлен агенту');

    // Открыли и прочли — файл не тронут (никакой «нормализации» markdown).
    expect(fs.readFileSync(md, 'utf8')).toBe(original);
    // Пишут прямо в тексте — файл сохраняется сам; остальное — как было.
    await view.locator('.ProseMirror p', { hasText: 'Введение в тему урока.' }).click();
    // Конец строки: ⌘→ на macOS, End на остальных (Ctrl+→ там — лишь следующее слово, а End на macOS прокручивает).
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
    await page.keyboard.type(' Дописано.');
    await expect.poll(() => fs.readFileSync(md, 'utf8')).toContain('Введение в тему урока. Дописано.');
    expect(fs.readFileSync(md, 'utf8')).toBe(original.replace('Введение в тему урока.', 'Введение в тему урока. Дописано.'));
    fs.writeFileSync(md, '# Урок 1\n\nНовое введение от агента.\n');
    await expect(bodyEl).toContainText('Новое введение от агента.');
    // Цитаты больше нет — комментарий помечен.
    await expect(list.locator('.canvas-doc-note')).toContainText('этого текста больше нет');

    // Название в шапке — переименовать: файл на диске и ссылка на доске меняются вместе.
    await view.getByRole('button', { name: 'lesson.md' }).click();
    const nameInput = view.getByRole('textbox', { name: 'Название документа' });
    await nameInput.fill('Введение');
    await nameInput.press('Enter');
    const renamed = path.join(box.repo, 'docs', 'Введение.md');
    await expect.poll(() => fs.existsSync(renamed) && !fs.existsSync(md)).toBe(true);
    await expect.poll(() => onDisk(file).nodes.find((n) => n.id === 'd1')?.file).toBe('docs/Введение.md');
    const view2 = page.locator('.canvas-doc-overlay').getByRole('document', { name: 'Документ Введение.md' });
    await expect(view2).toContainText('Новое введение от агента.');
    await expect(view2.getByRole('button', { name: 'Комментарии' })).toContainText('1');

    // Esc — документ закрыт, нода показывает новый текст.
    await view2.press('Escape');
    await expect(page.locator('.canvas-doc-overlay')).toHaveCount(0);
    await expect(node).toContainText('Новое введение от агента.');
    await expect(board.locator('.canvas-node.is-note')).toHaveCount(1);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('агент правит доску через MCP: сводка в ходе, заметка и рамка рядом с документом, связь, правка, ⌘Z — весь ход', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'docs'));
  fs.writeFileSync(path.join(box.repo, 'docs', 'lesson.md'), '# Урок 1\n\nВведение в тему урока.\n');
  const file = path.join(box.repo, 'docs', 'board.canvas');
  fs.writeFileSync(file, BOARD);
  const l = await launch(box);
  const { page } = l;
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Доска/ }).click();
    await page
      .getByRole('list', { name: 'Доски в проекте' })
      .getByRole('button', { name: /board\.canvas/ })
      .click();
    const board = page.getByRole('application', { name: 'Доска' });
    await expect(board.locator('.canvas-node.is-document')).toBeVisible();

    const input = composer(page);
    await input.fill('Подведи итог по доске');
    await input.press('Enter');
    // В ходе — сводка доски вместо сырого JSON; у агента — MCP доски.
    await expect
      .poll(() =>
        box
          .calls()
          .some(
            (c) =>
              c.prompt.includes('## Доска сейчас') &&
              c.prompt.includes('- [d1] документ docs/lesson.md (0,0 400×400)') &&
              c.prompt.includes('- [e1] n1 → d1 «для введения»'),
          ),
      )
      .toBe(true);
    const call = box.calls().find((c) => c.args.includes('--mcp-config'))!;
    const cfg = JSON.parse(call.args[call.args.indexOf('--mcp-config') + 1]) as { mcpServers: Record<string, { url: string }> };
    const url = cfg.mcpServers['purpleflow-canvas'].url;
    let rid = 0;
    const tool = async (name: string, args: object) => {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } }),
      });
      const j = (await r.json()) as { result: { content: { text: string }[]; isError?: boolean } };
      return { text: j.result.content.map((c) => c.text).join('\n'), error: Boolean(j.result.isError) };
    };
    // Чужая подпись — мимо.
    expect((await fetch(url.replace(/[0-9a-f]{32}$/, '0'.repeat(32)), { method: 'POST', body: '{}' })).status).toBe(404);

    const ov = await tool('canvas_overview', {});
    expect(ov.text).toContain('Доска «board.canvas»: 3 ноды, 1 связь.');
    // Адрес для agy (?brief): canvas_add объявлен коротко, поля — справкой по вызову без аргументов (#91).
    const brief = async (method: string, params?: object) => {
      const r = await fetch(`${url}?brief`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method, params }),
      });
      return ((await r.json()) as { result: { tools: { name: string; description: string }[]; content: { text: string }[] } }).result;
    };
    expect((await brief('tools/list')).tools.find((t) => t.name === 'canvas_add')!.description.length).toBeLessThan(120);
    const help = (await brief('tools/call', { name: 'canvas_add', arguments: {} })).content[0].text;
    expect(help).toContain('Место: x/y — точно');
    expect(help).toContain('"mindmap"');
    const added = await tool('canvas_add', {
      nodes: [
        { ref: 'sum', type: 'note', text: 'Итог агента: введение готово', near: 'd1', place: 'right', color: '4' },
        { ref: 'g', type: 'group', label: 'Итоги', around: ['sum'] },
      ],
      edges: [{ from: 'd1', to: 'sum', label: 'вывод' }],
    });
    expect(added.error).toBe(false);
    const sumId = /sum → \[([0-9a-f]+)\]/.exec(added.text)![1];
    // На доске сразу: заметка справа от документа, рамка вокруг неё, связь с подписью; файл сохраняется сам.
    const note = board.locator('.canvas-node.is-note', { hasText: 'Итог агента' });
    await expect(note).toBeVisible();
    await expect(board.locator('.canvas-node.is-group', { hasText: 'Итоги' })).toBeVisible();
    await expect(board.locator('.canvas-edge-label', { hasText: 'вывод' })).toBeVisible();
    const doc = board.locator('.canvas-node.is-document');
    expect((await note.boundingBox())!.x).toBeGreaterThan((await doc.boundingBox())!.x + (await doc.boundingBox())!.width);
    await expect
      .poll(
        () =>
          (JSON.parse(fs.readFileSync(file, 'utf8')) as { nodes: { id: string; text?: string }[] }).nodes.find((n) => n.id === sumId)?.text,
      )
      .toBe('Итог агента: введение готово');

    // Правка той же заметки — в том же ходе; canvas_get — полный текст и связи.
    expect((await tool('canvas_update', { nodes: [{ id: sumId, text: 'Итог агента: введение готово, нужен пример' }] })).error).toBe(false);
    await expect(note).toContainText('нужен пример');
    const got = await tool('canvas_get', { ids: [sumId, 'd1'] });
    expect(got.text).toContain('материал от: d1 «вывод»');
    expect(got.text).toContain(`файл на диске: ${fs.realpathSync(path.join(box.repo, 'docs', 'lesson.md'))}`);
    // Ошибка — сообщением, без правки.
    const bad = await tool('canvas_add', { nodes: [{ type: 'file', file: 'docs/нет.md' }] });
    expect(bad.error).toBe(true);
    expect(bad.text).toContain('сначала создай его');

    // ⌘Z в окне — весь ход агента разом: заметки, рамки и связи нет, правка тоже ушла.
    await board.focus();
    await page.keyboard.press(`${mod}+z`);
    await expect(note).toHaveCount(0);
    await expect(board.locator('.canvas-node.is-group', { hasText: 'Итоги' })).toHaveCount(0);
    await expect(board.locator('.canvas-edge')).toHaveCount(1);
    await expect.poll(() => fs.readFileSync(file, 'utf8')).toBe(BOARD);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('сборка: задача «Запустить», результат и mark_built, правка материала — «Устарел», цепочка, «Обновить устаревшее»', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'docs'));
  const lesson = path.join(box.repo, 'docs', 'lesson.md');
  fs.writeFileSync(lesson, '# Урок 1\n\nВведение в тему урока.\n');
  const file = path.join(box.repo, 'docs', 'board.canvas');
  const board0 = JSON.parse(BOARD) as { nodes: object[]; edges: object[] };
  board0.nodes.push({
    id: 't1',
    type: 'text',
    text: 'Сделай из урока пост для Telegram',
    x: 600,
    y: 0,
    width: 260,
    height: 140,
    pf: { task: true },
  });
  board0.edges.push({ id: 'e2', fromNode: 'd1', fromSide: 'right', toNode: 't1', toSide: 'left', label: 'коротко, без кода' });
  fs.writeFileSync(file, JSON.stringify(board0, null, '\t'));
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Доска/ }).click();
    await page
      .getByRole('list', { name: 'Доски в проекте' })
      .getByRole('button', { name: /board\.canvas/ })
      .click();
    const board = page.getByRole('application', { name: 'Доска' });
    const task = board.locator('.canvas-node', { hasText: 'Сделай из урока пост' });
    await expect(task.locator('.canvas-task-head')).toContainText('Задача');

    // «Запустить» — агенту поручение, входы с подписями связей, «результата ещё нет».
    await task.getByRole('button', { name: 'Запустить' }).click();
    await expect
      .poll(() =>
        box
          .calls()
          .some(
            (c) =>
              c.prompt.includes('Выполни задачу [t1] задача «Сделай из урока пост для Telegram»') &&
              c.prompt.includes('- [d1] документ «lesson.md» — «коротко, без кода»') &&
              c.prompt.includes('Результата ещё нет'),
          ),
      )
      .toBe(true);
    // Сводка доски в ходе: задача — задачей.
    expect(box.calls().some((c) => c.prompt.includes('- [t1] задача «Сделай из урока пост для Telegram»'))).toBe(true);

    // Агент: результат рядом с задачей, связь, mark_built; урок — тоже собран (из заметки).
    const call = box.calls().find((c) => c.args.includes('--mcp-config'))!;
    const url = (JSON.parse(call.args[call.args.indexOf('--mcp-config') + 1]) as { mcpServers: Record<string, { url: string }> })
      .mcpServers['purpleflow-canvas'].url;
    let rid = 0;
    const tool = async (name: string, args: object) => {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } }),
      });
      const j = (await r.json()) as { result: { content: { text: string }[]; isError?: boolean } };
      return { text: j.result.content.map((c) => c.text).join('\n'), error: Boolean(j.result.isError) };
    };
    const made = await tool('canvas_add', {
      nodes: [{ ref: 'post', type: 'note', text: 'Пост: урок 1 — введение', near: 't1', place: 'right' }],
      edges: [{ from: 't1', to: 'post' }],
    });
    const postId = /post → \[([0-9a-f]+)\]/.exec(made.text)![1];
    const marked = await tool('canvas_mark_built', { ids: [postId, 'd1'] });
    expect(marked.text).toContain(`[${postId}] собрана из t1, d1`);
    expect(marked.text).toContain('[d1] собрана из n1');
    expect((await tool('canvas_mark_built', { ids: ['n1'] })).error).toBe(true);
    const post = board.locator('.canvas-node.is-note', { hasText: 'Пост: урок 1' });
    await expect(post).toBeVisible();
    await expect(board.locator('.canvas-stale')).toHaveCount(0);

    // Человек правит заметку — урок устарел (пост — ещё нет: урок не пересобран).
    const note = board.locator('.canvas-node.is-note', { hasText: 'Главная мысль урока' });
    await note.dblclick();
    const edit = board.locator('textarea.canvas-note-edit');
    await edit.press('End');
    await edit.pressSequentially(': оплата по счёту');
    await edit.press('Escape');
    const doc = board.locator('.canvas-node.is-document');
    await expect(doc.locator('.canvas-stale')).toHaveText('Устарел · Обновить');
    await expect(post.locator('.canvas-stale')).toHaveCount(0);
    await expectMore(page, /Обновить устаревшее \(1\)/);
    expect((await tool('canvas_overview', {})).text).toMatch(/\[d1\] документ docs\/lesson\.md .*УСТАРЕЛА — изменились n1/);

    // «Обновить» на уроке — агенту: что изменилось, материалы, mark_built.
    await doc.locator('.canvas-stale').click();
    await expect
      .poll(() =>
        box
          .calls()
          .some(
            (c) =>
              c.prompt.includes('Обнови [d1] документ «lesson.md»') &&
              c.prompt.includes('- изменились: [n1] заметка «Главная мысль урока: оплата по счёту»') &&
              c.prompt.includes('После — canvas_mark_built для d1.'),
          ),
      )
      .toBe(true);
    // Агент пересобрал урок — урок свежий, а пост (собран из урока) устарел: цепочка.
    fs.writeFileSync(lesson, '# Урок 1\n\nВведение: оплата по счёту.\n');
    await tool('canvas_mark_built', { ids: ['d1'] });
    await expect(doc.locator('.canvas-stale')).toHaveCount(0);
    await expect(post.locator('.canvas-stale')).toBeVisible();

    // «Обновить устаревшее» — по цепочке; пост — результат задачи: выполнить её заново.
    await page.getByRole('button', { name: 'Ещё', exact: true }).click();
    await page.getByRole('menuitem', { name: /Обновить устаревшее \(1\)/ }).click();
    await expect
      .poll(() =>
        box
          .calls()
          .some(
            (c) =>
              c.prompt.includes('Обнови устаревшие ноды доски по порядку (1):') &&
              c.prompt.includes(`1. [${postId}] заметка «Пост: урок 1 — введение» — изменились d1`),
          ),
      )
      .toBe(true);
    // В файле — pf.task и pf.sources; Obsidian видит обычные заметки.
    type Saved = { nodes: { id: string; pf?: { task?: boolean; sources?: object } }[] };
    const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')) as Saved;
    await expect.poll(() => Object.keys(saved().nodes.find((n) => n.id === postId)?.pf?.sources ?? {}).sort()).toEqual(['d1', 't1']);
    expect(saved().nodes.find((n) => n.id === 't1')?.pf?.task).toBe(true);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('HTML-прототип: живой на доске, правка файла — перезагрузка, на весь экран — ширина и замечание кликом', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'docs'));
  fs.writeFileSync(path.join(box.repo, 'docs', 'lesson.md'), '# ТЗ\n\nЭкран оплаты.\n');
  const proto = path.join(box.repo, 'docs', 'pay.html');
  const page1 = (title: string) =>
    `<!doctype html><html><head><style>body{font:16px sans-serif;margin:0;padding:24px}</style></head><body>
<h1 id="title">${title}</h1><button class="pay main" onclick="document.getElementById('out').textContent='Оплачено'">Оплатить 990 ₽</button><p id="out"></p>
<script>document.getElementById('out').textContent='JS работает'</script></body></html>`;
  fs.writeFileSync(proto, page1('Оплата курса'));
  // Секрет рядом с папкой прототипа — по его адресу его не достать.
  fs.writeFileSync(path.join(box.repo, 'secret.txt'), 'секрет');
  const file = path.join(box.repo, 'docs', 'board.canvas');
  const b = JSON.parse(BOARD) as { nodes: object[]; edges: object[] };
  b.nodes.push({ id: 'p1', type: 'file', file: 'pay.html', x: 600, y: 0, width: 640, height: 440 });
  fs.writeFileSync(file, JSON.stringify(b, null, '\t'));
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Доска/ }).click();
    await page
      .getByRole('list', { name: 'Доски в проекте' })
      .getByRole('button', { name: /board\.canvas/ })
      .click();
    const board = page.getByRole('application', { name: 'Доска' });
    const node = board.locator('.canvas-node.is-prototype');
    await expect(node.locator('.canvas-file-head')).toContainText('pay.html');
    const frame = page.frameLocator('iframe[title="Прототип pay.html"]').first();
    await expect(frame.locator('#title')).toHaveText('Оплата курса');
    await expect(frame.locator('#out')).toHaveText('JS работает');
    // Страница в песочнице: до окна и bridge ей не дотянуться; файлы вне её папки — 403.
    const probe = await frame.locator('body').evaluate(async () => {
      let parent: string;
      try {
        parent = String((window.parent as unknown as { bridge?: unknown }).bridge);
      } catch {
        parent = 'закрыто';
      }
      const r = await fetch(location.origin + '/..%2Fsecret.txt').catch(() => null);
      return { parent, status: r ? r.status : 0, origin: location.origin };
    });
    expect(probe.parent).toBe('закрыто');
    expect(probe.status === 403 || probe.status === 0).toBe(true);

    // Агент правит файл — превью перезагружается само.
    fs.writeFileSync(proto, page1('Оплата курса — новая'));
    await expect(frame.locator('#title')).toHaveText('Оплата курса — новая');

    // На весь экран: двойной клик по шапке ноды.
    await node.locator('.canvas-file-head').dblclick();
    const view = page.getByRole('dialog', { name: 'Прототип pay.html' });
    await expect(view).toBeVisible();
    await view.getByRole('radio', { name: /390/ }).click();
    await expect
      .poll(
        () =>
          (JSON.parse(fs.readFileSync(file, 'utf8')) as { nodes: { id: string; pf?: { viewport?: number } }[] }).nodes.find(
            (n) => n.id === 'p1',
          )?.pf?.viewport,
      )
      .toBe(390);
    const big = view.frameLocator('iframe');
    await expect(big.locator('button.pay')).toBeVisible();
    // Кнопка работает (прототип живой). Смена ширины перезагружает страницу: клик до перезагрузки сотрёт её скрипт — повторяем.
    await expect(async () => {
      await big.locator('button.pay').click();
      await expect(big.locator('#out')).toHaveText('Оплачено', { timeout: 1_000 });
    }).toPass();

    // Замечание: клик по кнопке — путь элемента и его текст; Enter — в список; «Исправить» — агенту.
    await view.getByRole('button', { name: 'Замечание' }).click();
    const target = await big.locator('button.pay').boundingBox();
    await page.mouse.click(target!.x + 10, target!.y + target!.height / 2);
    const draft = view.locator('.canvas-proto-draft');
    await expect(draft.locator('.canvas-proto-target')).toContainText('button.pay.main «Оплатить 990 ₽»');
    await draft.locator('textarea').fill('Сделай кнопку на всю ширину');
    await draft.locator('textarea').press('Enter');
    await view.getByRole('button', { name: 'Исправить по замечаниям (1)' }).click();
    await expect
      .poll(() =>
        box
          .calls()
          .some(
            (c) =>
              c.prompt.includes('Поправь прототип по моим замечаниям (1)') &&
              c.prompt.includes('button.pay.main «Оплатить 990 ₽» (ширина 390px)') &&
              c.prompt.includes('Сделай кнопку на всю ширину') &&
              c.prompt.includes('pay.html'),
          ),
      )
      .toBe(true);
    // Сводка доски называет прототип прототипом.
    expect(box.calls().some((c) => c.prompt.includes('- [p1] прототип pay.html'))).toBe(true);
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(process.env.PURPLEFLOW_SHOTS, 'pf-canvas-proto.png') });
    await page.keyboard.press('Escape');
    await expect(view).toHaveCount(0);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('прототип: вырожденные размеры не роняют окно; упал процесс окна — окно перезагружается само', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'docs'));
  fs.writeFileSync(path.join(box.repo, 'docs', 'lesson.md'), '# ТЗ\n');
  fs.writeFileSync(path.join(box.repo, 'docs', 'a.html'), '<!doctype html><h1 id="t">A</h1>');
  const file = path.join(box.repo, 'docs', 'board.canvas');
  const b = JSON.parse(BOARD) as { nodes: object[]; edges: object[] };
  // Нулевая, отрицательная и низкая (шапка больше ноды) ноды, ширина 0 — iframe всё равно с конечным положительным размером.
  b.nodes.push({ id: 'z1', type: 'file', file: 'a.html', x: 600, y: 0, width: 0, height: 0 });
  b.nodes.push({ id: 'z2', type: 'file', file: 'a.html', x: 700, y: 0, width: -50, height: -50 });
  b.nodes.push({ id: 'z3', type: 'file', file: 'a.html', x: 800, y: 0, width: 300, height: 30, pf: { viewport: 0 } });
  fs.writeFileSync(file, JSON.stringify(b, null, '\t'));
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Доска/ }).click();
    await page
      .getByRole('list', { name: 'Доски в проекте' })
      .getByRole('button', { name: /board\.canvas/ })
      .click();
    const board = page.getByRole('application', { name: 'Доска' });
    await expect(page.locator('iframe[title="Прототип a.html"]').first()).toBeAttached();
    const sizes = await page
      .locator('iframe[title="Прототип a.html"]')
      .evaluateAll((els) => els.map((e) => [parseFloat((e as HTMLElement).style.width), parseFloat((e as HTMLElement).style.height)]));
    for (const [w, h] of sizes) {
      expect(Number.isFinite(w) && w >= 1 && w <= 8000).toBe(true);
      expect(Number.isFinite(h) && h >= 1 && h <= 8000).toBe(true);
    }
    // Двигаем камеру и масштаб — окно живо.
    await board.hover();
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 400);
    await expect(board).toBeVisible();

    // Процесс окна убит — main перезагружает окно, приложение работает дальше. На Linux после падения процесса окна
    // Playwright теряет связь и с main («Target page, context or browser has been closed»), хотя окно перезагружается, —
    // проверяем на macOS и Windows.
    if (process.platform === 'linux') return;
    await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
    // Старый page Playwright после падения мёртв — смотрим из main: процесс новый, страница снова загружена и отрисована.
    await expect
      .poll(
        () =>
          l.app.evaluate(async ({ BrowserWindow }) => {
            const wc = BrowserWindow.getAllWindows()[0].webContents;
            if (wc.isCrashed() || wc.isLoading()) return 'грузится';
            return (await wc.executeJavaScript('document.querySelectorAll("#root button").length > 5')) ? 'живо' : 'пусто';
          }),
        { timeout: 20_000 },
      )
      .toBe('живо');
  } finally {
    await quit(l);
  }
});

test('набор для прототипов: canvas_proto_kit кладёт _kit и шпаргалку; прототип из набора — серый, экраны и форма работают', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'docs'));
  fs.writeFileSync(path.join(box.repo, 'docs', 'lesson.md'), '# ТЗ\n');
  const file = path.join(box.repo, 'docs', 'board.canvas');
  fs.writeFileSync(file, BOARD);
  // Прототип в другой папке и без _kit — набор подхватится из приложения.
  fs.mkdirSync(path.join(box.repo, 'other'));
  const html = (title: string) => `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="_kit/kit.css"><link rel="stylesheet" href="_kit/theme.css"><script src="_kit/kit.js" defer></script></head>
<body><div class="mobile">
<section data-screen="form" class="m-body"><h1 id="t">${title}</h1>
<form class="stack" data-go="done"><div class="field"><label>Email</label><input id="email" required></div>
<button class="btn primary block" id="pay" type="submit">Оплатить</button></form>
<span class="badge green" id="st">Оплачен</span></section>
<section data-screen="done" class="m-body"><div class="empty"><h3 id="ok">Готово</h3></div></section>
</div></body></html>`;
  fs.writeFileSync(path.join(box.repo, 'other', 'bare.html'), html('Без набора'));
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Доска/ }).click();
    await page
      .getByRole('list', { name: 'Доски в проекте' })
      .getByRole('button', { name: /board\.canvas/ })
      .click();
    const board = page.getByRole('application', { name: 'Доска' });
    await expect(board.locator('.canvas-node.is-document')).toBeVisible();
    const input = composer(page);
    await input.fill('Сделай прототип оплаты');
    await input.press('Enter');
    await expect.poll(() => box.calls().some((c) => c.args.includes('--mcp-config'))).toBe(true);
    const call = box.calls().find((c) => c.args.includes('--mcp-config'))!;
    const url = (JSON.parse(call.args[call.args.indexOf('--mcp-config') + 1]) as { mcpServers: Record<string, { url: string }> })
      .mcpServers['purpleflow-canvas'].url;
    let rid = 0;
    const tool = async (name: string, args: object) => {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } }),
      });
      const j = (await r.json()) as { result: { content: { text: string }[]; isError?: boolean } };
      return { text: j.result.content.map((c) => c.text).join('\n'), error: Boolean(j.result.isError) };
    };

    // Набор: _kit рядом с доской, шпаргалка; theme.css не перезаписывается, kit.css — обновляется.
    const kit = await tool('canvas_proto_kit', {});
    expect(kit.error).toBe(false);
    expect(kit.text).toContain('положил: kit.css, kit.js, theme.css');
    expect(kit.text).toContain('схема (wireframe), а не дизайн');
    expect(kit.text).toContain('data-screen');
    const kitDir = path.join(box.repo, 'docs', '_kit');
    fs.writeFileSync(path.join(kitDir, 'theme.css'), ':root{--r:2px}');
    fs.writeFileSync(path.join(kitDir, 'kit.css'), '/* старый */');
    expect((await tool('canvas_proto_kit', {})).text).toContain('положил: kit.css');
    expect(fs.readFileSync(path.join(kitDir, 'theme.css'), 'utf8')).toBe(':root{--r:2px}');
    expect(fs.readFileSync(path.join(kitDir, 'kit.css'), 'utf8')).toContain('pf-kit');
    // Папка вне проекта — нельзя.
    expect((await tool('canvas_proto_kit', { dir: '/tmp' })).error).toBe(true);

    // Агент пишет прототип из набора и кладёт на доску; второй — из папки без _kit.
    fs.writeFileSync(path.join(box.repo, 'docs', 'pay.html'), html('Оплата'));
    expect(
      (
        await tool('canvas_add', {
          nodes: [
            { type: 'file', file: 'docs/pay.html' },
            { type: 'file', file: 'other/bare.html' },
          ],
        })
      ).error,
    ).toBe(false);
    await page.getByRole('button', { name: 'Показать всё (⇧1)' }).click();
    await expect(board.locator('.canvas-node.is-prototype')).toHaveCount(2);
    for (const [name, title] of [
      ['pay.html', 'Оплата'],
      ['bare.html', 'Без набора'],
    ]) {
      await board.locator('.canvas-node.is-prototype', { hasText: name }).dblclick();
      const frame = page.getByRole('dialog', { name: `Прототип ${name}` }).frameLocator('iframe');
      await expect(frame.locator('#t')).toHaveText(title);
      // Стили набора: серое главное действие, бейдж — контур со значком; виден один экран.
      const look = await frame.locator('body').evaluate(() => {
        const btn = getComputedStyle(document.getElementById('pay')!);
        const st = getComputedStyle(document.getElementById('st')!, '::before');
        const ok = document.getElementById('ok')!;
        return { bg: btn.backgroundColor, mark: st.content, doneHidden: getComputedStyle(ok.closest('section')!).display === 'none' };
      });
      const [r, g, b] = (look.bg.match(/\d+/g) ?? []).map(Number);
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(12);
      expect(look.mark).toContain('✓');
      expect(look.doneHidden).toBe(true);
      await page.keyboard.press('Escape');
    }

    // Форма на весь экран: пустое обязательное поле — ошибка, а не переход; заполнили — экран «Готово».
    await board.locator('.canvas-node.is-prototype', { hasText: 'pay.html' }).dblclick();
    const view = page.getByRole('dialog', { name: 'Прототип pay.html' });
    // Ширина телефона — масштаб 1 (Playwright не попадает кликом в уменьшенный transform iframe).
    await view.getByRole('radio', { name: /390/ }).click();
    const big = view.frameLocator('iframe');
    // Набор поднялся (kit.js с defer) — виден ровно один экран.
    await expect(big.locator('[data-screen].pf-on')).toHaveCount(1);
    // После смены ширины iframe перезагружается: клик может попасть в страницу, где набор ещё не поднялся, — повторяем.
    await expect(async () => {
      await big.locator('#pay').click();
      await expect(big.locator('.field.invalid .error-text')).toHaveText('Обязательное поле', { timeout: 1500 });
    }).toPass({ timeout: 20_000 });
    await expect(big.locator('#ok')).toBeHidden();
    await big.locator('#email').fill('a@b.ru');
    await big.locator('#pay').click();
    await expect(big.locator('#ok')).toBeVisible();
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('карточки на доске: «На доску» из чата, canvas_add card и canvas_update, график — результат таблицы и устаревает', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'docs'));
  fs.writeFileSync(path.join(box.repo, 'docs', 'lesson.md'), '# Урок 1\n');
  const file = path.join(box.repo, 'docs', 'board.canvas');
  fs.writeFileSync(file, BOARD);
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Доска/ }).click();
    await page
      .getByRole('list', { name: 'Доски в проекте' })
      .getByRole('button', { name: /board\.canvas/ })
      .click();
    const board = page.getByRole('application', { name: 'Доска' });
    await expect(board.locator('.canvas-node.is-document')).toBeVisible();

    // Карточка агента в чате доски → «На доску»: та же карточка нодой, markdown-копия — в файле.
    const input = composer(page);
    await input.fill('КАРТОЧКА_ГРАФИКИ');
    await input.press('Enter');
    const card = page.locator('.canvas-side-pane .chat-ui', { hasText: 'Расходы' });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.getByRole('button', { name: 'На доску' }).click();
    const pinned = board.locator('.canvas-node.is-card', { hasText: 'Расходы' });
    await expect(pinned).toBeVisible();
    await expect(pinned.locator('svg').first()).toBeVisible();
    await expect
      .poll(() => (onDisk(file).nodes as { text?: string; pf?: { card?: { title?: string } } }[]).find((n) => n.pf?.card)?.pf?.card?.title)
      .toBe('Расходы');
    const saved = (onDisk(file).nodes as { text?: string; pf?: { card?: unknown } }[]).find((n) => n.pf?.card)!;
    expect(saved.text).toContain('**Расходы**');
    expect(saved.text).toContain('| opus | 42 |');

    // Агент: таблица карточкой, график из неё — результат; правка таблицы — график «Устарел».
    const call = box.calls().find((c) => c.args.includes('--mcp-config'))!;
    const cfg = JSON.parse(call.args[call.args.indexOf('--mcp-config') + 1]) as { mcpServers: Record<string, { url: string }> };
    const url = cfg.mcpServers['purpleflow-canvas'].url;
    let rid = 0;
    const tool = async (name: string, args: object) => {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } }),
      });
      const j = (await r.json()) as { result: { content: { text: string }[]; isError?: boolean } };
      return { text: j.result.content.map((c) => c.text).join('\n'), error: Boolean(j.result.isError) };
    };
    const table = {
      type: 'table',
      columns: ['Тариф', 'Продажи'],
      rows: [
        ['Pro', '10'],
        ['Team', '4'],
      ],
    };
    const bad = await tool('canvas_add', { nodes: [{ type: 'card', card: { blocks: [{ type: 'buttons', items: [{ label: 'Ок' }] }] } }] });
    expect(bad.error).toBe(true);
    expect(bad.text).toContain('кнопок и форм');
    const added = await tool('canvas_add', {
      nodes: [
        { ref: 't', type: 'card', card: { title: 'Тарифы', blocks: [table] }, x: 0, y: 700 },
        {
          ref: 'g',
          type: 'card',
          card: {
            title: 'График тарифов',
            blocks: [{ type: 'chart', kind: 'bar', labels: ['Pro', 'Team'], series: [{ name: 'Продажи', values: [10, 4] }] }],
          },
          near: 't',
          place: 'right',
        },
      ],
      edges: [{ from: 't', to: 'g', label: 'столбцами' }],
    });
    expect(added.error, added.text).toBe(false);
    const tId = /t → \[([0-9a-f]+)\] карточка/.exec(added.text)![1];
    const gId = /g → \[([0-9a-f]+)\] карточка/.exec(added.text)![1];
    await expect(board.locator('.canvas-node.is-card', { hasText: 'Тарифы' }).locator('table')).toBeVisible();
    expect((await tool('canvas_overview', {})).text).toContain(`[${tId}] карточка «Тарифы» (таблица)`);
    expect((await tool('canvas_mark_built', { ids: [gId] })).error).toBe(false);
    // text у карточки — копия: правится только через card.
    expect((await tool('canvas_update', { nodes: [{ id: tId, text: 'x' }] })).text).toContain('через card');
    const upd = await tool('canvas_update', {
      nodes: [
        {
          id: tId,
          card: {
            title: 'Тарифы',
            blocks: [
              {
                ...table,
                rows: [
                  ['Pro', '12'],
                  ['Team', '4'],
                ],
              },
            ],
          },
        },
      ],
    });
    expect(upd.error, upd.text).toBe(false);
    await expect(board.locator('.canvas-node.is-card', { hasText: 'Тарифы' })).toContainText('12');
    await expect(board.locator(`.canvas-node[data-id="${gId}"] .canvas-stale`)).toBeVisible({ timeout: 10_000 });
    expect((await tool('canvas_overview', {})).text).toMatch(new RegExp(`\\[${gId}\\] карточка «График тарифов».*УСТАРЕЛА`));
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('вопросы: списки «вопрос — ответ» (по одному на ТЗ, с названием), «Ответить», «Предложить» — агенту, «Принять» и «Отклонить», canvas_questions', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'docs'));
  fs.writeFileSync(path.join(box.repo, 'docs', 'lesson.md'), '# Урок 1\n');
  const file = path.join(box.repo, 'docs', 'board.canvas');
  fs.writeFileSync(file, BOARD);
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Доска/ }).click();
    await page
      .getByRole('list', { name: 'Доски в проекте' })
      .getByRole('button', { name: /board\.canvas/ })
      .click();
    const board = page.getByRole('application', { name: 'Доска' });
    await expect(board.locator('.canvas-node.is-document')).toBeVisible();
    type Q = { id: string; q: string; a?: string; state: string };
    const qaNode = () => (onDisk(file).nodes as { id: string; text?: string; pf?: { questions?: Q[] } }[]).find((n) => n.pf?.questions);
    const item = (qid: string) => board.locator(`.canvas-qa-item[data-qa="${qid}"]`);
    const field = board.locator('textarea.canvas-qa-field');

    // «Вопрос» в шапке: первый — новый список, второй — пункт в том же списке.
    const addQ = page.getByRole('button', { name: /^Вопрос —/ });
    await addQ.click();
    await expect(field).toBeFocused();
    await field.fill('Кто выставляет счёт?');
    await field.press('Enter');
    await expectMore(page, /Открытые вопросы \(1\)/);
    await addQ.click();
    await field.fill('Какой лимит счёта?');
    await field.press('Enter');
    // Пустой вопрос по Escape не остаётся.
    await addQ.click();
    await field.press('Escape');
    await expect(board.locator('.canvas-node.is-questions')).toHaveCount(1);
    await expect(board.locator('.canvas-qa-item')).toHaveCount(2);
    await expectMore(page, /Открытые вопросы \(2\)/);

    // «Ответить» — ответ под вопросом, принят сразу.
    await item('q1').getByRole('button', { name: 'Ответить' }).click();
    await field.fill('Бухгалтер, вручную');
    await field.press('Enter');
    await expect(item('q1')).toHaveClass(/is-answered/);
    await expect(item('q1').locator('.canvas-qa-a')).toContainText('Бухгалтер, вручную');
    await expectMore(page, /Открытые вопросы \(1\)/);
    await expect
      .poll(() =>
        qaNode()
          ?.pf?.questions?.map((x) => `${x.id}:${x.state}`)
          .join(','),
      )
      .toBe('q1:answered,q2:open');
    expect(qaNode()!.text).toContain('1. Кто выставляет счёт?\n   — ответ: Бухгалтер, вручную');

    // Агент: сводка, «Предложить» уходит ему, ответ ложится предложенным.
    const input = composer(page);
    await input.fill('Что осталось решить?');
    await input.press('Enter');
    await expect.poll(() => box.calls().some((c) => c.args.includes('--mcp-config'))).toBe(true);
    const call = box.calls().find((c) => c.args.includes('--mcp-config'))!;
    const cfg = JSON.parse(call.args[call.args.indexOf('--mcp-config') + 1]) as { mcpServers: Record<string, { url: string }> };
    const url = cfg.mcpServers['purpleflow-canvas'].url;
    let rid = 0;
    const tool = async (name: string, args: object) => {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } }),
      });
      const j = (await r.json()) as { result: { content: { text: string }[]; isError?: boolean } };
      return { text: j.result.content.map((c) => c.text).join('\n'), error: Boolean(j.result.isError) };
    };
    const id = qaNode()!.id;
    expect((await tool('canvas_overview', {})).text).toContain(`Открытые вопросы: ${id}/q2.`);
    await item('q2').getByRole('button', { name: 'Предложить' }).click();
    await expect
      .poll(() => box.calls().some((c) => c.prompt.includes('Предложи ответ на вопрос q2') && c.prompt.includes('Какой лимит счёта?')))
      .toBe(true);
    const r = await tool('canvas_questions', {
      node: id,
      answer: [{ id: 'q2', a: 'До 500 000 ₽: дальше — договор' }],
      add: [{ q: 'Нужен ли акт?', a: 'Да, ежемесячно' }],
    });
    expect(r.error, r.text).toBe(false);
    await expect(item('q2')).toHaveClass(/is-proposed/);
    await expect(item('q3')).toHaveClass(/is-proposed/);
    expect((await tool('canvas_overview', {})).text).toContain(`Ответы ждут человека: ${id}/q2, ${id}/q3.`);
    // Решённое человеком агент без просьбы не перезаписывает; text — копия.
    expect((await tool('canvas_questions', { node: id, answer: [{ id: 'q1', a: 'Робот' }] })).text).toContain('уже решён');
    expect((await tool('canvas_update', { nodes: [{ id, text: 'x' }] })).text).toContain('canvas_questions');

    // Человек: принять q2, отклонить q3.
    await item('q2').getByRole('button', { name: 'Принять' }).click();
    await expect(item('q2')).toHaveClass(/is-answered/);
    await item('q3').getByRole('button', { name: 'Отклонить' }).click();
    await expect(item('q3')).toHaveClass(/is-open/);
    await expect(item('q3').locator('.canvas-qa-a')).toHaveCount(0);
    await expectMore(page, /Открытые вопросы \(1\)/);
    await expect
      .poll(() =>
        qaNode()
          ?.pf?.questions?.map((x) => `${x.id}:${x.state}`)
          .join(','),
      )
      .toBe('q1:answered,q2:answered,q3:open');

    // Списков несколько — по одному на ТЗ: без выбора «Вопрос» создаёт новый, название — щелчком по заголовку.
    await board.focus();
    await page.keyboard.press('Escape');
    await addQ.click();
    await field.fill('Нужен ли второй язык?');
    await field.press('Enter');
    const lists = board.locator('.canvas-node.is-questions');
    await expect(lists).toHaveCount(2);
    const second = lists.filter({ hasText: 'Нужен ли второй язык?' });
    await second.locator('.canvas-qa-title').click();
    const name = second.getByRole('textbox', { name: 'Название списка вопросов' });
    await name.fill('Вопросы — лендинг');
    await name.press('Enter');
    await expect(second.locator('.canvas-qa-title')).toHaveText('Вопросы — лендинг');
    type N = { id: string; text?: string; pf?: { questions?: Q[]; title?: string } };
    const byTitle = (t: string) => (onDisk(file).nodes as N[]).find((n) => n.pf?.title === t);
    await expect.poll(() => byTitle('Вопросы — лендинг')?.text?.split('\n')[0]).toBe('**Вопросы — лендинг**');
    // Выбран список — «Вопрос» добавляет в него.
    await addQ.click();
    await field.fill('Какие цвета?');
    await field.press('Enter');
    await expect(second.locator('.canvas-qa-item')).toHaveCount(2);
    await expect(lists).toHaveCount(2);
    // Агент: свой список с названием, переименование, название в сводке.
    const added = await tool('canvas_add', { nodes: [{ type: 'questions', label: 'Вопросы — оплата', questions: [{ q: 'Валюта?' }] }] });
    expect(added.error, added.text).toBe(false);
    await expect(lists).toHaveCount(3);
    await expect.poll(() => Boolean(byTitle('Вопросы — оплата'))).toBe(true);
    const pay = byTitle('Вопросы — оплата')!;
    expect((await tool('canvas_questions', { node: pay.id, title: 'Вопросы — оплата по счёту' })).error).toBe(false);
    await expect(board.locator('.canvas-qa-title', { hasText: 'Вопросы — оплата по счёту' })).toBeVisible();
    const overview = (await tool('canvas_overview', {})).text;
    expect(overview).toContain('«Вопросы — оплата по счёту»: 1 шт.');
    expect(overview).toContain('«Вопросы — лендинг»: 2 шт.');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('шапка и панели доски: «Сохранить» и ⌘S, инструменты колонкой справа, вкладка «Браузер»', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'docs'));
  fs.writeFileSync(path.join(box.repo, 'docs', 'lesson.md'), '# Урок 1\n');
  const file = path.join(box.repo, 'docs', 'board.canvas');
  fs.writeFileSync(file, BOARD);
  const server = http.createServer((_q, r) =>
    r
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(
        '<body style="margin:0"><a href="/x" style="display:inline-block;margin:20px;padding:160px;background:#fcc">Создать</a></body>',
      ),
  );
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const l = await launch(box, { PURPLEFLOW_CHAT_BROWSER: 'on' });
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Доска/ }).click();
    await page
      .getByRole('list', { name: 'Доски в проекте' })
      .getByRole('button', { name: /board\.canvas/ })
      .click();
    const board = page.getByRole('application', { name: 'Доска' });
    await expect(board.locator('.canvas-node.is-document')).toBeVisible();

    // Инструменты — колонкой справа, в шапке их больше нет.
    const tools = page.getByRole('toolbar', { name: 'Добавить на доску' });
    for (const name of [/^Заметка/, /^Новый документ/, /^Задача/, /^Вопрос/, /^Ссылка/, /^Рамка/])
      await expect(tools.getByRole('button', { name })).toBeVisible();
    // Подпись — при наведении.
    await tools.getByRole('button', { name: /^Задача/ }).hover();
    await expect(tools.getByText('Задача для агента')).toBeVisible();
    await expect(page.locator('.canvas-dock').getByRole('button', { name: /^Заметка/ })).toHaveCount(0);
    const dockBox = (await page.locator('.canvas-dock').boundingBox())!;
    const toolsBox = (await tools.boundingBox())!;
    expect(dockBox.x + dockBox.width).toBeLessThan(toolsBox.x);

    // Правка — «Сохранить», потом сама становится «Сохранено»; ⌘S пишет сразу.
    const saveBtn = page.locator('.canvas-save');
    await expect(saveBtn).toHaveText('Сохранено');
    const before = onDisk(file).nodes.length;
    await tools.getByRole('button', { name: /^Заметка/ }).click();
    await page.keyboard.press('Escape');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    expect(onDisk(file).nodes.length).toBe(before + 1);
    await expect(saveBtn).toHaveText('Сохранено');

    // «Браузер» — вкладка панели рядом с «Чат» и «Файлы».
    await page.getByRole('tab', { name: 'Браузер' }).click();
    await expect(page.locator('.canvas-side-browser')).toBeVisible();
    const side = (await page.locator('.canvas-side').boundingBox())!;
    expect(side.width).toBeGreaterThanOrEqual(520);
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(process.env.PURPLEFLOW_SHOTS, 'pf-canvas-tools.png') });

    // «Указать элемент» — как в чате: элемент страницы чипом в поле ввода под доской.
    const web = page.locator('.canvas-side-browser');
    await web.getByLabel('Адрес').fill(`127.0.0.1:${port}`);
    await web.getByLabel('Адрес').press('Enter');
    // Страница лежит в слое окна поверх панели.
    const view = page.locator('webview');
    await expect
      .poll(() => view.evaluate((w: Electron.WebviewTag) => !w.isLoading() && w.getURL()).catch(() => ''), { timeout: 15_000 })
      .toContain(String(port));
    await web.getByRole('button', { name: 'Указать элемент' }).click();
    await expect(web.getByText(/Наведите на элемент/)).toBeVisible();
    const vb = (await view.boundingBox())!;
    await page.mouse.move(vb.x + 150, vb.y + 140);
    await page.mouse.move(vb.x + 160, vb.y + 145);
    await page.mouse.click(vb.x + 160, vb.y + 145);
    await expect(page.locator('.design-compose textarea')).toHaveValue('⌖a «Создать» ');
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(process.env.PURPLEFLOW_SHOTS, 'pf-canvas-pick.png') });
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    server.close();
  }
});

test('карта: «Карта» в инструментах, ветки с клавиатуры, свернуть, удалить, «В заметку», агент — outline', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'docs'));
  fs.writeFileSync(path.join(box.repo, 'docs', 'lesson.md'), '# Урок 1\n');
  const file = path.join(box.repo, 'docs', 'board.canvas');
  fs.writeFileSync(file, BOARD);
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Доска/ }).click();
    await page
      .getByRole('list', { name: 'Доски в проекте' })
      .getByRole('button', { name: /board\.canvas/ })
      .click();
    const board = page.getByRole('application', { name: 'Доска' });
    await expect(board.locator('.canvas-node.is-document')).toBeVisible();
    type N = { id: string; text?: string; fromNode?: string; pf?: { mindmap?: unknown } };
    const mapNode = () => (onDisk(file).nodes as N[]).find((n) => n.pf?.mindmap);

    // Новая карта: тема сразу правится; Tab — дочерняя, Enter — готово, ещё Enter — соседняя.
    await page
      .getByRole('toolbar', { name: 'Добавить на доску' })
      .getByRole('button', { name: /^Карта/ })
      .click();
    const map = board.locator('.canvas-node.is-mindmap');
    await expect(map).toHaveCount(1);
    const field = map.locator('input.canvas-map-field');
    await expect(field).toBeFocused();
    await field.fill('Оплата по счёту');
    await field.press('Tab');
    await expect(field).toBeFocused();
    await field.fill('Кто платит');
    await field.press('Enter');
    await expect(field).toHaveCount(0);
    await page.keyboard.press('Enter');
    await field.fill('Документы');
    await field.press('Tab');
    await field.fill('счёт');
    await field.press('Tab');
    await field.fill('акт');
    await field.press('Enter');
    // ⇧Tab — «акт» на уровень выше (рядом с «счёт»? нет — рядом с его родителем «счёт» → под «Документы»).
    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => mapNode()?.text).toBe('# Оплата по счёту\n\n- Кто платит\n- Документы\n  - счёт\n  - акт');

    // Пустой новый пункт по Esc уходит; Delete убирает выбранную ветку, а не ноду доски.
    const item = (t: string) => map.locator('.canvas-map-item', { hasText: new RegExp(`^${t}$`) });
    await item('Кто платит').click();
    await page.keyboard.press('Tab');
    await expect(field).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(map.locator('.canvas-map-item')).toHaveCount(5);
    await page.keyboard.press('Delete');
    await expect(item('Кто платит')).toHaveCount(0);
    await expect(map).toHaveCount(1);

    // Мышью: «+» у ветки — снизу соседняя, справа дочерняя (видны под курсором и у выбранной).
    await item('Документы').hover();
    await map.getByRole('button', { name: 'Соседняя ветка: Документы' }).click();
    await expect(field).toBeFocused();
    await field.fill('Сроки');
    await field.press('Enter');
    await expect(item('Сроки')).toBeVisible();
    await expect.poll(() => mapNode()?.text).toBe('# Оплата по счёту\n\n- Документы\n  - счёт\n  - акт\n- Сроки');
    await page.keyboard.press('Delete');
    await expect(item('Сроки')).toHaveCount(0);

    // Пробел — свернуть ветку: дети скрыты, на ней — их число; щелчок по числу — развернуть.
    await item('Документы').click();
    await page.keyboard.press(' ');
    await expect(item('счёт')).toHaveCount(0);
    await map.getByRole('button', { name: 'Развернуть: 2' }).click();
    await expect(item('счёт')).toBeVisible();

    // «В заметку»: ветка — заметкой со стрелкой от карты.
    await item('Документы').click();
    await map.getByRole('button', { name: /В заметку/ }).click();
    await expect.poll(() => (onDisk(file).nodes as N[]).some((n) => n.text === '### Документы\n\n- счёт\n- акт')).toBe(true);
    const note = (onDisk(file).nodes as N[]).find((n) => n.text?.startsWith('### Документы'))!;
    expect(
      (onDisk(file) as unknown as { edges: N[] }).edges.some(
        (e) => e.fromNode === mapNode()!.id && (e as { toNode?: string }).toNode === note.id,
      ),
    ).toBe(true);

    await item('счёт').click();
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(process.env.PURPLEFLOW_SHOTS, 'pf-canvas-map.png') });
    // Агент: карта из outline, правка целиком, ветки в сводке; text у карты не правится.
    const input = composer(page);
    await input.fill('Разложи тему');
    await input.press('Enter');
    await expect.poll(() => box.calls().some((c) => c.args.includes('--mcp-config'))).toBe(true);
    const call = box.calls().find((c) => c.args.includes('--mcp-config'))!;
    const cfg = JSON.parse(call.args[call.args.indexOf('--mcp-config') + 1]) as { mcpServers: Record<string, { url: string }> };
    const url = cfg.mcpServers['purpleflow-canvas'].url;
    let rid = 0;
    const tool = async (name: string, args: object) => {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } }),
      });
      const j = (await r.json()) as { result: { content: { text: string }[]; isError?: boolean } };
      return { text: j.result.content.map((c) => c.text).join('\n'), error: Boolean(j.result.isError) };
    };
    const added = await tool('canvas_add', { nodes: [{ type: 'mindmap', outline: '# Лендинг\n- Аудитория\n  - студенты\n- Блоки' }] });
    expect(added.error, added.text).toBe(false);
    await page.getByRole('button', { name: /^Показать всё/ }).click();
    await expect(map).toHaveCount(2);
    // Мелко — у карты только тема крупно.
    await expect(map.filter({ hasText: 'Лендинг' })).toHaveCount(1);
    const landing = () => (onDisk(file).nodes as N[]).find((n) => n.text?.startsWith('# Лендинг'));
    await expect.poll(() => Boolean(landing())).toBe(true);
    const id = landing()!.id;
    expect(
      (await tool('canvas_update', { nodes: [{ id, outline: '# Лендинг\n- Аудитория\n  - студенты\n  - выпускники\n- Блоки' }] })).error,
    ).toBe(false);
    await expect.poll(() => landing()?.text).toBe('# Лендинг\n\n- Аудитория\n  - студенты\n  - выпускники\n- Блоки');
    expect((await tool('canvas_update', { nodes: [{ id, text: 'x' }] })).text).toContain('outline');
    const overview = (await tool('canvas_overview', {})).text;
    expect(overview).toContain(`[${id}] карта «Лендинг»: веток — 4`);
    expect(overview).toContain('  - Аудитория\n    - студенты\n    - выпускники\n  - Блоки');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

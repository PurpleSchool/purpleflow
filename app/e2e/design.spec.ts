import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { expect, test, type Page, type Locator } from '@playwright/test';
import { launch, makeSandbox, openRepoProject, pickInPage, quit } from './harness';

/** Открыть панель слева вкладкой над ней (повторное нажатие закрыло бы её). */
async function panel(page: Page, name: 'Слои' | 'Чат' | 'Система') {
  const b = page.getByRole('tablist', { name: 'Панели макета' }).getByRole('tab', { name, exact: true });
  if ((await b.getAttribute('aria-selected')) !== 'true') await b.click();
  await expect(b).toHaveAttribute('aria-selected', 'true');
}
/** Поле ввода чата — одной строкой внизу холста. */
// Поле ввода: внизу холста, а при открытой панели «Чат» — в ней, под лентой.
const composeBox = (page: Page) => page.locator('.design-compose, .design-side-chat .chat-compose-wrap:not([hidden])');
const composer = (page: Page) => composeBox(page).locator('.chat-compose textarea');
/** Сохранить макет (как «Сохранить» в шапке: автосохранения нет) и прочитать файл с диска. */
async function onDisk(page: Page, file: string): Promise<string> {
  await page.evaluate(
    (f) => (window as unknown as { purpleflow: { design: { save(f: string): Promise<unknown> } } }).purpleflow.design.save(f),
    file,
  );
  return fs.readFileSync(file, 'utf8');
}

// Сессия «Дизайн»: макет .pen из проекта, холст и слои, чат с агентом справа, вкладка «Макеты» и фильтр истории.
const PEN = {
  version: '2.25',
  variables: {},
  children: [
    {
      id: 'home1',
      type: 'frame',
      name: 'Главная',
      x: 0,
      y: 0,
      width: 800,
      height: 500,
      fill: '#FFFFFF',
      layout: 'none',
      children: [
        { id: 'ttl01', type: 'text', name: 'Заголовок', x: 40, y: 40, content: 'Привет', fontSize: 32, fill: '#111111' },
        { id: 'btn01', type: 'rectangle', name: 'Кнопка', x: 40, y: 120, width: 200, height: 48, fill: '#8A74EE' },
      ],
    },
  ],
};

test('дизайн: потерянные при переносе в общую систему ссылки — «Вернуть ссылки» в «Системе»', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'design'));
  const file = path.join(box.repo, 'design', 'landing.pen');
  const root = { ...PEN.children[0], layout: 'vertical', padding: ['$ds:v', '$h'] };
  fs.writeFileSync(file, JSON.stringify({ ...PEN, imports: { ds: 'design-system.lib.pen' }, children: [root] }, null, 2));
  fs.writeFileSync(
    path.join(box.repo, 'design', 'design-system.lib.pen'),
    JSON.stringify({
      version: '2.25',
      variables: { v: { type: 'number', value: 28 }, h: { type: 'number', value: 32 } },
      children: [],
    }),
  );
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /landing\.pen/ })
      .click();
    await panel(page, 'Система');
    await expect(page.getByText('Потерянные ссылки: 1')).toBeVisible();
    await page.getByRole('button', { name: 'Вернуть ссылки' }).click();
    await expect(page.getByText(/Потерянные ссылки/)).toHaveCount(0);
    expect(JSON.parse(await onDisk(page, file)).children[0].padding).toEqual(['$ds:v', '$ds:h']);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('дизайн: «Создать → Дизайн», макет из проекта, холст, слои и инспектор, чат, «Макеты» и фильтр истории', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'design'));
  const file = path.join(box.repo, 'design', 'landing.pen');
  fs.writeFileSync(file, JSON.stringify(PEN, null, 2));
  const l = await launch(box);
  const { page } = l;
  try {
    // Проект подключён — его макеты видны при выборе файла.
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await expect(page.getByRole('heading', { name: 'Новый дизайн' })).toBeVisible();
    const inProject = page.getByRole('list', { name: 'Макеты в проекте' });
    await inProject.getByRole('button', { name: /landing\.pen/ }).click();

    // Экран сессии: файл в шапке, фрейм в списке, слои и инспектор по клику.
    await expect(page.getByLabel('Название сессии')).toHaveValue('landing');
    await expect(page.locator('.design-file-chip')).toContainText('landing.pen');
    // Название правится прямо в шапке.
    await page.getByLabel('Название сессии').fill('Лендинг v2');
    await page.getByLabel('Название сессии').press('Enter');
    await expect(page.getByRole('navigation', { name: 'История' })).toContainText('Лендинг v2');
    await page.getByLabel('Название сессии').fill('landing');
    await page.getByLabel('Название сессии').press('Enter');
    await expect(page.getByRole('img', { name: 'Холст макета' }).or(page.locator('canvas.design-canvas'))).toBeVisible();
    // Дерево тянется за правый край.
    const aside = page.locator('aside.design-layers');
    const w0 = (await aside.boundingBox())!.width;
    const grip = (await page.getByRole('separator', { name: 'Ширина дерева' }).boundingBox())!;
    await page.mouse.move(grip.x + 3, grip.y + 100);
    await page.mouse.down();
    await page.mouse.move(grip.x + 83, grip.y + 100, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await aside.boundingBox())!.width).toBeGreaterThan(w0 + 60);
    // Панель закрывается и возвращается вкладкой над ней.
    await page.getByRole('button', { name: 'Закрыть панель' }).click();
    await expect(page.getByRole('list', { name: 'Слои' })).toBeHidden();
    await panel(page, 'Слои');
    await expect.poll(async () => (await aside.boundingBox())!.width).toBeGreaterThan(w0 + 60);
    // Дерево: фрейм раскрывается стрелкой без выделения и сворачивается обратно.
    const tree = page.getByRole('list', { name: 'Слои' });
    await tree.getByRole('button', { name: 'Раскрыть' }).first().click();
    await expect(tree).toContainText('Заголовок');
    await tree.getByRole('button', { name: 'Свернуть' }).first().click();
    await expect(tree).not.toContainText('Заголовок');
    await page
      .locator('.design-frames')
      .getByRole('button', { name: /Главная/ })
      .click();
    const layers = page.getByRole('list', { name: 'Слои' });
    await expect(layers).toContainText('Заголовок');
    const body = page.locator('.design-body');
    await layers.getByRole('button', { name: /Кнопка/ }).click();
    const inspector = page.getByRole('complementary', { name: 'Свойства' });
    // Панель свойств — только у выделенного: сняли выделение (Esc) — уехала, выделили снова — вернулась.
    await expect(body).not.toHaveClass(/is-props-hidden/);
    await page.locator('canvas.design-canvas').focus();
    await page.keyboard.press('Escape');
    await expect(body).toHaveClass(/is-props-hidden/);
    await expect(page.getByRole('button', { name: 'Показать панель свойств' })).toHaveCount(0);
    // Без выделения ветка в слоях свернулась — выделяем снова через фрейм.
    await page
      .locator('.design-frames')
      .getByRole('button', { name: /Главная/ })
      .click();
    await layers.getByRole('button', { name: /Кнопка/ }).click();
    await expect(body).not.toHaveClass(/is-props-hidden/);
    await expect(inspector.getByLabel('Имя')).toHaveValue('Кнопка');
    await expect(inspector.getByLabel('Ширина', { exact: true })).toHaveValue('200');
    await expect(inspector.getByLabel('Высота', { exact: true })).toHaveValue('48');
    // Панель свойств сворачивается и возвращается кнопкой на холсте.
    await inspector.getByRole('button', { name: 'Свернуть панель свойств' }).click();
    await page.getByRole('button', { name: 'Показать панель свойств' }).click();
    await expect(inspector.getByLabel('Ширина', { exact: true })).toHaveValue('200');

    // Экспорт PNG выбранного — в файл, который выбрал человек.
    const png = path.join(box.root, 'btn.png');
    await l.app.evaluate(({ dialog }, f) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: f })) as typeof dialog.showSaveDialog;
    }, png);
    // Экспорт по умолчанию — PNG в 2×.
    await page.getByRole('button', { name: 'Экспортировать' }).click();
    await expect.poll(() => (fs.existsSync(png) ? fs.statSync(png).size : 0)).toBeGreaterThan(100);
    expect(fs.readFileSync(png).subarray(1, 4).toString()).toBe('PNG');

    // Поле чата — внизу холста. ⌘C на выделенном блоке, ⌘V в поле — ссылка на блок чипом;
    // агенту уходит адрес узла. Backspace стирает чип целиком.
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.press(`${mod}+c`);
    const input = composer(page);
    await input.click();
    await page.keyboard.press(`${mod}+v`);
    await expect(input).toHaveValue('⌖Прямоугольник «Кнопка» ');
    await input.press('ArrowLeft');
    await input.press('Backspace');
    await expect(input).toHaveValue('');
    await input.press('End');
    await page.keyboard.press(`${mod}+v`);
    await expect(input).toHaveValue('⌖Прямоугольник «Кнопка» ');
    await expect(page.locator('.design-compose .compose-chip.is-pick')).toHaveText('⌖Прямоугольник «Кнопка»');
    // Русская раскладка на Windows и Linux: Ctrl+C приходит с key «с» (кириллица) — блок всё равно в буфере (#96).
    await l.app.evaluate(({ clipboard }) => clipboard.writeText('пусто'));
    await page.evaluate(() =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'с', code: 'KeyC', ctrlKey: true, bubbles: true, cancelable: true })),
    );
    await expect.poll(() => l.app.evaluate(({ clipboard }) => clipboard.readText())).toContain('purpleflowRef');
    await input.pressSequentially('Что на макете?');
    await input.press('Enter');
    await expect.poll(() => box.calls().some((c) => c.prompt.includes('адрес узла `btn01`'))).toBe(true);
    // Чат не на виду — ответ всплывает над полем; «Открыть чат» открывает ленту слева.
    await expect(page.getByRole('status', { name: 'Ответ агента' })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Открыть чат' }).click();
    await expect(page.locator('.design-side-chat .chat-msg.is-assistant')).toBeVisible();
    // Чат открыт — поле ввода переехало в панель, под ленту; на холсте его больше нет.
    await expect(page.locator('.design-side-chat .chat-compose')).toBeVisible();
    await expect(page.locator('.design-compose')).toHaveCount(0);
    await expect(page.getByRole('status', { name: 'Ответ агента' })).toBeHidden();
    // Ход чата (не генерация названия): системный промпт говорит о макете.
    await expect
      .poll(() => box.calls().some((c) => c.args.join(' ').includes('Сессия дизайна') && c.args.join(' ').includes(file)))
      .toBe(true);

    // История: строка «Дизайн», фильтр «Дизайн» — только сессии дизайна.
    const history = page.getByRole('navigation', { name: 'История' });
    await expect(history.locator('.side-chat-row.is-design')).toContainText('landing');
    await page
      .locator('.side-filter')
      .getByRole('tab', { name: /Дизайн/ })
      .click();
    await expect(history.locator('.side-run')).toHaveCount(1);

    // Вкладка «Макеты» проекта: файл, «Продолжить» — в ту же сессию.
    await page.getByRole('button', { name: 'Проекты' }).click();
    await page.getByRole('menuitem', { name: 'Все проекты' }).click();
    await page.locator('.project-card', { hasText: 'demo' }).first().click();
    await page.getByRole('tab', { name: /Макеты/ }).click();
    const designs = page.getByRole('region', { name: 'Макеты проекта' });
    await expect(designs).toContainText('landing.pen');
    // Превью макета — картинкой (первый фрейм), а не значком.
    await expect(designs.locator('.design-thumb img')).toHaveCount(1, { timeout: 20_000 });
    expect(await designs.locator('.design-thumb img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(100);
    await designs.getByRole('button', { name: 'Продолжить' }).click();
    await expect(page.getByLabel('Название сессии')).toHaveValue('landing');

    // «Продолжить» на главной: сессия дизайна открывается дизайном, а не чатом.
    await page.getByRole('button', { name: 'Главная' }).click();
    const recent = page.getByRole('region', { name: 'Продолжить' });
    await expect(recent.getByRole('button', { name: /landing/ })).toContainText('Дизайн');
    await recent.getByRole('button', { name: /landing/ }).click();
    await expect(page.getByLabel('Название сессии')).toHaveValue('landing');

    // Файл пропал — сессия честно говорит об этом.
    fs.rmSync(file);
    await page.getByRole('button', { name: 'Перечитать файл' }).click();
    await expect(page.getByText('Файл макета не найден')).toBeVisible();
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('дизайн: «Новый макет…» создаёт файл в выбранной папке и сразу открывает его', async () => {
  const box = makeSandbox();
  const l = await launch(box);
  const { page } = l;
  try {
    const target = path.join(box.root, 'макеты', 'Лендинг.pen');
    await l.app.evaluate(({ dialog }, f) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: f })) as typeof dialog.showSaveDialog;
    }, target);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page.getByRole('button', { name: 'Новый макет…' }).click();
    await expect(page.getByLabel('Название сессии')).toHaveValue('Лендинг');
    expect(JSON.parse(fs.readFileSync(target, 'utf8')).children[0].type).toBe('frame');
    await expect(page.locator('.design-frames')).toContainText('Desktop');
    // Без проекта — в шапке «Без проекта».
    await page.getByRole('button', { name: 'Ещё' }).click();
    await expect(page.getByRole('menu', { name: 'Сессия' })).toContainText('Без проекта');
    await page.keyboard.press('Escape');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('дизайн: агент правит макет через MCP — файл, холст, отмена хода, правка снаружи и SVG', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'design'));
  const file = path.join(box.repo, 'design', 'landing.pen');
  fs.writeFileSync(file, JSON.stringify(PEN, null, 2));
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /landing\.pen/ })
      .click();
    await expect(page.getByLabel('Название сессии')).toHaveValue('landing');

    // Ход агента: инструменты MCP дизайна — правка, вставка, скриншот; ошибочная правка не ломает документ.
    await panel(page, 'Чат');
    const input = composer(page);
    await input.fill('Поправь заголовок ДИЗАЙН_ПРАВКА');
    await input.press('Enter');
    // Пока агент работает — его курсор и перелив у блока, за который он взялся, — слоем над рисунком холста.
    await expect(page.locator('canvas.design-agent-layer[data-agent="Claude"]')).toBeAttached({ timeout: 30_000 });
    const answer = page.locator('.design-side-chat .chat-msg.is-assistant').last();
    await expect(answer).toContainText('Фреймов: 1', { timeout: 30_000 });
    await expect(answer).toContainText('Скриншот: image');
    // Дерево — строкой на узел, а не JSON: так дешевле в токенах.
    await expect(answer).toContainText('Дерево: text ttl01 «Заголовок» @40,40 "Привет"');
    await expect(answer).toContainText('Ошибка: Нет узла');
    // На диске — правка агента в формате исходного файла (отступ 2).
    await expect.poll(() => onDisk(page, file)).toContain('"content": "Агент был здесь"');
    expect(fs.readFileSync(file, 'utf8')).toContain('Плашка агента');
    // В окне — тоже: слои фрейма с новой плашкой.
    await panel(page, 'Слои');
    await page
      .locator('.design-frames')
      .getByRole('button', { name: /Главная/ })
      .click();
    await expect(page.getByRole('list', { name: 'Слои' })).toContainText('Плашка агента');

    // «Отменить правки макета» под ответом — весь ход агента назад.
    await panel(page, 'Чат');
    await page.getByRole('button', { name: 'Отменить правки макета' }).click();
    // Сначала — вопрос: «Нет» оставляет правки, «Откатить» — откатывает.
    const ask = page.getByRole('group', { name: 'Подтвердить откат' });
    await ask.getByRole('button', { name: 'Нет' }).click();
    await expect(ask).toBeHidden();
    expect(await onDisk(page, file)).toContain('Агент был здесь');
    await page.getByRole('button', { name: 'Отменить правки макета' }).click();
    await ask.getByRole('button', { name: 'Откатить' }).click();
    await expect.poll(() => onDisk(page, file)).not.toContain('Агент был здесь');
    expect(fs.readFileSync(file, 'utf8')).not.toContain('Плашка агента');
    await panel(page, 'Слои');
    await expect(page.getByRole('list', { name: 'Слои' })).not.toContainText('Плашка агента');

    // Файл поменяли снаружи (git pull, редактор) — окно подхватывает.
    const changed = structuredClone(PEN);
    changed.children[0].children.push({
      id: 'ext01',
      type: 'rectangle',
      name: 'Снаружи',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      fill: '#000000',
    } as never);
    fs.writeFileSync(file, JSON.stringify(changed, null, 2));
    await expect(page.getByRole('list', { name: 'Слои' })).toContainText('Снаружи');

    // SVG выбранного фрейма — векторный файл.
    const svg = path.join(box.root, 'frame.svg');
    await l.app.evaluate(({ dialog }, f) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: f })) as typeof dialog.showSaveDialog;
    }, svg);
    await page.getByRole('radio', { name: 'SVG' }).click();
    await page.getByRole('button', { name: 'Экспортировать' }).click();
    await expect.poll(() => (fs.existsSync(svg) ? fs.readFileSync(svg, 'utf8') : '')).toContain('<svg');
    const text = fs.readFileSync(svg, 'utf8');
    expect(text).toContain('Привет');
    expect(text).toMatch(/<path d="M/);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

/** Меню видно целиком: в каждом углу и в середине сверху лежит оно само, а не край секции или панели (#101). */
async function expectWhole(menu: Locator) {
  await expect(menu).toBeVisible();
  await expect
    .poll(() =>
      menu.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const at = (x: number, y: number) => el.contains(document.elementFromPoint(x, y));
        const [l, t, rt, b] = [r.left + 14, r.top + 14, r.right - 14, r.bottom - 14];
        return r.height > 60 && [at(l, t), at(rt, t), at(l, b), at(rt, b), at((l + rt) / 2, (t + b) / 2)].every(Boolean);
      }),
    )
    .toBe(true);
}

test('дизайн: «Система» — токены, тёмная тема, привязка полей к токенам, переименование, стиль текста', async () => {
  const box = makeSandbox();
  const file = path.join(box.repo, 'ds.pen');
  const pen = {
    version: '2.25',
    variables: { brand: { type: 'color', value: '#8A74EE' } },
    children: [
      {
        id: 'card1',
        type: 'frame',
        name: 'Карточка',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        fill: '$brand',
        layout: 'vertical',
        gap: 12,
        children: [{ id: 'ttl01', type: 'text', name: 'Заголовок', content: 'Привет', fontSize: 32, fontWeight: '700' }],
      },
    ],
  };
  fs.writeFileSync(file, JSON.stringify(pen, null, 2));
  const l = await launch(box);
  const { page } = l;
  type Disk = { variables: Record<string, { type: string; value: unknown }>; themes?: unknown; children: Record<string, unknown>[] };
  const disk = async () => JSON.parse(await onDisk(page, file)) as Disk;
  const card = async () => (await disk()).children[0];
  const title = async () => ((await card()).children as Record<string, unknown>[])[0];
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /ds\.pen/ })
      .click();
    await expect(page.getByLabel('Название сессии')).toHaveValue('ds');

    // Токен в «Системе»: используется 1 раз; новое значение — в файле.
    await panel(page, 'Система');
    const colors = page.getByRole('list', { name: 'Цвета' });
    await expect(colors.locator('.ds-row')).toHaveCount(1);
    await expect(colors.locator('.ds-uses')).toHaveText('1');
    await colors.getByLabel('$brand', { exact: true }).fill('#112233');
    await colors.getByLabel('$brand', { exact: true }).press('Enter');
    await expect.poll(async () => (await disk()).variables.brand.value).toBe('#112233');

    // Тёмная тема: у цвета — второе значение; разошлись — в файле варианты по темам.
    await page.getByRole('button', { name: 'Добавить тёмную тему' }).click();
    await expect.poll(async () => (await disk()).themes).toEqual({ mode: ['light', 'dark'] });
    await colors.getByLabel('$brand (Тёмная)', { exact: true }).fill('#000000');
    await colors.getByLabel('$brand (Тёмная)', { exact: true }).press('Enter');
    await expect
      .poll(async () => (await disk()).variables.brand.value)
      .toEqual([
        { value: '#112233', theme: { mode: 'light' } },
        { value: '#000000', theme: { mode: 'dark' } },
      ]);

    // Свойства фрейма: заливка — чип токена; тема фрейма — тёмная.
    await panel(page, 'Слои');
    await page
      .locator('.design-frames')
      .getByRole('button', { name: /Карточка/ })
      .click();
    const inspector = page.getByRole('complementary', { name: 'Свойства' });
    await expect(inspector.locator('.insp-token-chip')).toHaveText('brand');
    await inspector.getByRole('button', { name: 'Тема' }).click();
    await page.getByRole('option', { name: 'Тема: тёмная' }).click();
    await expect.poll(async () => (await card()).theme).toEqual({ mode: 'dark' });

    // Меню свойств не обрезаются секцией и краем панели: выбор токена, вид заливки, вид эффекта.
    const picker = page.getByRole('listbox', { name: 'Токены' });
    await inspector.locator('.insp-token-chip').click();
    await expectWhole(picker);
    await inspector.locator('.insp-token-chip').click();
    await expect(picker).toHaveCount(0);
    await inspector.getByRole('button', { name: 'Токен: gap' }).click();
    await expectWhole(picker);
    await inspector.getByRole('button', { name: 'Токен: gap' }).click();
    for (const name of ['Ещё заливка', 'Добавить эффект']) {
      await inspector.getByRole('button', { name }).click();
      await expectWhole(page.getByRole('menu'));
      await inspector.getByRole('button', { name }).click();
      await expect(page.getByRole('menu')).toHaveCount(0);
    }

    // Отступ — в новый токен из его значения; переименовать токен — ссылки следом.
    await inspector.getByRole('button', { name: 'Токен: gap' }).click();
    await page.getByRole('button', { name: 'Токен из этого значения' }).click();
    await page.getByLabel('Имя нового токена').fill('space-m');
    await page.getByLabel('Имя нового токена').press('Enter');
    await expect.poll(async () => (await card()).gap).toBe('$space-m');
    expect((await disk()).variables['space-m']).toEqual({ type: 'number', value: 12 });
    await panel(page, 'Система');
    await page.getByRole('list', { name: 'Числа' }).getByRole('button', { name: '$space-m', exact: true }).click();
    await page.getByLabel('Имя токена').fill('gap-m');
    await page.getByLabel('Имя токена').press('Enter');
    await expect.poll(async () => (await card()).gap).toBe('$gap-m');
    expect((await disk()).variables['space-m']).toBeUndefined();

    // Отвязать заливку — в файле снова цвет (тёмной темы фрейма).
    await panel(page, 'Слои');
    await inspector.locator('.insp-token').first().hover();
    await inspector.getByRole('button', { name: 'Отвязать от $brand' }).click();
    await expect.poll(async () => (await card()).fill).toBe('#000000');

    // Стиль текста из выделенного текста: токены «text-h1-…» и привязка.
    await page
      .locator('.design-tree')
      .getByRole('button', { name: /Заголовок/ })
      .click();
    await panel(page, 'Система');
    await page.getByRole('button', { name: 'Стиль из выделенного текста' }).click();
    await page.getByLabel('Имя стиля').fill('h1');
    await page.getByLabel('Имя стиля').press('Enter');
    await expect.poll(async () => (await title()).fontSize).toBe('$text-h1-size');
    expect((await disk()).variables['text-h1-weight']).toEqual({ type: 'string', value: '700' });
    await expect(page.getByRole('list', { name: 'Стили текста' })).toContainText('h1');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('дизайн: компоненты — сделать, перенести в общую систему одним ⌘Z, вставить экземпляр, отвязать', async () => {
  const box = makeSandbox();
  const dir = path.join(box.repo, 'design');
  fs.mkdirSync(dir);
  const file = path.join(dir, 'cards.pen');
  const libFile = path.join(dir, 'design-system.lib.pen');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: '2.25',
      imports: { ds: 'design-system.lib.pen' },
      variables: { brand: { type: 'color', value: '#8A74EE' } },
      children: [
        {
          id: 'home1',
          type: 'frame',
          name: 'Главная',
          x: 0,
          y: 0,
          width: 600,
          height: 400,
          fill: '#FFFFFF',
          layout: 'none',
          children: [
            { id: 'ttl01', type: 'text', name: 'Заголовок', x: 40, y: 20, content: 'Тарифы', fontSize: 24, fill: '#111111' },
            {
              id: 'card1',
              type: 'frame',
              name: 'Карточка',
              x: 40,
              y: 80,
              width: 240,
              height: 120,
              fill: '$brand',
              layout: 'none',
              children: [{ id: 'cap01', type: 'text', name: 'Подпись', x: 16, y: 16, content: 'Базовый', fill: '#FFFFFF' }],
            },
          ],
        },
      ],
    }),
  );
  fs.writeFileSync(libFile, JSON.stringify({ version: '2.25', children: [] }));
  type N = Record<string, unknown> & { children?: N[] };
  type Doc = { variables?: Record<string, unknown>; children: N[] };
  const read = async (f: string) => JSON.parse(await onDisk(page, f)) as Doc;
  const find = (l: N[], id: string): N | undefined => {
    for (const n of l) {
      if (n.id === id) return n;
      const r = n.children && find(n.children, id);
      if (r) return r;
    }
  };
  const l = await launch(box);
  const { page } = l;
  const inspector = page.getByRole('complementary', { name: 'Свойства' });
  const pick = async (child: RegExp) => {
    await panel(page, 'Слои');
    await page
      .locator('.design-frames')
      .getByRole('button', { name: /Главная/ })
      .first()
      .click();
    await page.locator('.design-tree').getByRole('button', { name: child }).first().click();
  };
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /cards\.pen/ })
      .click();

    // Обычный блок — компонентом макета.
    await pick(/Заголовок/);
    await inspector.getByRole('button', { name: 'Сделать компонентом' }).click();
    await expect.poll(async () => find((await read(file)).children, 'ttl01')?.reusable).toBe(true);

    // Карточка — в общую систему: компонент в её файле (с токеном макета), в макете — экземпляр.
    await pick(/Карточка/);
    await inspector.getByRole('button', { name: 'В общую систему' }).click();
    await expect.poll(async () => (await read(libFile)).children.length).toBe(1);
    const comp = (await read(libFile)).children[0];
    expect(comp).toMatchObject({ name: 'Карточка', reusable: true, fill: '$brand', width: 240 });
    expect((await read(libFile)).variables).toEqual({ brand: { type: 'color', value: '#8A74EE' } });
    await expect
      .poll(async () => find((await read(file)).children, 'card1'))
      .toEqual({ type: 'ref', id: 'card1', ref: `ds:${comp.id}`, x: 40, y: 80 });
    await expect(inspector.locator('.insp-badge')).toContainText('Экземпляр «Карточка» из общей системы');

    // Один ⌘Z отменяет перенос в обоих файлах, ⇧⌘Z возвращает.
    await panel(page, 'Система');
    await page.locator('.ds-group-head h4').first().click();
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(async () => find((await read(file)).children, 'card1')?.type).toBe('frame');
    await expect.poll(async () => (await read(libFile)).children.length).toBe(0);
    await page.keyboard.press(`${mod}+Shift+z`);
    await expect.poll(async () => (await read(libFile)).children.length).toBe(1);
    await expect.poll(async () => find((await read(file)).children, 'card1')?.type).toBe('ref');

    // «Система»: компонент с числом экземпляров; «Вставить» ставит ещё один в макет.
    const row = page.locator('.ds-comp').filter({ hasText: 'В макете: 1' });
    await expect(row).toHaveCount(1);
    await row.getByRole('button', { name: /^Вставить/ }).click();
    await expect.poll(async () => JSON.stringify((await read(file)).children).split(`"ds:${comp.id}"`).length - 1).toBe(2);
    await expect(page.locator('.ds-comp').filter({ hasText: 'В макете: 2' })).toHaveCount(1);
    if (process.env.PF_SHOT) await page.screenshot({ path: `${process.env.PF_SHOT}-components.png` });

    // Отвязать экземпляр: обычная копия с подписью, свои id у узлов.
    await pick(/Карточка/);
    if (process.env.PF_SHOT) await page.screenshot({ path: `${process.env.PF_SHOT}-instance.png` });
    await inspector.getByRole('button', { name: 'Отвязать от компонента' }).click();
    await expect.poll(async () => find((await read(file)).children, 'card1')?.type).toBe('frame');
    const copy = find((await read(file)).children, 'card1')!;
    expect(copy.fill).toBe('$ds:brand');
    expect(copy.children![0]).toMatchObject({ type: 'text', content: 'Базовый' });
    expect(copy.children![0].id).not.toBe(comp.children && (comp.children as N[])[0].id);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});
test('дизайн: компоненты системы — группы по префиксу имени, свернуть, поиск, переименование в группе', async () => {
  const box = makeSandbox();
  const dir = path.join(box.repo, 'design');
  fs.mkdirSync(dir);
  const file = path.join(dir, 'screen.pen');
  const libFile = path.join(dir, 'design-system.lib.pen');
  const comp = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id,
    type: 'frame',
    name,
    reusable: true,
    x: 0,
    y: 0,
    width: 40,
    height: 40,
    fill: '#5B8DEF',
    ...extra,
  });
  fs.writeFileSync(
    libFile,
    JSON.stringify({
      version: '2.25',
      children: [
        comp('star1', 'Icon Star', { fill: '#FAFAFA' }),
        comp('logo1', 'Logo+labels', { width: 600, height: 40, fill: '#111111' }),
        comp('tchat', 'Icon tool · Чат'),
        comp('timg1', 'Icon tool · Изображения'),
        comp('tspel', 'Icon tool · Орфография'),
        comp('btnp1', 'Button/Primary'),
        comp('btns1', 'Button/Secondary'),
        comp('cardx', 'Card · одна'),
      ],
    }),
  );
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: '2.25',
      imports: { ds: 'design-system.lib.pen' },
      children: [{ id: 'home1', type: 'frame', name: 'Главная', x: 0, y: 0, width: 400, height: 300, fill: '#FFFFFF' }],
    }),
  );
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /screen\.pen/ })
      .click();
    await panel(page, 'Система');

    // Две группы на месте первого своего; одиночка «Card · одна» — под полным именем.
    const heads = page.locator('.ds-comp-group-head');
    await expect(heads).toHaveText(['Icon tool3', 'Button2']);
    const names = page.locator('.ds-comps .ds-comp input');
    const values = () => names.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    await expect
      .poll(values)
      .toEqual(['Icon Star', 'Logo+labels', 'Чат', 'Изображения', 'Орфография', 'Primary', 'Secondary', 'Card · одна']);
    // Подложка тёмная, как окно: светлой звезде и синим иконкам — она. Чёрному логотипу — светлая, и он широкий — по высоте.
    await expect(page.locator('.ds-comp-thumb img').first()).toBeVisible();
    await expect(page.locator('.ds-comp-thumb').first()).not.toHaveClass(/is-light/);
    await expect(page.locator('.ds-comp-thumb').nth(1)).toHaveClass(/is-light/);
    await expect(page.locator('.ds-comp-thumb').nth(1)).toHaveClass(/is-wide/);
    await expect(page.locator('.ds-comp-thumb').nth(2)).not.toHaveClass(/is-light/);
    if (process.env.PF_SHOT) await page.screenshot({ path: `${process.env.PF_SHOT}-groups.png` });

    // Свернуть группу — её строки прячутся, и это помнится.
    await heads.first().click();
    await expect(heads.first()).toHaveAttribute('aria-expanded', 'false');
    await expect(names).toHaveCount(5);

    // Поиск — по полному имени, плоским списком, свёрнутое не мешает.
    await page.getByRole('searchbox', { name: /Найти/ }).fill('орф');
    await expect.poll(values).toEqual(['Icon tool · Орфография']);
    await page.getByRole('searchbox', { name: /Найти/ }).fill('');
    await expect(names).toHaveCount(5);

    // Переименование в группе меняет короткое имя, префикс остаётся.
    const primary = page.getByRole('textbox', { name: 'Имя компонента Button/Primary' });
    await primary.fill('Main');
    await primary.press('Enter');
    await expect
      .poll(
        async () =>
          (JSON.parse(await onDisk(page, libFile)) as { children: { id: string; name: string }[] }).children.find((c) => c.id === 'btnp1')
            ?.name,
      )
      .toBe('Button/Main');

    // Сеткой: те же группы (свёрнутая — свёрнута), щелчок по плитке вставляет экземпляр; вид помнится.
    await page.getByRole('button', { name: 'Сеткой: Компоненты системы' }).click();
    await expect(page.locator('.ds-comp-tile')).toHaveCount(5);
    await heads.first().click();
    await expect(page.locator('.ds-comp-tile')).toHaveCount(8);
    await expect(page.locator('.ds-comp-tile-name')).toContainText(['Icon Star', 'Logo+labels', 'Чат']);
    if (process.env.PF_SHOT) await page.screenshot({ path: `${process.env.PF_SHOT}-grid.png` });
    await page.getByRole('button', { name: 'Вставить Icon Star' }).click();
    await expect.poll(async () => (await onDisk(page, file)).includes('"ds:star1"')).toBe(true);
    await panel(page, 'Слои');
    await panel(page, 'Система');
    await expect(page.locator('.ds-comp-tile')).toHaveCount(8);
    await page.getByRole('button', { name: 'Списком: Компоненты системы' }).click();
    await expect(page.locator('.ds-comp-tile')).toHaveCount(0);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});
test('дизайн: общая система — создать из токенов макета, правка и ⌘Z в её файле, подключить в другом макете', async () => {
  const box = makeSandbox();
  const dir = path.join(box.repo, 'design');
  fs.mkdirSync(dir);
  const one = path.join(dir, 'one.pen');
  const two = path.join(dir, 'two.pen');
  const libFile = path.join(dir, 'design-system.lib.pen');
  fs.writeFileSync(
    one,
    JSON.stringify({
      version: '2.25',
      variables: { brand: { type: 'color', value: '#8A74EE' } },
      children: [{ id: 'f1', type: 'frame', name: 'Первый', x: 0, y: 0, width: 300, height: 200, fill: '$brand' }],
    }),
  );
  fs.writeFileSync(
    two,
    JSON.stringify({
      version: '2.25',
      children: [{ id: 'f2', type: 'frame', name: 'Второй', x: 0, y: 0, width: 300, height: 200, fill: '#FFFFFF' }],
    }),
  );
  type Doc = { variables?: Record<string, { value: unknown }>; imports?: Record<string, string>; children: { fill?: unknown }[] };
  const read = async (f: string) => JSON.parse(await onDisk(page, f)) as Doc;
  const l = await launch(box);
  const { page } = l;
  const open = async (name: RegExp) => {
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page.getByRole('list', { name: 'Макеты в проекте' }).getByRole('button', { name }).click();
  };
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await open(/one\.pen/);
    await expect(page.getByLabel('Название сессии')).toHaveValue('one');

    // Общая система из токенов макета: файл рядом, макет ссылается на «$ds:…», своих токенов не осталось.
    await panel(page, 'Система');
    await page.getByRole('button', { name: 'Создать из токенов этого макета' }).click();
    await expect.poll(() => fs.existsSync(libFile)).toBe(true);
    await expect.poll(async () => (await read(one)).imports).toEqual({ ds: 'design-system.lib.pen' });
    expect((await read(libFile)).variables!.brand).toEqual({ type: 'color', value: '#8A74EE' });
    expect((await read(one)).children[0].fill).toBe('$ds:brand');
    expect((await read(one)).variables ?? {}).toEqual({});
    await expect(page.locator('.ds-lib-row')).toContainText('design-system.lib.pen');

    // Правка токена системы — в её файле; ⌘Z отменяет её там же.
    const colors = page.getByRole('list', { name: 'Цвета' });
    await colors.getByLabel('$brand', { exact: true }).fill('#112233');
    await colors.getByLabel('$brand', { exact: true }).press('Enter');
    await expect.poll(async () => (await read(libFile)).variables!.brand.value).toBe('#112233');
    await page.locator('.ds-group-head h4').first().click();
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(async () => (await read(libFile)).variables!.brand.value).toBe('#8A74EE');

    // Второй макет: система в папке есть — подключить; её токены — в выборе токена у свойства.
    await open(/two\.pen/);
    await expect(page.getByLabel('Название сессии')).toHaveValue('two');
    await panel(page, 'Система');
    await page.getByRole('button', { name: 'Подключить design-system.lib.pen' }).click();
    await expect.poll(async () => (await read(two)).imports).toEqual({ ds: 'design-system.lib.pen' });
    await panel(page, 'Слои');
    await page
      .locator('.design-frames')
      .getByRole('button', { name: /Второй/ })
      .click();
    const inspector = page.getByRole('complementary', { name: 'Свойства' });
    await inspector.getByRole('button', { name: 'Токен: fill' }).click();
    await page.getByRole('option', { name: /ds:brand/ }).click();
    await expect.poll(async () => (await read(two)).children[0].fill).toBe('$ds:brand');
    await expect(inspector.locator('.insp-token-chip')).toHaveText('ds:brand');

    // Агент видит общую систему в обзоре; токен «ds:…» он заводит в её файле, а не в макете.
    const input = composer(page);
    await input.fill('ДИЗАЙН_СИСТЕМА');
    await input.press('Enter');
    await expect
      .poll(async () => ((await read(libFile)).variables as Record<string, unknown>).accent, { timeout: 30_000 })
      .toEqual({
        type: 'color',
        value: '#FF8800',
      });
    expect((await read(two)).variables ?? {}).toEqual({});
    await panel(page, 'Чат');
    const answer = page.locator('.design-side-chat .chat-msg.is-assistant').last();
    await expect(answer).toContainText('Общая система «ds» — design-system.lib.pen');
    await expect(answer).toContainText('$ds:brand = #8A74EE');
    await expect(answer).toContainText('Готово, общая система design-system.lib.pen');

    // Третий макет — в другой папке, систему рядом не найти: «Подключить из файла…» берёт её откуда угодно.
    const three = path.join(box.repo, 'other', 'three.pen');
    fs.mkdirSync(path.dirname(three), { recursive: true });
    fs.writeFileSync(
      three,
      JSON.stringify({ version: '2.25', children: [{ id: 'f3', type: 'frame', name: 'Третий', x: 0, y: 0, width: 300, height: 200 }] }),
    );
    await l.app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog;
    }, libFile);
    await open(/three\.pen/);
    await expect(page.getByLabel('Название сессии')).toHaveValue('three');
    await panel(page, 'Система');
    await page.getByRole('button', { name: 'Подключить из файла…' }).click();
    await expect.poll(async () => (await read(three)).imports).toEqual({ ds: '../design/design-system.lib.pen' });
    const row = page.locator('.ds-lib-row');
    await expect(row).toContainText('Общая система: design-system.lib.pen');
    // Отключить — с вопросом; после — подключения нет, снова можно подключить.
    await row.getByRole('button', { name: 'Отключить' }).click();
    await row.getByRole('group', { name: 'Отключить общую систему' }).getByRole('button', { name: 'Отключить' }).click();
    await expect.poll(async () => (await read(three)).imports ?? null).toBeNull();
    await expect(page.getByRole('button', { name: 'Подключить из файла…' })).toBeVisible();
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('дизайн: проверка согласованности — привязать к токенам, почти совпавшие, значение в токен, свободный фрейм, агент', async () => {
  const box = makeSandbox();
  const file = path.join(box.repo, 'lint.pen');
  const pen = () => ({
    version: '2.25',
    variables: { brand: { type: 'color', value: '#8A74EE' }, 'space-m': { type: 'number', value: 16 } },
    children: [
      {
        id: 'page',
        type: 'frame',
        name: 'Страница',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        layout: 'vertical',
        gap: 16,
        fill: '#8A74EE',
        children: [
          { id: 'card', type: 'rectangle', name: 'Карточка', width: 100, height: 40, fill: '#8A75EE' },
          { id: 'tag', type: 'rectangle', name: 'Метка', width: 40, height: 20, fill: '#123456' },
          { id: 'tag2', type: 'rectangle', name: 'Метка 2', width: 40, height: 20, fill: '#123456' },
        ],
      },
      { id: 'cover', type: 'frame', name: 'Обложка', x: 500, y: 0, width: 200, height: 200, fill: '#8A74EE' },
    ],
  });
  fs.writeFileSync(file, JSON.stringify(pen()));
  type N = Record<string, unknown> & { children?: N[] };
  type Doc = { variables: Record<string, unknown>; children: N[] };
  const read = async () => JSON.parse(await onDisk(page, file)) as Doc;
  const node = async (id: string) => {
    const walk = (l: N[]): N | undefined => {
      for (const n of l) {
        if (n.id === id) return n;
        const r = n.children && walk(n.children);
        if (r) return r;
      }
    };
    return walk((await read()).children);
  };
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /lint\.pen/ })
      .click();
    await expect(page.getByLabel('Название сессии')).toHaveValue('lint');

    // Обложка — свободный фрейм: проверка его не трогает.
    await page
      .locator('.design-frames')
      .getByRole('button', { name: /Обложка/ })
      .click();
    await panel(page, 'Система');
    await page.getByRole('button', { name: 'Проверить согласованность' }).click();
    await page.getByLabel('Фрейм свободный — не проверять').click();
    await expect.poll(async () => (await node('cover'))?.metadata).toEqual({ type: 'purpleflow', lint: 'free' });

    // Совпавшие с токеном — привязать все: заливка и отступ страницы; обложка — нет.
    const check = page.getByRole('region', { name: 'Проверка' });
    await expect(check.getByRole('list', { name: 'Совпадают с токеном' })).toContainText('brand');
    await check.getByRole('button', { name: 'Привязать все' }).click();
    await expect.poll(async () => (await node('page'))?.fill).toBe('$brand');
    expect((await node('page'))?.gap).toBe('$space-m');
    expect((await node('cover'))?.fill).toBe('#8A74EE');

    // Почти совпавший цвет — к ближайшему токену.
    await check.getByRole('button', { name: 'Привязать к ближайшим' }).click();
    await expect.poll(async () => (await node('card'))?.fill).toBe('$brand');

    // Частое значение без токена — в новый токен, оба места привязаны.
    const raws = check.getByRole('list', { name: 'Без токена' });
    await expect(raws).toContainText('заливка · 2');
    await raws.getByRole('button', { name: 'В токен' }).click();
    await check.getByLabel('Имя нового токена').fill('accent');
    await check.getByLabel('Имя нового токена').press('Enter');
    await expect.poll(async () => (await node('tag'))?.fill).toBe('$accent');
    expect((await node('tag2'))?.fill).toBe('$accent');
    expect((await read()).variables.accent).toEqual({ type: 'color', value: '#123456' });
    await expect(check).toContainText('Всё по системе');

    // Агент: design_lint видит и привязывает сам.
    // Файл переписан снаружи — ждём, пока редактор его перечитает: проверка снова находит совпадения.
    fs.writeFileSync(file, JSON.stringify(pen()));
    await expect(check.getByRole('list', { name: 'Совпадают с токеном' })).toBeVisible({ timeout: 15_000 });
    const input = composer(page);
    await input.fill('ДИЗАЙН_ПРОВЕРКА');
    await input.press('Enter');
    await expect.poll(async () => (await node('page'))?.fill, { timeout: 30_000 }).toBe('$brand');
    expect((await node('card'))?.fill).toBe('$brand');
    await panel(page, 'Чат');
    await expect(page.locator('.design-side-chat .chat-msg.is-assistant').last()).toContainText('Привязано к токенам: 4 мест');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('дизайн: свойства — растянуть и по содержимому, выровнять в родителе, углы, обрезка, слои заливки, тени и размытие, экспорт 3×', async () => {
  const box = makeSandbox();
  const file = path.join(box.repo, 'props.pen');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: '2.25',
      children: [
        {
          id: 'col',
          type: 'frame',
          name: 'Колонка',
          x: 0,
          y: 0,
          width: 300,
          height: 400,
          layout: 'vertical',
          fill: '#FFFFFF',
          children: [{ id: 'bar', type: 'rectangle', name: 'Полоса', width: 100, height: 40, fill: '#8A74EE' }],
        },
        {
          id: 'free',
          type: 'frame',
          name: 'Свободный',
          x: 400,
          y: 0,
          width: 300,
          height: 200,
          layout: 'none',
          fill: '#EEEEEE',
          children: [{ id: 'dot', type: 'rectangle', name: 'Точка', x: 10, y: 10, width: 50, height: 50, fill: '#000000' }],
        },
      ],
    }),
  );
  type N = Record<string, unknown> & { children?: N[] };
  const node = async (id: string) => {
    const walk = (l: N[]): N | undefined => {
      for (const n of l) {
        if (n.id === id) return n;
        const r = n.children && walk(n.children);
        if (r) return r;
      }
    };
    return walk((JSON.parse(await onDisk(page, file)) as { children: N[] }).children);
  };
  const l = await launch(box);
  const { page } = l;
  const pick = async (frame: RegExp, child?: RegExp) => {
    await panel(page, 'Слои');
    await page.locator('.design-frames').getByRole('button', { name: frame }).first().click();
    if (child) await page.locator('.design-tree').getByRole('button', { name: child }).click();
  };
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /props\.pen/ })
      .click();
    await expect(page.getByLabel('Название сессии')).toHaveValue('props');
    const inspector = page.getByRole('complementary', { name: 'Свойства' });

    // Растянуть по ширине — в раскладке родителя; фрейм — по содержимому по высоте.
    await pick(/Колонка/, /Полоса/);
    await inspector.getByRole('radio', { name: 'Растянуть по ширине' }).click();
    await expect.poll(async () => (await node('bar'))?.width).toBe('fill_container');
    await pick(/Колонка/);
    await inspector.getByRole('radio', { name: 'Высота по содержимому' }).click();
    await expect.poll(async () => (await node('col'))?.height).toBe('fit_content');

    // Свободная раскладка: выровнять по правому краю и по низу родителя.
    await pick(/Свободный/, /Точка/);
    await inspector.getByRole('button', { name: 'По правому краю' }).click();
    await expect.poll(async () => (await node('dot'))?.x).toBe(250);
    await inspector.getByRole('button', { name: 'По низу' }).click();
    await expect.poll(async () => (await node('dot'))?.y).toBe(150);

    // Скругление по углам: четыре поля, правим один угол.
    await inspector.getByRole('button', { name: 'Скругление по углам' }).click();
    await expect.poll(async () => (await node('dot'))?.cornerRadius).toEqual([0, 0, 0, 0]);
    await inspector.getByLabel('Скругление: правый нижний').fill('12');
    await inspector.getByLabel('Скругление: правый нижний').press('Enter');
    await expect.poll(async () => (await node('dot'))?.cornerRadius).toEqual([0, 0, 12, 0]);

    // Слои заливки: второй поверх, его можно скрыть.
    await inspector.getByRole('button', { name: 'Ещё заливка' }).click();
    await page.getByRole('menuitem', { name: 'Цвет', exact: true }).click();
    await expect
      .poll(async () => (await node('dot'))?.fill)
      .toEqual([
        { type: 'color', color: '#000000' },
        { type: 'color', color: '#FFFFFF80' },
      ]);
    await inspector.getByRole('button', { name: 'Скрыть заливку 2' }).click();
    await expect.poll(async () => ((await node('dot'))?.fill as { enabled?: boolean }[] | undefined)?.[1]?.enabled).toBe(false);

    // Эффекты: тень и размытие фона.
    await inspector.getByRole('button', { name: 'Добавить эффект' }).click();
    await page.getByRole('menuitem', { name: 'Тень', exact: true }).click();
    await expect.poll(async () => ((await node('dot'))?.effect as { type?: string } | undefined)?.type).toBe('shadow');
    await inspector.getByRole('button', { name: 'Добавить эффект' }).click();
    await page.getByRole('menuitem', { name: 'Размытие фона' }).click();
    await expect
      .poll(async () => (((await node('dot'))?.effect ?? []) as { type: string }[]).map?.((e) => e.type))
      .toEqual(['shadow', 'background_blur']);
    await inspector.getByLabel('Размытие фона: радиус').fill('24');
    await inspector.getByLabel('Размытие фона: радиус').press('Enter');
    await expect.poll(async () => ((await node('dot'))?.effect as { radius?: number }[] | undefined)?.[1]?.radius).toBe(24);

    // Отразить и повернуть на 90° по часовой (в .pen поворот — против часовой).
    await inspector.getByRole('button', { name: 'Отразить по горизонтали' }).click();
    await expect.poll(async () => (await node('dot'))?.flipX).toBe(true);
    await inspector.getByRole('button', { name: 'Повернуть на 90° по часовой' }).click();
    await expect.poll(async () => (await node('dot'))?.rotation).toBe(270);

    // Внутренняя тень и слой градиента с углом.
    await inspector.getByRole('button', { name: 'Добавить эффект' }).click();
    await page.getByRole('menuitem', { name: 'Внутренняя тень' }).click();
    await expect
      .poll(async () => (((await node('dot'))?.effect ?? []) as { shadowType?: string }[]).map?.((e) => e.shadowType))
      .toEqual(['outer', undefined, 'inner']);
    await inspector.getByRole('button', { name: 'Ещё заливка' }).click();
    await page.getByRole('menuitem', { name: 'Линейный градиент' }).click();
    await expect.poll(async () => ((await node('dot'))?.fill as { type?: string }[] | undefined)?.[2]?.type).toBe('gradient');
    await inspector.getByRole('button', { name: 'Градиент: заливку 3' }).click();
    await inspector.getByLabel('Угол градиента: заливку 3').fill('90');
    await inspector.getByLabel('Угол градиента: заливку 3').press('Enter');
    await expect.poll(async () => ((await node('dot'))?.fill as { rotation?: number }[] | undefined)?.[2]?.rotation).toBe(90);

    // Обводка — слоями: добавить и ещё один.
    await inspector
      .getByRole('region', { name: 'Обводка' })
      .or(inspector.locator('.insp-section', { hasText: 'Обводка' }))
      .getByRole('button', { name: 'Добавить' })
      .first()
      .click();
    await expect.poll(async () => (await node('dot'))?.stroke).toBe('#000000');
    await inspector.getByRole('button', { name: 'Ещё обводка' }).click();
    await page.getByRole('menuitem', { name: 'Цвет', exact: true }).click();
    await expect.poll(async () => ((await node('dot'))?.stroke as unknown[] | undefined)?.length).toBe(2);

    // В раскладке: блок вне раскладки — своё место; поля фрейма — по сторонам.
    await pick(/Колонка/, /Полоса/);
    await inspector.getByLabel('Вне раскладки (своё место)').click();
    await expect.poll(async () => (await node('bar'))?.layoutPosition).toBe('absolute');
    expect(typeof (await node('bar'))?.x).toBe('number');
    await pick(/Колонка/);
    await inspector.getByRole('button', { name: 'Поля по сторонам' }).click();
    await expect.poll(async () => (await node('col'))?.padding).toEqual([0, 0, 0, 0]);
    await inspector.getByLabel('Поля слева').fill('24');
    await inspector.getByLabel('Поля слева').press('Enter');
    await expect.poll(async () => (await node('col'))?.padding).toEqual([0, 0, 0, 24]);

    // Обрезка содержимого — у фрейма.
    await pick(/Свободный/);
    await inspector.getByLabel('Обрезать содержимое по рамке').click();
    await expect.poll(async () => (await node('free'))?.clip).toBe(true);

    // Экспорт PNG в 3×: имя файла с масштабом.
    const out = path.join(box.root, 'free@3x.png');
    await l.app.evaluate(({ dialog }, f) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: f })) as typeof dialog.showSaveDialog;
    }, out);
    await inspector.getByRole('radio', { name: '3×' }).click();
    await inspector.getByRole('button', { name: 'Экспортировать' }).click();
    await expect.poll(() => (fs.existsSync(out) ? fs.statSync(out).size : 0)).toBeGreaterThan(100);
    expect(fs.readFileSync(out).subarray(1, 4).toString()).toBe('PNG');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('вёрстка по макету: в новом чате с проектом панель справа сразу — «Макет» заводит чат, макет проекта подключается', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'design'));
  fs.writeFileSync(path.join(box.repo, 'design', 'landing.pen'), JSON.stringify(PEN, null, 2));
  // Макет из другого места (не из проекта) — уже открывали в «Дизайне»: попадёт в «Недавние макеты».
  const far = path.join(path.dirname(box.repo), 'elsewhere', 'far.pen');
  fs.mkdirSync(path.dirname(far), { recursive: true });
  fs.writeFileSync(far, JSON.stringify(PEN, null, 2));
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await l.app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog;
    }, far);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page.getByRole('button', { name: 'Открыть файл…' }).click();
    await expect(page.locator('.design-file-chip')).toContainText('far.pen');
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    // Черновик: проект выбран — полоса инструментов уже справа.
    await page.getByRole('button', { name: 'Проект', exact: true }).click();
    await page.getByRole('option', { name: new RegExp(path.basename(box.repo)) }).click();
    const rail = page.getByRole('complementary', { name: 'Панель чата' });
    await expect(rail).toBeVisible();
    await rail.getByRole('button', { name: 'Макет' }).click();
    // Чат заведён и открыт на «Макете»: макеты проекта — на выбор.
    await expect(page.getByRole('list', { name: 'Макеты проекта' })).toBeVisible();
    // И недавние из других мест — тоже на выбор.
    await expect(page.getByRole('list', { name: 'Недавние макеты' })).toContainText('far.pen');
    await page
      .getByRole('list', { name: 'Макеты проекта' })
      .getByRole('button', { name: /landing\.pen/ })
      .click();
    await expect(page.locator('.chat-design canvas.design-canvas')).toBeVisible();
    await expect(page.locator('.chat-file.is-mockup')).toContainText('landing.pen');
    // Несколько блоков и здесь: рамкой по фону фрейма — оба, «В чат» — по чипу на каждый.
    const pane = page.locator('.chat-design');
    const canvas = pane.locator('canvas.design-canvas');
    await expect.poll(async () => (await canvas.getAttribute('data-cam')) ?? '').toContain('zoom');
    await page.waitForTimeout(300);
    const at = async (wx: number, wy: number) => {
      const cam = JSON.parse((await canvas.getAttribute('data-cam'))!) as { x: number; y: number; zoom: number };
      const b = (await canvas.boundingBox())!;
      return { x: b.x + (wx - cam.x) * cam.zoom, y: b.y + (wy - cam.y) * cam.zoom };
    };
    const from = await at(20, 20);
    const to = await at(400, 260);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    await expect(pane).toContainText('Выделено блоков: 2');
    await pane.getByRole('button', { name: 'В чат' }).click();
    await expect(page.locator('.chat-compose textarea')).toHaveValue(/^⌖Текст «Заголовок» ⌖Прямоугольник «Кнопка» $/);
    // Ctrl+C в русской раскладке (key — кириллица) — и в этой панели (#96).
    await l.app.evaluate(({ clipboard }) => clipboard.writeText('пусто'));
    await canvas.dispatchEvent('keydown', { key: 'с', code: 'KeyC', ctrlKey: true });
    await expect.poll(() => l.app.evaluate(({ clipboard }) => clipboard.readText())).toContain('purpleflowRefs');
    // Зум в углу холста: «+», ползунок и процент (клик — 100 %) двигают камеру и показывают масштаб.
    const zoom = pane.getByRole('group', { name: 'Масштаб' });
    const camZoom = async () => (JSON.parse((await canvas.getAttribute('data-cam'))!) as { zoom: number }).zoom;
    const before = await camZoom();
    await zoom.getByRole('button', { name: 'Увеличить' }).click();
    await expect.poll(camZoom).toBeCloseTo(before * 1.25, 3);
    await zoom.getByRole('button', { name: /%$/ }).click();
    await expect.poll(camZoom).toBeCloseTo(1, 3);
    await expect(zoom).toContainText('100%');
    await zoom.getByRole('slider', { name: 'Масштаб' }).fill('1');
    await expect.poll(camZoom).toBeCloseTo(2, 2);
    await expect(zoom).toContainText('200%');
    if (process.env.PURPLEFLOW_SHOTS) await pane.screenshot({ path: path.join(box.root, '..', 'pf-chat-design-zoom.png') });
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('вёрстка по макету: @макет в обычном чате — только чтение, каркас кода, токены и ассеты в проект, сверка', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'design'));
  const file = path.join(box.repo, 'design', 'landing.pen');
  fs.writeFileSync(file, JSON.stringify({ ...PEN, variables: { brand: { type: 'color', value: '#8A74EE' } } }, null, 2));
  const before = fs.readFileSync(file, 'utf8');
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    const input = page.locator('.chat-compose textarea');
    await input.fill(`ВЕРСТКА по макету @${file}`);
    await input.press('Enter');

    // Макет — у чата: чип над полем ввода, агент получил MCP дизайна только на чтение.
    await expect(page.locator('.chat-file.is-mockup')).toContainText('landing.pen');
    const answer = page.locator('.chat-msg.is-assistant').last();
    await expect(answer).toContainText('Сверка:', { timeout: 30_000 });
    await expect(answer).toContainText('Инструменты: только чтение, code=true exec=true tree=false compare=false всего=6');
    await expect(answer).toContainText('Код: каркас есть');
    await expect(answer).toContainText('Правка: Макет здесь только для чтения');
    await expect(answer).toContainText('Сверка: Отличается 0% пикселей');
    await expect(answer).toContainText('Элементы: По элементам: сопоставлено 0');
    // design_check: страницу по адресу открыл, снял и сверил сам; страница — каркас этого же фрейма. Шрифт на ней
    // системный, а в макете свой — ширина заголовка честно расходится, остальное совпадает.
    await expect(answer).toContainText('Проверка: ## home1 · 800px — URL | По элементам: сопоставлено 3');
    await expect(answer).toContainText('нет на странице 0');
    await expect(answer).toContainText(/пиксели [0-1]\.\d \| картинка=true/);
    await expect(answer).toContainText('картинка=true');
    await expect(answer).toContainText('снимок=true');
    // Снимок сверки «макет | страница | отличия» — прямо в ответе, из файла; увеличивается по клику.
    const shot = answer.locator('.chat-gen-card.is-check');
    await expect(shot).toHaveCount(1);
    await expect(shot.locator('img')).toBeVisible();
    await expect(shot.locator('figcaption')).toContainText(/Сверка с макетом: home1 · 800px · отличия [\d.]+%/);
    const png = await shot.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth);
    expect(png).toBeGreaterThan(800);
    await shot.locator('.chat-gen-img').click();
    await expect(page.locator('.lightbox img')).toBeVisible();
    await page.keyboard.press('Escape');
    // Чужой файл по пути окно не прочитает — только снимки из папки сверок.
    expect(
      await page.evaluate(() =>
        (window as unknown as { purpleflow: { mediaFetch: (u: string) => Promise<unknown> } }).purpleflow.mediaFetch('/etc/hosts'),
      ),
    ).toBeNull();
    // Токены и ассеты — в проекте; макет не тронут.
    expect(fs.readFileSync(path.join(box.repo, 'src', 'tokens.css'), 'utf8')).toContain('--brand: #8A74EE;');
    expect(fs.readdirSync(path.join(box.repo, 'assets'))).toEqual(['кнопка.png']);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    // Агенту .pen не надо «открыть и прочитать»: в промпте — блок «Макет», а не список упомянутых файлов.
    const call = box.calls().find((c) => c.prompt.includes('ВЕРСТКА'))!;
    expect(call.prompt).toContain('## Макет');
    expect(call.prompt).not.toContain('Файлы, которые упомянул человек');

    // Вкладка «Макет»: холст макета; фрейм — «В чат» кладёт указатель на него в поле ввода.
    await page.getByRole('button', { name: 'Макет: 1' }).click();
    await expect(page.locator('.chat-design canvas.design-canvas')).toBeVisible();
    await page.getByRole('button', { name: 'Фрейм' }).click();
    await page.getByRole('option', { name: 'Главная' }).click();
    await expect(page.locator('.chat-design-sel')).toContainText('«Главная»');
    await page.getByRole('button', { name: 'В чат' }).click();
    await expect(input).toHaveValue(/⌖Фрейм «Главная» $/);
    await input.fill('');

    // Отключить макет — чип пропадает.
    await page.getByRole('button', { name: 'Отключить макет landing.pen' }).click();
    await expect(page.locator('.chat-file.is-mockup')).toHaveCount(0);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('дизайн: правка мышью — перетаскивание, размер, текст, инспектор, клавиши, отмена и повтор', async () => {
  const box = makeSandbox();
  const file = path.join(box.repo, 'm.pen');
  fs.writeFileSync(file, JSON.stringify(PEN, null, 2));
  const l = await launch(box);
  const { page } = l;
  const disk = async () => JSON.parse(await onDisk(page, file)) as typeof PEN;
  const btn = async () =>
    (await disk()).children[0].children.find((c) => c.id === 'btn01') as
      { x: number; y: number; width: number; height: number; fill: string } | undefined;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /m\.pen/ })
      .click();
    await page
      .locator('.design-frames')
      .getByRole('button', { name: /Главная/ })
      .click();
    const canvas = page.locator('canvas.design-canvas');
    // Экранная точка мировой координаты — по камере холста.
    const at = async (wx: number, wy: number) => {
      const cam = JSON.parse((await canvas.getAttribute('data-cam'))!) as { x: number; y: number; zoom: number };
      const b = (await canvas.boundingBox())!;
      return { x: b.x + (wx - cam.x) * cam.zoom, y: b.y + (wy - cam.y) * cam.zoom, zoom: cam.zoom };
    };

    // Название фрейма над ним: клик — выделить фрейм, двойной клик — переименовать прямо там.
    await page.locator('aside.design-layers').click({ position: { x: 60, y: 5 } });
    await page.keyboard.press('Escape');
    const frameRow = page.locator('.design-tree .design-layer-row[data-path="home1"]');
    await expect(frameRow).not.toHaveClass(/is-on/);
    const lbl = await at(0, 0);
    await page.mouse.click(lbl.x + 12, lbl.y - 9);
    await expect(frameRow).toHaveClass(/is-on/);
    await page.mouse.dblclick(lbl.x + 12, lbl.y - 9);
    const rename = page.getByRole('textbox', { name: 'Название фрейма' });
    await expect(rename).toHaveValue('Главная');
    await rename.fill('Главная страница');
    await rename.press('Enter');
    await expect(rename).toBeHidden();
    await expect.poll(async () => (await disk()).children[0].name).toBe('Главная страница');

    // Перетащить кнопку (свободная раскладка) на +100 по X.
    const p = await at(40 + 100, 120 + 24);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x + 50 * p.zoom, p.y, { steps: 4 });
    await page.mouse.move(p.x + 100 * p.zoom, p.y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await btn())?.x).toBe(140);
    const inspector = page.getByRole('complementary', { name: 'Свойства' });
    await expect(inspector.getByLabel('Имя')).toHaveValue('Кнопка');

    // Потянуть за правый нижний угол — размер.
    const se = await at(140 + 200, 120 + 48);
    await page.mouse.move(se.x, se.y);
    await page.mouse.down();
    await page.mouse.move(se.x + 40 * se.zoom, se.y + 12 * se.zoom, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => [(await btn())?.width, (await btn())?.height]).toEqual([240, 60]);

    // Стрелки: Shift — по 10.
    await page
      .locator('.design-tree')
      .getByRole('button', { name: /Кнопка/ })
      .click();
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(async () => (await btn())?.y).toBe(130);

    // Инспектор: заливка и ширина — по Enter.
    await inspector.getByLabel('Цвет заливки', { exact: true }).fill('#FF0000');
    await inspector.getByLabel('Цвет заливки', { exact: true }).press('Enter');
    await expect.poll(async () => (await btn())?.fill).toBe('#FF0000');
    await inspector.getByLabel('Ширина', { exact: true }).fill('300');
    await inspector.getByLabel('Ширина', { exact: true }).press('Enter');
    await expect.poll(async () => (await btn())?.width).toBe(300);

    // ⌘Z — назад ширину, ⇧⌘Z — снова.
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.locator('aside.design-layers').click({ position: { x: 60, y: 5 } });
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(async () => (await btn())?.width).toBe(240);
    await page.keyboard.press(`${mod}+Shift+z`);
    await expect.poll(async () => (await btn())?.width).toBe(300);

    // Текст — двойным кликом по нему на холсте.
    const t = await at(40 + 20, 40 + 16);
    await page.mouse.dblclick(t.x, t.y);
    const edit = page.getByRole('textbox', { name: 'Текст блока' });
    await edit.fill('Здравствуйте');
    await edit.press(`${mod}+Enter`);
    await expect.poll(async () => (await disk()).children[0].children.find((c) => c.id === 'ttl01')?.content).toBe('Здравствуйте');

    // ⌘D — копия кнопки со сдвигом; Delete — удалить копию; скрыть — в инспекторе.
    await page
      .locator('.design-tree')
      .getByRole('button', { name: /Кнопка/ })
      .first()
      .click();
    await page.locator('aside.design-layers').click({ position: { x: 60, y: 5 } });
    await page.keyboard.press(`${mod}+d`);
    await expect.poll(async () => (await disk()).children[0].children.length).toBe(3);
    const copy = (await disk()).children[0].children[2] as { id: string; x: number; name: string };
    expect(copy.name).toBe('Кнопка');
    expect(copy.x).toBe(160);
    // Выделить именно копию (по её id) и дождаться выделения — потом Delete.
    const copyRow = page.locator(`.design-tree .design-layer-row[data-path$="${copy.id}"]`);
    await copyRow.getByRole('button', { name: /Кнопка/ }).click();
    await expect(copyRow).toHaveClass(/is-on/);
    await page.locator('aside.design-layers').click({ position: { x: 60, y: 5 } });
    await page.keyboard.press('Delete');
    await expect.poll(async () => (await disk()).children[0].children.length).toBe(2);
    // Удалили — выделение снято: снова фрейм, потом кнопка в слоях.
    await page
      .locator('.design-frames')
      .getByRole('button', { name: /Главная/ })
      .click();
    await page
      .locator('.design-tree')
      .getByRole('button', { name: /Кнопка/ })
      .click();
    await inspector.getByRole('button', { name: 'Скрыть' }).click();
    await expect.poll(async () => ((await btn()) as unknown as { enabled?: boolean })?.enabled).toBe(false);

    // Блок, скопированный в Pen (HTML с узлами .pen и переменными), — ⌘V на холст, вместе с переменной.
    const penClip = {
      source: 'other',
      remoteData: {
        nodes: [{ id: 'p1', type: 'rectangle', name: 'Из Pen', x: 900, y: 900, width: 64, height: 32, fill: '$penBrand' }],
        variables: { penBrand: { type: 'color', value: '#22AA66' } },
      },
    };
    const penHtml = `<span data-pen-node-clipboard="${Buffer.from(JSON.stringify(penClip)).toString('base64')}">Node ID: p1</span>`;
    await l.app.evaluate(
      ({ clipboard, ClipboardItem }, html) => clipboard.write([new ClipboardItem({ 'text/html': html, 'text/plain': 'Node ID: p1' })]),
      penHtml,
    );
    await page.keyboard.press('Escape');
    await page.keyboard.press(`${mod}+v`);
    await expect(page.getByRole('status').filter({ hasText: 'Вставлено из Pen' })).toBeVisible();
    await expect.poll(async () => (await disk()).children.some((n) => n.name === 'Из Pen')).toBe(true);
    expect(((await disk()) as unknown as { variables: Record<string, unknown> }).variables.penBrand).toEqual({
      type: 'color',
      value: '#22AA66',
    });
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('дизайн: картинки — «Выбрать…» в инспекторе и design_image у агента кладут файл в <макет>.assets', async () => {
  const box = makeSandbox();
  const file = path.join(box.repo, 'm.pen');
  fs.writeFileSync(file, JSON.stringify(PEN, null, 2));
  const png = path.join(box.root, 'photo.png');
  fs.writeFileSync(
    png,
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
  );
  const l = await launch(box);
  const { page } = l;
  const fillOf = async (id: string) =>
    (JSON.parse(await onDisk(page, file)) as typeof PEN).children[0].children.find((c) => c.id === id)?.fill as unknown;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /m\.pen/ })
      .click();
    await page
      .locator('.design-frames')
      .getByRole('button', { name: /Главная/ })
      .click();
    await page
      .locator('.design-tree')
      .getByRole('button', { name: /Кнопка/ })
      .click();
    // «Выбрать…»: файл вне папки макета — копия в m.assets/, в заливке — относительный путь.
    await l.app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog;
    }, png);
    const inspector = page.getByRole('complementary', { name: 'Свойства' });
    await inspector.getByRole('button', { name: /Картинка вместо цвета/ }).click();
    await expect.poll(async () => await fillOf('btn01')).toEqual({ type: 'image', url: 'm.assets/photo.png', mode: 'fill' });
    expect(fs.existsSync(path.join(box.repo, 'm.assets', 'photo.png'))).toBe(true);
    await expect(inspector).toContainText('photo.png');

    // Агент: design_image той же картинкой — вторая копия с новым именем, без затирания первой.
    await panel(page, 'Чат');
    const input = composer(page);
    await input.fill(`Поставь фото ДИЗАЙН_КАРТИНКА ${png}`);
    await input.press('Enter');
    await expect(page.locator('.design-side-chat .chat-msg.is-assistant').last()).toContainText('Картинка: m.assets/photo-2.png', {
      timeout: 30_000,
    });
    await expect.poll(async () => ((await fillOf('btn01')) as { url: string }).url).toBe('m.assets/photo-2.png');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('дизайн: сохранение только явно — «Не сохранено», черновик переживает перезапуск, ⌘S, выбросить, конфликт с файлом', async () => {
  const box = makeSandbox();
  const file = path.join(box.repo, 's.pen');
  const original = JSON.stringify(PEN, null, 2);
  fs.writeFileSync(file, original);
  type Api = {
    purpleflow: {
      design: {
        apply(f: string, s: string, ops: unknown[]): Promise<unknown>;
        open(f: string): Promise<{ raw: { children: { children: { content?: string }[] }[] } }>;
        close(f: string): Promise<void>;
      };
    };
  };
  const edit = (page: Page, content: string) =>
    page.evaluate(
      ([f, c]) => (window as unknown as Api).purpleflow.design.apply(f, 'e2e', [{ op: 'set', path: 'ttl01', props: { content: c } }]),
      [file, content],
    );
  const live = (page: Page) =>
    page.evaluate(async (f) => {
      const api = (window as unknown as Api).purpleflow.design;
      const r = await api.open(f);
      await api.close(f);
      return r.raw.children[0].children[0].content;
    }, file);
  const openSession = async (page: Page) => {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /s\.pen/ })
      .click();
    await expect(page.locator('canvas.design-canvas')).toBeVisible();
  };
  let l = await launch(box);
  try {
    await openSession(l.page);
    await expect(l.page.getByRole('status', { name: 'Сохранено' })).toBeVisible();
    // Правка — только в сессии: файл не тронут, в шапке «Не сохранено».
    await edit(l.page, 'Черновик');
    await expect(l.page.getByRole('status', { name: 'Не сохранено' })).toBeVisible();
    await l.page.waitForTimeout(2000);
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
  } finally {
    await quit(l);
  }
  // Перезапуск: несохранённое на месте (черновик), файл всё ещё прежний.
  expect(fs.readFileSync(file, 'utf8')).toBe(original);
  l = await launch(box);
  const { page } = l;
  try {
    await openSession(page);
    await expect(page.getByRole('status', { name: 'Не сохранено' })).toBeVisible();
    expect(await live(page)).toBe('Черновик');
    // «Сохранить» — в файл.
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(page.getByRole('status', { name: 'Сохранено' })).toBeVisible();
    expect(fs.readFileSync(file, 'utf8')).toContain('"content": "Черновик"');
    // ⌘S — то же.
    await edit(page, 'Через клавиши');
    await expect(page.getByRole('status', { name: 'Не сохранено' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+s');
    await expect(page.getByRole('status', { name: 'Сохранено' })).toBeVisible();
    expect(fs.readFileSync(file, 'utf8')).toContain('"content": "Через клавиши"');
    const saved = fs.readFileSync(file, 'utf8');
    // Выбросить несохранённое — как на диске.
    await edit(page, 'Лишнее');
    await page.getByRole('button', { name: 'Не сохранять' }).click();
    await page.getByRole('button', { name: 'Да, выбросить' }).click();
    await expect(page.getByRole('status', { name: 'Сохранено' })).toBeVisible();
    expect(await live(page)).toBe('Через клавиши');
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);
    // Файл изменили снаружи поверх несохранённого — не затираем, а спрашиваем.
    await edit(page, 'Моё');
    await expect(page.getByRole('status', { name: 'Не сохранено' })).toBeVisible();
    fs.writeFileSync(file, saved.replace('Через клавиши', 'Снаружи'));
    await expect(page.getByRole('status', { name: 'Файл изменён снаружи' })).toBeVisible();
    expect(await live(page)).toBe('Моё');
    await page.getByRole('button', { name: 'Взять с диска' }).click();
    await expect(page.getByRole('status', { name: 'Сохранено' })).toBeVisible();
    expect(await live(page)).toBe('Снаружи');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('дизайн: очередь сообщений — над полем ввода и в панели «Чат», и на холсте, «Изменить» возвращает текст в поле', async () => {
  const box = makeSandbox();
  const file = path.join(box.repo, 'q.pen');
  fs.writeFileSync(file, JSON.stringify(PEN, null, 2));
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /q\.pen/ })
      .click();
    const input = composer(page);
    // Длинный текст — таблетка на холсте в два этажа: текст на всю ширину, кнопки ниже; короткий — снова в строку.
    const form = page.locator('.design-compose .chat-compose');
    await input.fill(
      'Сделай, пожалуйста, кнопку крупнее и добавь под ней подпись мелким шрифтом, чтобы было понятно, что произойдёт после нажатия, и поправь отступы',
    );
    await expect(form).toHaveClass(/is-tall/);
    await input.fill('Коротко');
    await expect(form).not.toHaveClass(/is-tall/);
    // Открыли чат — поле переехало в панель вместе с черновиком.
    await panel(page, 'Чат');
    await expect(page.locator('.design-compose')).toHaveCount(0);
    await expect(input).toHaveValue('Коротко');
    // В узкой панели — то же меню «+», что у поля на холсте: файлы, папка и картинка на месте.
    await composeBox(page).getByRole('button', { name: 'Вложения и настройки' }).click();
    const plus = page.getByRole('menu', { name: 'Вложения и настройки' });
    for (const name of [/Прикрепить файлы/, /Добавить папку/, /Картинка/])
      await expect(plus.getByRole('menuitem', { name })).toBeInViewport({ ratio: 1 });
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(process.env.PURPLEFLOW_SHOTS, 'pf-compose-plus.png') });
    await composeBox(page).getByRole('button', { name: 'Вложения и настройки' }).click();
    await expect(plus).toHaveCount(0);
    await input.fill('Подумай ДОЛГИЙ_ОТВЕТ');
    await input.press('Enter');
    await expect(composeBox(page).getByRole('button', { name: 'Остановить ответ' })).toBeVisible();
    // Агент ещё ни за что не взялся, а курсор уже на холсте — видно, что работа пошла.
    await expect(page.locator('canvas.design-agent-layer[data-agent="Claude"][data-agent-waiting]')).toBeAttached();
    await input.fill('Поправь кнопку');
    await input.press('ControlOrMeta+Enter');
    // Очередь — над полем ввода, где бы оно ни стояло: та же полоска, что в обычном чате.
    const queue = composeBox(page).getByRole('group', { name: 'Очередь сообщений' });
    await expect(queue).toContainText('1 сообщение в очереди');
    // Сообщение встало в очередь — агент по-прежнему работает.
    await expect(composeBox(page).getByRole('button', { name: 'Остановить ответ' })).toBeVisible();
    await expect(queue).toContainText('Поправь кнопку');
    // Второе — полоска «2 сообщения в очереди», по нажатию — список, у каждого свои действия.
    await input.fill('И подпись');
    await input.press('ControlOrMeta+Enter');
    const head = queue.getByRole('button', { name: /2 сообщения в очереди/ });
    await expect(head).toContainText('Поправь кнопку');
    await head.click();
    await expect(queue.getByRole('listitem')).toHaveCount(2);
    await queue.getByRole('listitem').nth(1).getByRole('button', { name: 'Убрать из очереди' }).click();
    await expect(queue).toContainText('1 сообщение в очереди');
    // Закрыли панель — поле на холсте, очередь над ним.
    await page.getByRole('tablist', { name: 'Панели макета' }).getByRole('tab', { name: 'Чат', exact: true }).click();
    const onCanvas = page.locator('.design-compose').getByRole('group', { name: 'Очередь сообщений' });
    await expect(onCanvas).toContainText('Поправь кнопку');
    await page.waitForTimeout(500);
    const bar = (await onCanvas.boundingBox())!;
    const pill = (await form.boundingBox())!;
    expect(bar.y).toBeLessThan(pill.y);
    expect(bar.x).toBeGreaterThanOrEqual(pill.x);
    if (process.env.PURPLEFLOW_SHOTS) await page.screenshot({ path: path.join(process.env.PURPLEFLOW_SHOTS, 'pf-compose-queue.png') });
    // «Изменить» — текст в поле на холсте, очередь пуста.
    await queue.getByRole('button', { name: 'Изменить' }).click();
    await expect(input).toHaveValue('Поправь кнопку');
    await expect(queue).toBeHidden();
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('дизайн: несколько блоков — рамкой и Shift+кликом, тянуть все разом, Delete, пробел — рука', async () => {
  const box = makeSandbox();
  const file = path.join(box.repo, 'multi.pen');
  fs.writeFileSync(file, JSON.stringify(PEN, null, 2));
  const l = await launch(box);
  const { page } = l;
  const disk = async () => JSON.parse(await onDisk(page, file)) as typeof PEN;
  const kid = async (id: string) => (await disk()).children[0].children.find((c) => c.id === id) as { x: number; y: number } | undefined;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /multi\.pen/ })
      .click();
    await page
      .locator('.design-frames')
      .getByRole('button', { name: /Главная/ })
      .click();
    const canvas = page.locator('canvas.design-canvas');
    const at = async (wx: number, wy: number) => {
      const cam = JSON.parse((await canvas.getAttribute('data-cam'))!) as { x: number; y: number; zoom: number };
      const b = (await canvas.boundingBox())!;
      return { x: b.x + (wx - cam.x) * cam.zoom, y: b.y + (wy - cam.y) * cam.zoom };
    };
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 6 });
      await page.mouse.up();
    };
    const row = (p: string) => page.locator(`.design-tree .design-layer-row[data-path="${p}"]`);
    const props = page.getByRole('complementary', { name: 'Свойства' });

    // Фрейм выделен — его фон тянет сам фрейм; снимаем выделение (Esc), и протяжка по фону — уже рамка.
    await page.locator('aside.design-layers').click({ position: { x: 60, y: 5 } });
    await page.keyboard.press('Escape');
    // Рамка по фону фрейма — его блоки (заголовок и кнопка), а не сам фрейм.
    await drag(await at(20, 20), await at(400, 260));
    await expect(props).toContainText('Выделено блоков: 2');
    await expect(row('ttl01')).toHaveClass(/is-on/);
    await expect(row('btn01')).toHaveClass(/is-on/);
    // Тянем кнопку — сдвигаются оба.
    await drag(await at(100, 140), await at(150, 170));
    await expect.poll(async () => (await kid('btn01'))?.x).toBe(90);
    expect(await kid('btn01')).toMatchObject({ x: 90, y: 150 });
    expect(await kid('ttl01')).toMatchObject({ x: 90, y: 70 });
    await expect(props).toContainText('Выделено блоков: 2');

    // Shift+клик по заголовку — убрать из выделения, ещё раз — вернуть.
    // Холст пересобирается после правки — даём ему кадр, чтобы клик пришёлся по новому месту заголовка.
    await page.waitForTimeout(300);
    const t = await at(100, 85);
    await page.keyboard.down('Shift');
    await page.mouse.click(t.x, t.y);
    await page.keyboard.up('Shift');
    await expect(props).not.toContainText('Выделено блоков');
    await expect(row('ttl01')).not.toHaveClass(/is-on/);
    await page.keyboard.down('Shift');
    await page.mouse.click(t.x, t.y);
    await page.keyboard.up('Shift');
    await expect(props).toContainText('Выделено блоков: 2');

    // ⌘C — оба: в поле чата ⌘V вставляет по чипу на блок.
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.locator('aside.design-layers').click({ position: { x: 60, y: 5 } });
    await page.keyboard.press(`${mod}+c`);
    const input = composer(page);
    await input.click();
    await page.keyboard.press(`${mod}+v`);
    await expect(input).toHaveValue(/^⌖Текст «Заголовок» ⌖Прямоугольник «Кнопка» $/);
    await expect(composeBox(page).locator('.compose-chip.is-pick')).toHaveCount(2);
    await input.fill('');
    // ⌘D — копия каждого.
    await page.locator('aside.design-layers').click({ position: { x: 60, y: 5 } });
    await page.keyboard.press(`${mod}+d`);
    await expect.poll(async () => (await disk()).children[0].children.length).toBe(4);
    await expect(props).toContainText('Выделено блоков: 2');

    // Пробел — рука: тянет холст, блоки не двигаются.
    const cam0 = await canvas.getAttribute('data-cam');
    await page.locator('aside.design-layers').click({ position: { x: 60, y: 5 } });
    await page.keyboard.down('Space');
    await drag(await at(150, 170), await at(250, 220));
    await page.keyboard.up('Space');
    await expect.poll(() => canvas.getAttribute('data-cam')).not.toBe(cam0);
    expect(await kid('btn01')).toMatchObject({ x: 90, y: 150 });

    // Delete — удалить оба.
    await page.keyboard.press('Delete');
    // Удалились выделенные — копии остались.
    await expect.poll(async () => (await disk()).children[0].children.length).toBe(2);

    // Рамка по пустому холсту — фреймы верхнего уровня.
    await drag(await at(-60, -60), await at(100, 100));
    await expect(row('home1')).toHaveClass(/is-on/);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('дизайн: ушли в чат и вернулись — холст на том же месте и в том же масштабе', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'design'));
  fs.writeFileSync(path.join(box.repo, 'design', 'landing.pen'), JSON.stringify(PEN, null, 2));
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /landing\.pen/ })
      .click();
    const canvas = page.locator('canvas.design-canvas');
    await expect.poll(async () => (await canvas.getAttribute('data-cam')) ?? '').toContain('zoom');
    await page.waitForTimeout(300);
    const fit = JSON.parse((await canvas.getAttribute('data-cam'))!) as { x: number; y: number; zoom: number };

    // Приблизили и сдвинули — вид уже не «показать всё».
    await page.getByRole('button', { name: 'Увеличить' }).click();
    await page.getByRole('button', { name: 'Увеличить' }).click();
    const b = (await canvas.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.wheel(120, 80);
    await page.waitForTimeout(300);
    const cam = (await canvas.getAttribute('data-cam'))!;
    expect(JSON.parse(cam).zoom).toBeGreaterThan(fit.zoom * 1.5);

    // В чат и обратно по строке в истории.
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await expect(page.locator('.chat-compose textarea')).toBeVisible();
    await expect(canvas).toHaveCount(0);
    await page.getByRole('navigation', { name: 'История' }).getByText('landing').first().click();
    await expect.poll(async () => (await canvas.getAttribute('data-cam')) ?? '').toContain('zoom');
    await page.waitForTimeout(300);
    expect(await canvas.getAttribute('data-cam')).toBe(cam);
  } finally {
    await quit(l);
  }
});

test('дизайн: вкладка «Браузер» в панели макета — как на доске: страница, «Указать элемент» указателем в поле ввода', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'design'));
  fs.writeFileSync(path.join(box.repo, 'design', 'landing.pen'), JSON.stringify(PEN, null, 2));
  const server = http.createServer((_q, r) =>
    r
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end('<body style="margin:0"><a href="/x" style="display:inline-block;margin:20px;padding:160px;background:#fcc">Создать</a></body>'),
  );
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const l = await launch(box, { PURPLEFLOW_CHAT_BROWSER: 'on' });
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /landing\.pen/ })
      .click();
    await expect(page.locator('canvas.design-canvas')).toBeVisible();

    // «Браузер» — четвёртая вкладка панели (значком); панель для страницы — не уже 520.
    const tab = page.getByRole('tablist', { name: 'Панели макета' }).getByRole('tab', { name: 'Браузер', exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    const web = page.locator('.design-side-browser');
    await expect(web).toBeVisible();
    await expect.poll(async () => (await page.locator('.design-layers').boundingBox())!.width).toBeGreaterThanOrEqual(520);
    await web.getByLabel('Адрес').fill(`127.0.0.1:${port}`);
    await web.getByLabel('Адрес').press('Enter');
    const view = page.locator('webview');
    await expect
      .poll(() => view.evaluate((w: Electron.WebviewTag) => !w.isLoading() && w.getURL()).catch(() => ''), { timeout: 15_000 })
      .toContain(String(port));
    // Страница — над панелью: слой окна совпадает с местом браузера.
    const slot = (await web.locator('.chatweb-slot').boundingBox())!;
    await expect.poll(async () => Math.abs((await view.boundingBox())!.x - slot.x)).toBeLessThan(4);
    // Поле ввода внизу холста не заходит под панель со страницей.
    await expect
      .poll(async () => (await page.locator('.design-compose .chat-compose').boundingBox())!.x)
      .toBeGreaterThanOrEqual(slot.x + slot.width);
    if (process.env.PURPLEFLOW_SHOTS) {
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(process.env.PURPLEFLOW_SHOTS, 'pf-design-browser.png') });
    }

    // «Указать элемент» — указателем в поле ввода внизу холста.
    await web.getByRole('button', { name: 'Указать элемент' }).click();
    await expect(web.getByText(/Наведите на элемент/)).toBeVisible();
    await pickInPage(view, 160, 145);
    await expect(page.locator('.design-compose textarea')).toHaveValue('⌖Ссылка «Создать» ');

    // Другая вкладка — страница уходит из окна вместе с панелью браузера.
    await panel(page, 'Слои');
    await expect(page.locator('.chatweb-layer.is-shown')).toHaveCount(0);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    server.close();
  }
});

test('дизайн: агент — сводка стиля экрана, узлы пачкой, копия экрана по образцу с новым текстом', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'design'));
  const file = path.join(box.repo, 'design', 'tools.pen');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: '2.25',
      variables: { ink: { type: 'color', value: '#111111' } },
      children: [
        {
          type: 'frame',
          id: 'screen',
          name: 'Экран',
          x: 0,
          y: 0,
          width: 375,
          height: 300,
          fill: '#FFFFFF',
          layout: 'vertical',
          padding: 16,
          gap: 12,
          children: [
            {
              type: 'text',
              id: 'ttl',
              name: 'Заголовок',
              content: 'Изображения',
              fontFamily: 'Inter',
              fontSize: 22,
              fontWeight: '600',
              fill: '$ink',
            },
            { type: 'frame', id: 'card', width: 'fill_container', height: 80, fill: '#F4F4F5', cornerRadius: 16 },
          ],
        },
      ],
    }),
  );
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /tools\.pen/ })
      .click();
    await expect(page.locator('.design-tree .design-layer-row[data-path="screen"]')).toBeVisible({ timeout: 30_000 });
    await panel(page, 'Чат');
    await composer(page).fill('Сделай новый экран ДИЗАЙН_ОБРАЗЕЦ');
    await composer(page).press('Enter');
    const answer = page.locator('.design-side-chat .chat-msg.is-assistant').last();
    await expect(answer).toContainText('Копия screen', { timeout: 30_000 });
    const said = await answer.innerText();
    expect(said).toContain('frame screen «Экран» 375×300, vertical, отступы 16, шаг 12, фон #FFFFFF');
    expect(said).toContain('Inter 22 600 ×1 — «Изображения»');
    expect(said).toContain('Скругления: 16');
    expect(said).toContain('Узлы: 3 — nope: Нет узла nope');
    type N = { id: string; name?: string; x?: number; content?: string; children?: N[] };
    const copy = async () => (JSON.parse(await onDisk(page, file)) as { children: N[] }).children.find((c) => c.name === 'Экран 3D');
    await expect.poll(async () => (await copy())?.x).toBe(475);
    const c = (await copy())!;
    expect(c.children?.[0].content).toBe('3D');
    expect(c.children?.[0].id).not.toBe('ttl');
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('дизайн: design_execute — копия, проверка раскладки и скриншот одним вызовом, поузловые инструменты скрыты; упавший скрипт откатан и починен по editId; одна отмена', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'design'));
  const file = path.join(box.repo, 'design', 'exec.pen');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: '2.25',
      children: [
        {
          type: 'frame',
          id: 'screen',
          name: 'Экран',
          x: 0,
          y: 0,
          width: 375,
          height: 300,
          clip: true,
          layout: 'vertical',
          children: [{ type: 'text', id: 'ttl', name: 'Заголовок', content: 'Изображения', fontSize: 22, fill: '#111111' }],
        },
      ],
    }),
  );
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /exec\.pen/ })
      .click();
    await expect(page.locator('.design-tree .design-layer-row[data-path="screen"]')).toBeVisible({ timeout: 30_000 });
    await panel(page, 'Чат');
    await composer(page).fill('Сделай экран ДИЗАЙН_СКРИПТ');
    await composer(page).press('Enter');
    const answer = page.locator('.design-side-chat .chat-msg.is-assistant').last();
    await expect(answer).toContainText('картинок', { timeout: 30_000 });
    const said = await answer.innerText();
    expect(said).toMatch(/Готово: правок 2\. \| Созданы: Экран 3D → \w+, Широкий → \w+ \| 3D/);
    // Проверка раскладки — числами: дети с размерами и вылезший за обрезающий экран блок.
    expect(said).toMatch(/«Экран 3D» 375×300 — проблем: 1/);
    expect(said).toMatch(/«Широкий» 0,\d+ 900×20: частично обрезан родителем «Экран 3D»/);
    expect(said).toContain('картинок 1');
    expect(said).toMatch(/Ошибка: Нет узла nope/);
    expect(said).toMatch(/## Готово: правок 2\. ## /);
    // Сессии «Дизайна» видны скрипт и то, чего в нём нет; поузловые инструменты скрыты.
    expect(said).toContain('видно: execute=true set=false tree=false image=true');
    // agy: короткое объявление, справка по API — вызовом без скрипта (#91).
    expect(said).toContain('agy: короче=true справка=true');
    type N = { id: string; name?: string; x?: number; content?: string; children?: N[] };
    const copy = async () => (JSON.parse(await onDisk(page, file)) as { children: N[] }).children.find((c) => c.id !== 'screen');
    await expect.poll(async () => (await copy())?.name).toBe('Сломано');
    const c = (await copy())!;
    expect(c.children?.map((x) => x.content ?? x.name)).toEqual(['3D', 'Широкий']);
    expect(c.x).toBeGreaterThanOrEqual(475);
    // Скрипт — одна правка: «Отменить правки макета» снимает весь ход агента.
    await page
      .locator('.design-side-chat .design-turn')
      .getByRole('button', { name: /Отменить правки макета/ })
      .click();
    await page.getByRole('group', { name: 'Подтвердить откат' }).getByRole('button', { name: 'Откатить' }).click();
    await expect.poll(async () => (await copy())?.id).toBeUndefined();
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('дизайн: «Собрать дизайн-систему» — агент делает повтор компонентом, копии — экземплярами с их текстами', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'design'));
  const file = path.join(box.repo, 'design', 'build.pen');
  const dock = (i: number, label: string) => ({
    type: 'frame',
    id: `dock${i}`,
    name: 'Dock',
    x: 0,
    y: 200,
    width: 375,
    height: 60,
    fill: '#FFFFFF',
    layoutPosition: 'absolute',
    children: [
      { type: 'text', id: `dt${i}`, content: label, fontSize: 14 },
      { type: 'frame', id: `db${i}`, width: 80, height: 40, fill: '#54C89D', children: [{ type: 'text', id: `dbt${i}`, content: 'Ок' }] },
    ],
  });
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: '2.25',
      children: ['Чат', 'Картинки', 'Видео'].map((label, i) => ({
        type: 'frame',
        id: `s${i}`,
        name: `Экран ${label}`,
        x: i * 500,
        y: 0,
        width: 375,
        height: 300,
        layout: 'none',
        children: [dock(i, label)],
      })),
    }),
  );
  const l = await launch(box);
  const { page } = l;
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: /build\.pen/ })
      .click();
    await expect(page.locator('.design-tree .design-layer-row[data-path="s0"]')).toBeVisible({ timeout: 30_000 });
    await panel(page, 'Система');
    await page.getByRole('button', { name: 'Собрать дизайн-систему' }).click();
    // Просьба ушла в чат дизайна, чат открылся сам.
    await expect(page.locator('.design-side-chat .chat-msg.is-user').last()).toContainText('Собери дизайн-систему');
    const answer = page.locator('.design-side-chat .chat-msg.is-assistant').last();
    await expect(answer).toContainText('Экземплярами', { timeout: 30_000 });
    await expect(answer).toContainText('3 × «Dock» (4 узлов)');
    type N = {
      id: string;
      type: string;
      ref?: string;
      reusable?: boolean;
      descendants?: Record<string, Record<string, unknown>>;
      children?: N[];
    };
    const screens = (JSON.parse(await onDisk(page, file)) as { children: N[] }).children;
    const d = screens.map((s) => s.children![0]);
    expect(d[0].reusable).toBe(true);
    expect(d.slice(1).map((x) => [x.type, x.ref, x.descendants?.dt0?.content])).toEqual([
      ['ref', 'dock0', 'Картинки'],
      ['ref', 'dock0', 'Видео'],
    ]);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

test('дизайн: формат со страницами (2.26) — тот же макет, что 2.25; две страницы — переключатель и узлы второй по id', async () => {
  const box = makeSandbox();
  fs.mkdirSync(path.join(box.repo, 'design'));
  // Одна и та же выборка: компонент и экран с его экземпляром. 2.26 — те же фреймы внутри страницы.
  const frames = () => [
    {
      type: 'frame',
      id: 'btn',
      name: 'Кнопка',
      reusable: true,
      x: 0,
      y: 0,
      width: 160,
      height: 48,
      fill: '#8A74EE',
      layout: 'none',
      children: [{ type: 'rectangle', id: 'dot', x: 12, y: 12, width: 24, height: 24, fill: '#FFFFFF' }],
    },
    {
      type: 'frame',
      id: 'screen',
      name: 'Экран',
      x: 300,
      y: 0,
      width: 390,
      height: 300,
      fill: '#FFFFFF',
      layout: 'none',
      children: [{ type: 'ref', id: 'b1', ref: 'btn', x: 40, y: 40 }],
    },
  ];
  const write = (name: string, v: object) => fs.writeFileSync(path.join(box.repo, 'design', name), `${JSON.stringify(v, null, 2)}\n`);
  write('old.pen', { version: '2.25', children: frames(), variables: {} });
  write('paged.pen', { version: '2.26', children: [{ type: 'page', id: 'page', name: 'Page 1', children: frames() }], variables: {} });
  const twoFile = path.join(box.repo, 'design', 'two.pen');
  write('two.pen', {
    version: '2.26',
    children: [
      { type: 'page', id: 'p1', name: 'Мобилка', children: frames() },
      {
        type: 'page',
        id: 'p2',
        name: 'Десктоп',
        // В тех же координатах, что фреймы первой страницы: у каждой страницы свой холст.
        children: [{ type: 'frame', id: 'desk', name: 'Десктоп', x: 0, y: 0, width: 1440, height: 900, fill: '#EEF0F4', layout: 'none' }],
      },
    ],
    variables: {},
  });
  const l = await launch(box);
  const { page } = l;
  const ask = async (name: string) => {
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Дизайн/ }).click();
    await page
      .getByRole('list', { name: 'Макеты в проекте' })
      .getByRole('button', { name: new RegExp(name.replace('.', '\\.')) })
      .click();
    await expect(page.locator('.design-tree .design-layer-row[data-path="screen"]')).toBeVisible({ timeout: 30_000 });
    await panel(page, 'Чат');
    const original = 'Посмотри ДИЗАЙН_СТРАНИЦЫ';
    await composer(page).fill(original);
    const compose = composeBox(page);
    await compose.getByRole('button', { name: 'Улучшить запрос' }).click();
    await expect(composer(page)).toHaveValue(`Уточнение: ${original}`);
    expect(box.calls().find((call) => call.prompt.includes('Запрос к дизайнеру:'))?.prompt).toContain(original);
    await compose.getByRole('button', { name: 'Вернуть исходный текст' }).click();
    await expect(composer(page)).toHaveValue(original);
    await composer(page).press('Enter');
    const answer = page.locator('.design-side-chat .chat-msg.is-assistant').last();
    await expect(answer).toContainText('Снимок b1:', { timeout: 30_000 });
    return (await answer.innerText()).trim();
  };
  try {
    await page.getByRole('button', { name: 'Проекты' }).click();
    await openRepoProject(page);
    const old = await ask('old.pen');
    expect(old).toMatch(/Снимок b1: [0-9a-f]{12}/);
    expect(old).toContain('frame screen «Экран» 390×300');
    // Тот же макет в формате со страницей — те же обзор, дерево и картинка (страница не узел холста).
    await panel(page, 'Слои');
    const paged = await ask('paged.pen');
    expect(paged).toBe(old);
    await panel(page, 'Слои');
    await expect(page.getByRole('combobox', { name: 'Страница' })).toHaveCount(0);

    // Две страницы: обзор по страницам, узел второй — по id, правка; файл остаётся со страницами.
    const two = await ask('two.pen');
    expect(two).toContain('Страница «Мобилка» (2): / btn · frame «Кнопка» · 160×48 · компонент / screen');
    expect(two).toContain('Страница «Десктоп» (1): / desk · frame «Десктоп» · 1440×900');
    expect(two).toContain('Дерево desk: frame desk «Десктоп» 1440×900');
    expect(two).toContain('Снимок desk: image');
    // Фрейм второй страницы в тех же координатах не попадает в снимок компонента первой.
    expect(/Снимок b1: (\w+)/.exec(two)?.[1]).toBe(/Снимок b1: (\w+)/.exec(old)?.[1]);
    expect(two).toContain('Готово');
    const saved = JSON.parse(await onDisk(page, twoFile));
    expect(saved.version).toBe('2.26');
    expect(saved.children.map((p: { type: string; id: string }) => `${p.type}:${p.id}`)).toEqual(['page:p1', 'page:p2']);
    expect(saved.children[1].children[0].name).toBe('Десктоп 1440');
    expect(saved).not.toHaveProperty('$pages');
    // Переключатель страниц: слои — только текущей страницы.
    await panel(page, 'Слои');
    const pick = page.getByRole('combobox', { name: 'Страница' });
    await expect(pick).toBeVisible();
    await expect(page.locator('.design-tree .design-layer-row[data-path="desk"]')).toHaveCount(0);
    await pick.selectOption({ label: 'Десктоп' });
    await expect(page.locator('.design-tree .design-layer-row[data-path="desk"]')).toBeVisible();
    await expect(page.locator('.design-tree .design-layer-row[data-path="screen"]')).toHaveCount(0);
  } finally {
    await quit(l);
  }
});

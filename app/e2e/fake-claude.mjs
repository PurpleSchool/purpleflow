// Фейковый claude: тот же протокол, что у настоящего (промпт в stdin, ответ — stream-json), ответ зависит от промпта.
// Маркеры в тексте задачи задают сценарий: СЛОМАЙ_АГЕНТА — агент падает с сообщением в stderr.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('2.0.0 (Claude Code)');
  process.exit(0);
}

// `claude mcp …` — только серверы проекта в .mcp.json папки запуска. «broken…» не подключаются.
if (args[0] === 'mcp') {
  const file = path.join(process.cwd(), '.mcp.json');
  const cfg = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { mcpServers: {} };
  const save = () => fs.writeFileSync(file, JSON.stringify(cfg));
  if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ args })}\n`);
  if (args[1] === 'list') {
    console.log('Checking MCP server health…\n');
    for (const name of Object.keys(cfg.mcpServers))
      console.log(`${name}: x - ${name.startsWith('broken') ? '✗ Failed to connect' : '✔ Connected'}`);
  } else if (args[1] === 'remove') {
    delete cfg.mcpServers[args[2]];
    save();
  } else if (args[1] === 'add-json') {
    cfg.mcpServers[args[2]] = JSON.parse(args[3]);
    save();
  }
  process.exit(0);
}

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
// Для скриншотов: шкала прогона с мгновенными стадиями выглядела бы пустой.
if (process.env.FAKE_CLAUDE_DELAY_MS) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_CLAUDE_DELAY_MS)));
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : '');
const sys = opt('--append-system-prompt');
if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ args, prompt })}\n`);

const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
/** session — для чата: MCP-серверы в init, заполнение контекста и окно модели. */
function reply(text, session) {
  say({
    type: 'system',
    subtype: 'init',
    model: 'fake',
    cwd: process.cwd(),
    ...(session && { claude_code_version: '2.0.0', mcp_servers: [{ name: 'github', status: 'connected' }] }),
  });
  say({
    type: 'assistant',
    message: {
      content: [{ type: 'text', text }],
      ...(session && { usage: { input_tokens: 10, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 9990, output_tokens: 0 } }),
    },
  });
  say({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    usage: { input_tokens: 21400, output_tokens: 1860 },
    total_cost_usd: 0.001,
    ...(session && { modelUsage: { fake: { contextWindow: 200_000 } } }),
  });
  process.exit(0);
}

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

// Ручное сжатие контекста: как настоящий claude — статус, граница сжатия с размерами, пустой итог.
if (prompt.trim() === '/compact') {
  say({ type: 'system', subtype: 'status', status: 'compacting' });
  say({ type: 'system', subtype: 'init', model: 'fake', cwd: process.cwd() });
  say({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 50_000, post_tokens: 9000 } });
  say({ type: 'result', subtype: 'success', is_error: false, result: '', usage: { input_tokens: 0, output_tokens: 0 } });
  process.exit(0);
}
// Название чата (сразу после первого сообщения, модель haiku): отдаём начало первого сообщения — названия в тестах не меняются.
if (prompt.startsWith('Отредактируй черновик запроса')) reply('Открой список моделей при клике на поле выбора.');
if (/^Придумай короткое название для чата/.test(prompt)) {
  // Пауза: окно успевает показать заглушку на месте названия.
  await new Promise((r) => setTimeout(r, 600));
  reply(prompt.match(/Человек: ([^\n]*)/)?.[1]?.slice(0, 60) ?? 'Чат');
}
// Сообщение коммита из «Изменений»: по первому файлу диффа — видно, что модель получила дифф.
if (/^Напиши сообщение коммита для этих изменений/.test(prompt)) {
  const file = prompt.match(/diff --git a\/(\S+)/)?.[1] ?? 'файлы';
  reply(`«Правка ${file}»`);
}
// КАРТОЧКА / КАРТОЧКА_КНОПКИ: агент показывает карточку инструментом ui_show (сервер purpleflow-ui) — сначала с ошибкой,
// потом верную; в ответе — что сказал инструмент.
if (/КАРТОЧКА/.test(prompt)) {
  const cfg = opt('--mcp-config');
  const server = cfg ? JSON.parse(cfg).mcpServers?.['purpleflow-ui'] : null;
  if (!server) reply('MCP карточек не подключён');
  const show = async (args) => {
    const r = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ui_show', arguments: args } }),
    });
    return ((await r.json()).result?.content ?? [])[0]?.text ?? '';
  };
  const bad = await show({ blocks: [{ type: 'chart', labels: ['a', 'b'], series: [{ values: [1] }] }] });
  // КАРТОЧКА_ГРАФИКИ: кольцо долей, столбцы друг на друге и лёжа.
  if (/КАРТОЧКА_ГРАФИКИ/.test(prompt)) {
    const ok = await show({
      title: 'Расходы',
      blocks: [
        {
          type: 'chart',
          kind: 'donut',
          title: 'По моделям',
          unit: '$',
          labels: ['opus', 'sonnet', 'haiku', 'gpt-6-luna'],
          series: [{ name: 'Расход', values: [42, 31, 6, 3.5] }],
        },
        {
          type: 'chart',
          kind: 'bar',
          stacked: true,
          title: 'Токены по дням',
          unit: 'тыс',
          labels: ['пн', 'вт', 'ср', 'чт'],
          series: [
            { name: 'вход', values: [120, 90, 150, 80] },
            { name: 'выход', values: [30, 25, 45, 20] },
          ],
        },
        {
          type: 'chart',
          kind: 'bar',
          horizontal: true,
          title: 'Самые медленные тесты',
          unit: 'с',
          labels: ['e2e/chat.spec.ts › карточка агента', 'core/src/git.test.ts › перенос правок', 'design/pages.test.ts'],
          series: [{ name: 'Время', values: [4.2, 2.8, 0.9] }],
        },
      ],
    });
    reply(`Показано: ${ok}`);
  }
  // КАРТОЧКА_ФАЙЛЫ: плашка, варианты с пояснением, ссылка на файл и скриншот из рабочей папки.
  if (/КАРТОЧКА_ФАЙЛЫ/.test(prompt)) {
    fs.writeFileSync(path.join(process.cwd(), 'notes.md'), '# Заметки\nвторая строка\n');
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    fs.writeFileSync(path.join(process.cwd(), 'shot.png'), Buffer.from(png, 'base64'));
    const ok = await show({
      title: 'Как чиним',
      blocks: [
        { type: 'text', text: 'Тесты **упали**: 2 из 40.', tone: 'warning' },
        { type: 'files', items: [{ path: 'notes.md', line: 2 }] },
        { type: 'image', path: 'shot.png', caption: 'Скриншот страницы' },
        {
          type: 'buttons',
          items: [
            { label: 'Быстро', value: 'fast', hint: 'Патч на месте, без рефакторинга', tone: 'primary' },
            { label: 'Правильно', value: 'proper', hint: 'Переписать модуль, дольше' },
          ],
        },
      ],
    });
    reply(`Показано: ${ok}`);
  }
  const card = /КАРТОЧКА_КНОПКИ/.test(prompt)
    ? {
        title: 'Что дальше',
        blocks: [
          { type: 'text', text: 'Сборка **готова**.' },
          { type: 'buttons', items: [{ label: 'Выпустить', value: 'release', tone: 'primary' }, 'Позже'] },
        ],
      }
    : {
        title: 'Настройка сервера',
        blocks: [
          {
            type: 'stats',
            items: [
              { label: 'Запросов', value: '12 400', hint: 'за сутки' },
              { label: 'Ошибок', value: '0,3%' },
            ],
          },
          {
            type: 'chart',
            kind: 'bar',
            title: 'Время ответа',
            unit: 'мс',
            labels: ['пн', 'вт', 'ср'],
            series: [
              { name: 'p50', values: [120, 95, 130] },
              { name: 'p95', values: [300, 260, 410] },
            ],
          },
          {
            type: 'table',
            columns: ['Маршрут', 'Запросов'],
            rows: [
              ['/api/users', 8200],
              ['/api/orders', 4200],
            ],
          },
          {
            type: 'form',
            submit: 'Применить',
            fields: [
              { kind: 'text', name: 'host', label: 'Хост', required: true },
              { kind: 'number', name: 'port', label: 'Порт', value: 3000, min: 1, max: 65535 },
              {
                kind: 'radio',
                name: 'env',
                label: 'Среда',
                options: [
                  { label: 'Разработка', value: 'dev' },
                  { label: 'Прод', value: 'prod' },
                ],
                value: 'dev',
              },
              { kind: 'checkbox', name: 'restart', label: 'Перезапустить' },
            ],
          },
        ],
      };
  const ok = await show(card);
  reply(`Ошибка: ${bad.split(':').slice(0, 2).join(':')}\nПоказано: ${ok}`);
}
// ПОДНИМИ_ПРИЛОЖЕНИЕ: агент чата с проектом поднимает приложение инструментами purpleflow-app (свой сервер ему
// не дали бы), открывает адрес и останавливает. В ответе — что вернули инструменты и что отдал сервер.
if (/ПОДНИМИ_ПРИЛОЖЕНИЕ/.test(prompt)) {
  const cfg = opt('--mcp-config');
  const server = cfg ? JSON.parse(cfg).mcpServers?.['purpleflow-app'] : null;
  if (!server) reply('MCP приложения не подключён');
  let n = 0;
  const call = async (name, args) => {
    const r = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }),
    });
    return ((await r.json()).result?.content ?? [])[0]?.text ?? '';
  };
  const tools = await fetch(server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'tools/list' }),
  }).then((r) => r.json());
  const before = await call('app_status', {});
  const noCfg = await call('app_start', {});
  const started = await call('app_start', {
    command: `"${process.execPath}" -e "require('http').createServer((q, s) => s.end('привет от приложения')).listen({port})"`,
    url: 'http://127.0.0.1:{port}',
  });
  const url = /запущено: (\S+)/.exec(started)?.[1];
  const page = url ? await fetch(url).then((r) => r.text()) : 'нет адреса';
  const again = await call('app_start', {});
  const stopped = await call('app_stop', {});
  reply(
    [
      `Инструменты: ${tools.result?.tools?.map((t) => t.name).join(',')}`,
      `До: ${before.split('\n')[0]}`,
      `Без команды: ${noCfg.split('.')[0]}`,
      `Запуск: ${started.split('\n')[0]}`,
      `Страница: ${page}`,
      `Повтор: ${again.split('\n')[0] === started.split('\n')[0] ? 'тот же адрес' : again.split('\n')[0]}`,
      `Стоп: ${stopped}`,
    ].join('\n'),
  );
}
// ФОНОВАЯ_КОМАНДА: как claude 2.1.331 — Bash с run_in_background, task_started, итог первого хода; процесс живёт,
// пока команда идёт (тест кладёт файл <tmp>/fake-bg-<метка из запроса>.done), потом task_notification и второй ход с ответом на итог.
if (/ФОНОВАЯ_КОМАНДА/.test(prompt)) {
  // Чат берёт текст из частичных сообщений (stream_event), как у настоящего claude с --include-partial-messages.
  const speak = (text) => {
    say({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text', text: '' } } });
    say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
    say({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  };
  const out = path.join(os.tmpdir(), `fake-bg-${process.pid}.output`);
  fs.writeFileSync(out, 'BUILD SUCCESSFUL\n');
  say({ type: 'system', subtype: 'init', model: 'fake', cwd: process.cwd() });
  say({
    type: 'assistant',
    message: {
      content: [
        {
          type: 'tool_use',
          id: 'bg-tool',
          name: 'Bash',
          input: { command: 'npm run android:build:stage2', description: 'Сборка APK для stage2', run_in_background: true },
        },
      ],
    },
  });
  say({
    type: 'system',
    subtype: 'task_started',
    task_id: 'bgtask1',
    tool_use_id: 'bg-tool',
    description: 'Сборка APK для stage2',
    is_backgrounded: true,
    task_type: 'local_bash',
  });
  say({
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'bg-tool',
          content: `Command running in background with ID: bgtask1. Output is being written to: ${out}. You will be notified when it completes.`,
        },
      ],
    },
  });
  speak('Сборка запущена — займёт пару минут.');
  say({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Сборка запущена — займёт пару минут.',
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  const done = path.join(os.tmpdir(), `fake-bg-${/ФОНОВАЯ_КОМАНДА (\w+)/.exec(prompt)?.[1] ?? 'x'}.done`);
  const t0 = Date.now();
  while (!fs.existsSync(done) && Date.now() - t0 < 60_000) await new Promise((r) => setTimeout(r, 200));
  say({
    type: 'system',
    subtype: 'task_notification',
    task_id: 'bgtask1',
    tool_use_id: 'bg-tool',
    status: 'completed',
    output_file: out,
    summary: 'Background command "Сборка APK для stage2" completed (exit code 0)',
  });
  say({ type: 'system', subtype: 'init', model: 'fake', cwd: process.cwd() });
  speak('APK собран.');
  say({ type: 'result', subtype: 'success', is_error: false, result: 'APK собран.', usage: { input_tokens: 1, output_tokens: 1 } });
  process.exit(0);
}

// ДОЛГИЙ_ОТВЕТ: ответ идёт, пока тест его не прервёт («Остановить», «Отправить сейчас»). 8 секунд на медленном
// раннере CI не хватало: ответ приходил посреди теста, очередь уходила сама, кнопка «Остановить» пропадала.
if (/ДОЛГИЙ_ОТВЕТ/.test(prompt)) {
  await new Promise((r) => setTimeout(r, 60_000));
  reply('Подумал');
}
if (/Ты — менеджер прогона/.test(prompt)) reply('{"reply": "Всё идёт по плану."}');
if (/Перед планом проверь/.test(prompt)) reply('{"questions": []}');
if (/второй, независимый ревьюер/.test(prompt)) reply('{"items": []}');
// Ревью кода: одно важное замечание и одна заметка — на разбор человеку.
if (/ревьюер кода в PurpleFlow/.test(prompt))
  reply(
    JSON.stringify({
      blocking: [{ file: 'src/math.js', line: 1, message: 'sub складывает вместо вычитания', origin: null }],
      notes: [{ file: null, line: null, message: 'Не проверено: тесты не запускались', origin: null }],
      plan: [],
    }),
  );
// РЕВЬЮ_ПО_КРУГУ (маркер попадает в proposal, а он — в промпт ревьюера): ревьюер стоит на своём замечании,
// пока человек не уточнит его.
if (/ревьюер в конвейере PurpleFlow/.test(prompt) && /РЕВЬЮ_ПО_КРУГУ/.test(prompt) && !/Уточнения человека/.test(prompt)) {
  const origin = /повторное ревью/.test(prompt) ? 'unfixed' : 'new';
  reply(JSON.stringify({ blocking: [{ file: 'src/math.js', line: 1, message: 'mul не проверяет аргументы', origin }], notes: [] }));
}
if (/ревьюер в конвейере PurpleFlow/.test(prompt)) reply('{"blocking": [], "notes": []}');

// НЕТ_ТОКЕНОВ: generate_image падает — на балансе не хватает токенов (под ответом — карточка подписки).
if (/НЕТ_ТОКЕНОВ/.test(prompt)) {
  say({ type: 'system', subtype: 'init', model: 'fake', cwd: process.cwd() });
  say({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'img2', name: 'mcp__purpleschool__generate_image', input: { prompt: 'A cat' } }] },
  });
  say({
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'img2',
          is_error: true,
          content: [{ type: 'text', text: 'Insufficient balance. Top up your subscription.' }],
        },
      ],
    },
  });
  say({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Не получилось: не хватает токенов.',
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  process.exit(0);
}

// ДИЗАЙН_КАРТИНКА <путь>: агент кладёт картинку в заливку кнопки инструментом design_image.
if (/ДИЗАЙН_КАРТИНКА/.test(prompt)) {
  const cfg = opt('--mcp-config');
  const server = cfg ? JSON.parse(cfg).mcpServers?.['purpleflow-design'] : null;
  if (!server) reply('MCP дизайна не подключён');
  const image = /ДИЗАЙН_КАРТИНКА\s+(\S+)/.exec(prompt)?.[1] ?? '';
  const r = await fetch(server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'design_image', arguments: { path: 'btn01', image } },
    }),
  });
  reply(`design_image: ${(await r.json()).result?.content?.[0]?.text}`);
}

// ДИЗАЙН_ПРАВКА: агент сессии дизайна правит макет инструментами MCP PurpleFlow (сервер purpleflow-design из --mcp-config):
// обзор, правка текста заголовка, вставка прямоугольника, скриншот фрейма. В ответе — что вернули инструменты.
if (/ДИЗАЙН_ПРАВКА/.test(prompt)) {
  const cfg = opt('--mcp-config');
  const server = cfg ? JSON.parse(cfg).mcpServers?.['purpleflow-design'] : null;
  if (!server) reply('MCP дизайна не подключён');
  let n = 0;
  const call = async (name, args) => {
    const r = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }),
    });
    const j = await r.json();
    return j.result?.content ?? [{ type: 'text', text: JSON.stringify(j.error) }];
  };
  await fetch(server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
  });
  const overview = (await call('design_overview', {}))[0].text;
  const frames = /Фреймы \((\d+)\)/.exec(overview)?.[1];
  const tree = (await call('design_tree', { path: 'home1' }))[0].text;
  const set = (await call('design_set', { changes: [{ path: 'ttl01', props: { content: 'Агент был здесь' } }] }))[0].text;
  const ins = (
    await call('design_insert', {
      parent: 'home1',
      node: { type: 'rectangle', name: 'Плашка агента', x: 40, y: 200, width: 120, height: 40, fill: '#22AA66' },
    })
  )[0].text;
  const shot = await call('design_screenshot', { path: 'home1', scale: 0.5 });
  const bad = (await call('design_set', { changes: [{ path: 'нет-такого', props: { x: 1 } }] }))[0].text;
  reply(
    `Фреймов: ${frames}. Дерево: ${tree.split('\n')[1]?.trim()}. ${set}. ${ins}. Скриншот: ${shot[0].type} ${shot[1]?.text ?? ''}. Ошибка: ${bad}`,
  );
}

// ДИЗАЙН_СТРАНИЦЫ: обзор, дерево и скриншот компонента — чтобы сравнить один и тот же макет в форматах 2.25 и 2.26;
// с двумя страницами — узел второй страницы по id и правка в нём. Картинка — хэшем: сравниваются байты.
if (/ДИЗАЙН_СТРАНИЦЫ/.test(prompt)) {
  const cfg = opt('--mcp-config');
  const server = cfg ? JSON.parse(cfg).mcpServers?.['purpleflow-design'] : null;
  if (!server) reply('MCP дизайна не подключён');
  let n = 0;
  const call = async (name, args) => {
    const r = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }),
    });
    const j = await r.json();
    return j.result?.content ?? [{ type: 'text', text: JSON.stringify(j.error) }];
  };
  const hash = (c) =>
    c[0]?.type === 'image' ? crypto.createHash('sha1').update(c[0].data).digest('hex').slice(0, 12) : `ошибка ${c[0]?.text}`;
  const overview = (await call('design_overview', {}))[0].text;
  const frames = overview.slice(overview.indexOf('Фреймы'), overview.indexOf('Компонент')).trim().replace(/\n\s*/g, ' / ');
  // Какие узлы смотреть — из запроса («фрейм:id узел:id»), по умолчанию — из макета теста.
  const frameId = /фрейм:(\S+)/.exec(prompt)?.[1] ?? 'screen';
  const nodeId = /узел:(\S+)/.exec(prompt)?.[1] ?? 'b1';
  const tree = (await call('design_tree', { path: frameId, depth: 3 }))[0].text.replace(/\n\s*/g, ' / ');
  const shot = hash(await call('design_screenshot', { path: nodeId, scale: 2 }));
  const parts = [`Фреймы: ${frames}`, `Дерево: ${tree}`, `Снимок ${nodeId}: ${shot}`];
  if (/Десктоп/.test(overview)) {
    parts.push(`Дерево desk: ${(await call('design_tree', { path: 'desk' }))[0].text.split('\n')[0]}`);
    parts.push(`Снимок desk: ${(await call('design_screenshot', { path: 'desk', scale: 0.25 }))[0].type}`);
    parts.push((await call('design_set', { changes: [{ path: 'desk', props: { name: 'Десктоп 1440' } }] }))[0].text);
  }
  reply(parts.join(' | '));
}

// ДИЗАЙН_СИСТЕМА: агент видит общую систему в обзоре и заводит в ней токен «ds:accent» — правка уходит в её файл.
if (/ДИЗАЙН_СИСТЕМА/.test(prompt)) {
  const cfg = opt('--mcp-config');
  const server = cfg ? JSON.parse(cfg).mcpServers?.['purpleflow-design'] : null;
  if (!server) reply('MCP дизайна не подключён');
  const call = async (name, args) => {
    const r = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const j = await r.json();
    return j.result?.content?.[0]?.text ?? JSON.stringify(j.error);
  };
  const overview = await call('design_overview', {});
  const lib = overview.split('\n').find((l) => l.startsWith('Общая система')) ?? 'нет системы';
  const brand = /\$ds:brand = \S+/.exec(overview)?.[0] ?? 'нет ds:brand';
  const set = await call('design_variable', { name: 'ds:accent', value: { type: 'color', value: '#FF8800' } });
  reply(`${lib} | ${brand} | ${set}`);
}

// ВЕРСТКА: обычный чат с макетом — MCP дизайна только на чтение: каркас кода, токены и ассеты в проект, сверка,
// правка макета отклоняется. В ответе — что вернули инструменты.
if (/ВЕРСТКА/.test(prompt)) {
  const cfg = opt('--mcp-config');
  const server = cfg ? JSON.parse(cfg).mcpServers?.['purpleflow-design'] : null;
  if (!server) reply('MCP дизайна не подключён');
  const rpc = async (method, params) => {
    const r = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return (await r.json()).result;
  };
  const call = async (name, args) => (await rpc('tools/call', { name, arguments: args }))?.content ?? [];
  const tools = ((await rpc('tools/list', {}))?.tools ?? []).map((t) => t.name);
  const code = (await call('design_code', { path: 'home1', format: 'jsx' }))[0]?.text ?? '';
  const tokens = (await call('design_tokens', { format: 'css', out: '../src/tokens.css' }))[0]?.text ?? '';
  const assets = (await call('design_assets', { paths: ['btn01'], format: 'png', scale: 1, out: '../assets' }))[0]?.text ?? '';
  const set = (await call('design_set', { changes: [{ path: 'ttl01', props: { content: 'нельзя' } }] }))[0]?.text ?? '';
  // Сверка: экспорт фрейма как «скриншот страницы» — сам с собой, отличий нет.
  const shotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shot-'));
  await call('design_export', { path: 'home1', format: 'png', scale: 1, out: shotDir });
  const shot = path.join(shotDir, fs.readdirSync(shotDir)[0] ?? 'none.png');
  const cmp = await call('design_compare', { path: 'home1', image: shot });
  const els = await call('design_compare', { path: 'home1', elements: '[]' });
  // design_check: страница из каркаса того же фрейма — со своего сервера; инструмент сам откроет, снимет и сверит.
  const html = (await call('design_code', { path: 'home1', format: 'html' })).map((c) => c.text ?? '').join('');
  const body = html.slice(html.indexOf('<'));
  const http = await import('node:http');
  const srv = http.createServer((q, r) => {
    r.setHeader('content-type', 'text/html; charset=utf-8');
    r.end(`<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0">${body}</body></html>`);
  });
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  const pageUrl = `http://127.0.0.1:${srv.address().port}/`;
  const chk = await call('design_check', { checks: [{ path: 'home1', url: pageUrl }] });
  srv.close();
  const chkText = chk.find((c) => c.type === 'text')?.text ?? '';
  reply(
    [
      `Инструменты: ${tools.includes('design_set') ? 'есть правка' : 'только чтение'}, code=${tools.includes('design_code')}`,
      `Код: ${code.includes('display: "flex"') || code.includes('position: "relative"') ? 'каркас есть' : code.slice(0, 200)}`,
      `Токены: ${tokens}`,
      `Ассеты: ${assets.split('\n')[0]}`,
      `Правка: ${set}`,
      `Сверка: ${cmp.find((c) => c.type === 'text')?.text.split('\n')[0] ?? 'нет'} картинка=${cmp.some((c) => c.type === 'image')}`,
      `Элементы: ${els.find((c) => c.type === 'text')?.text.split('\n')[0] ?? 'нет'}`,
      `Проверка: ${chkText.split('\n')[0].replace(pageUrl, 'URL')} | ${chkText.split('\n').find((l) => l.startsWith('По элементам')) ?? 'нет'} | пиксели ${/Отличается ([\d.]+)%/.exec(chkText)?.[1] ?? '?'} | картинка=${chk.some((c) => c.type === 'image')} | ${chkText.split('\n').find((l) => l.startsWith('- «')) ?? 'без расхождений'}`,
    ].join('\n'),
  );
}

// ДИЗАЙН_ПРОВЕРКА: агент проверяет макет на согласованность с системой и привязывает найденное (design_lint, fix).
if (/ДИЗАЙН_ПРОВЕРКА/.test(prompt)) {
  const cfg = opt('--mcp-config');
  const server = cfg ? JSON.parse(cfg).mcpServers?.['purpleflow-design'] : null;
  if (!server) reply('MCP дизайна не подключён');
  const call = async (name, args) => {
    const r = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const j = await r.json();
    return j.result?.content?.[0]?.text ?? JSON.stringify(j.error);
  };
  const report = await call('design_lint', {});
  const fixed = await call('design_lint', { fix: true });
  reply(`${report.split('\n')[0]} | ${fixed.split('\n')[0]}`);
}

// НАРИСУЙ_КОТА: «вызов» generate_image MCP PurpleSchool — если окно подключило сервер (--mcp-config) и ключ пришёл
// в окружении. Ссылка на картинку — с того же фейкового сервера, что и MCP.
if (/НАРИСУЙ_КОТА/.test(prompt)) {
  const cfg = opt('--mcp-config');
  const server = cfg ? JSON.parse(cfg).mcpServers?.purpleschool : null;
  if (!server || !process.env.PURPLEFLOW_MEDIA_KEY) reply(`MCP не подключён: ${server ? 'нет ключа' : 'нет сервера'}`);
  const auth = server.headers?.Authorization === 'Bearer ${PURPLEFLOW_MEDIA_KEY}' ? 'env' : 'плохой заголовок';
  say({ type: 'system', subtype: 'init', model: 'fake', cwd: process.cwd() });
  say({
    type: 'assistant',
    message: {
      content: [
        {
          type: 'tool_use',
          id: 'img1',
          name: 'mcp__purpleschool__generate_image',
          input: { prompt: 'A cozy orange cat', model: 'flux-3-klein' },
        },
      ],
    },
  });
  say({
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'img1',
          content: [{ type: 'text', text: JSON.stringify({ status: 'completed', url: server.url.replace(/\/mcp$/, '/img/cat.png') }) }],
        },
      ],
    },
  });
  say({ type: 'assistant', message: { content: [{ type: 'text', text: `Нарисовал кота (ключ: ${auth}).` }] } });
  say({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: `Нарисовал кота (ключ: ${auth}).`,
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  process.exit(0);
}

// Визуальная проверка: настоящий pw из PATH (браузер уже открыт PurpleFlow) — снимок, телефонная ширина, скриншот.
// ДЕРЖИ_БРАУЗЕР в задаче — подождать, пока тест смотрит на окно; вывод pw — в pw.log рядом с журналом вызовов.
if (/QA-инженер в конвейере PurpleFlow/.test(sys)) {
  const pw = (...a) => {
    let out;
    try {
      out = execFileSync('pw', a, { encoding: 'utf8', timeout: 60_000 });
    } catch (e) {
      out = `ERR ${e.stdout ?? ''} ${e.message}`;
    }
    if (process.env.FAKE_CLAUDE_LOG)
      fs.appendFileSync(path.join(path.dirname(process.env.FAKE_CLAUDE_LOG), 'pw.log'), `$ pw ${a.join(' ')}\n${out}\n`);
    return out;
  };
  pw('snapshot');
  pw('resize', '390', '844');
  pw('screenshot', '--filename', 'mobile.png');
  if (/ДЕРЖИ_БРАУЗЕР/.test(prompt)) await new Promise((r) => setTimeout(r, 8000));
  reply(
    JSON.stringify({
      blocking: [],
      passed: ['Страница открылась, на 390px не ломается'],
      notes: [],
      shots: [{ file: 'mobile.png', caption: 'Телефон' }],
      unverified: null,
    }),
  );
}

if (/планировщик/.test(sys)) {
  const id = prompt.match(/используй ровно его\): `([^`]+)`/)?.[1];
  const dir = path.join('openspec', 'changes', id);
  if (/slugify/.test(prompt)) {
    write(
      path.join(dir, 'proposal.md'),
      '# Функция slugify с транслитерацией\n\n## Why\nАдреса страниц строятся из русских заголовков: нужен предсказуемый и читаемый slug.\n\n## What Changes\n- Функция `slugify(s)` в `src/slugify.js`: транслитерация, нижний регистр, дефисы\n- Тесты на кириллицу, знаки препинания и пустую строку\n\n## Impact\nНовый модуль, существующий код не меняется.\n',
    );
    write(path.join(dir, 'tasks.md'), '## 1. Код\n- [ ] 1.1 slugify в src/slugify.js\n- [ ] 1.2 Тесты в src/slugify.test.js\n');
    write(
      path.join(dir, 'specs', 'strings', 'spec.md'),
      '## ADDED Requirements\n### Requirement: Slug из заголовка\nФункция SHALL переводить строку в латиницу в формате kebab-case.\n\n#### Scenario: Русский заголовок\n- **WHEN** вызвали slugify("Привет, мир!")\n- **THEN** результат privet-mir\n',
    );
    reply('План готов.');
  }
  write(
    path.join(dir, 'proposal.md'),
    `# Умножение\n\n## Why\nНужно умножать два числа, сейчас есть только сложение, а задача его требует.${/РЕВЬЮ_ПО_КРУГУ/.test(prompt) ? ' РЕВЬЮ_ПО_КРУГУ' : ''}\n\n## What Changes\n- Функция mul в src/math.js\n`,
  );
  write(path.join(dir, 'tasks.md'), '## 1. Код\n- [ ] 1.1 mul в src/math.js\n');
  write(
    path.join(dir, 'specs', 'calc', 'spec.md'),
    '## ADDED Requirements\n### Requirement: Умножение\nКалькулятор SHALL умножать.\n\n#### Scenario: Два числа\n- **WHEN** вызвали mul(2, 3)\n- **THEN** результат 6\n',
  );
  reply('План готов.');
}

if (/исполнитель/.test(sys) || /Реализуй изменение|Продолжаем то же изменение/.test(prompt)) {
  if (/СЛОМАЙ_АГЕНТА/.test(prompt)) {
    process.stderr.write('API Error: квота исчерпана\n');
    process.exit(1);
  }
  if (/slugify/.test(prompt)) {
    write(
      'src/slugify.js',
      "const MAP = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };\n\nexport function slugify(s) {\n  return [...s.toLowerCase()]\n    .map((c) => MAP[c] ?? c)\n    .join('')\n    .replace(/[^a-z0-9]+/g, '-')\n    .replace(/^-+|-+$/g, '');\n}\n",
    );
    write(
      'src/slugify.test.js',
      "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { slugify } from './slugify.js';\n\ntest('slugify', () => {\n  assert.equal(slugify('Привет, мир!'), 'privet-mir');\n  assert.equal(slugify('  Ёлка 2026  '), 'elka-2026');\n  assert.equal(slugify(''), '');\n});\n",
    );
    reply('Добавил slugify и тесты.');
  }
  // Проект из нескольких репозиториев: рабочая папка — общая, src/math.js — в каждом репозитории.
  const targets = fs.existsSync('src/math.js')
    ? ['src/math.js']
    : fs
        .readdirSync('.')
        .map((d) => path.join(d, 'src/math.js'))
        .filter((f) => fs.existsSync(f));
  for (const f of targets) fs.appendFileSync(f, 'export const mul = (a, b) => a * b;\n');
  reply('Добавил mul.');
}

// Служебное: профиль проекта, сводка, уроки, карта плана, подсказка режима.
// Чат: ответ с таблицей и блоком кода — проверить разметку ответа.
// Чат: коммит в песочнице правок — git падает, как в настоящей песочнице; с полным доступом — получается.
if (/чате PurpleFlow/.test(sys) && /Включил полный доступ/.test(prompt)) reply('Закоммитил.', true);
// Как codex: отказ песочницы без события вызова — только просьба в тексте.
if (/чате PurpleFlow/.test(sys) && /Закоммить молча/.test(prompt) && /"sandbox"/.test(opt('--settings')))
  reply('Не удалось создать коммит: песочница запретила запись в .git/index.lock. Для этого нужен режим «Полный доступ».', true);
if (/чате PurpleFlow/.test(sys) && /Закоммить правки/.test(prompt)) {
  const sandboxed = /"sandbox"/.test(opt('--settings'));
  say({ type: 'system', subtype: 'init', model: 'fake', cwd: process.cwd() });
  say({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'git-1', name: 'Bash', input: { command: 'git commit -am wip' } }] },
  });
  say({
    type: 'user',
    message: {
      content: [
        sandboxed
          ? {
              type: 'tool_result',
              tool_use_id: 'git-1',
              is_error: true,
              content: "fatal: Unable to create '.git/index.lock': Operation not permitted",
            }
          : { type: 'tool_result', tool_use_id: 'git-1', is_error: false, content: '[main 1a2b3c4] wip' },
      ],
    },
  });
  reply(sandboxed ? 'Песочница не пустила запись в .git.' : 'Закоммитил.', true);
}
if (/чате PurpleFlow/.test(sys) && /Покажи ссылки Markdown/.test(prompt)) reply('[Параметр](?view=example)\n\n[Якорь](#example)', true);
if (/чате PurpleFlow/.test(sys))
  reply('Пример:\n\n| Механизм | Зачем |\n| --- | --- |\n| cgroups | ресурсы |\n\n```ts\nconst a: number = 1;\n```', true);
reply('{}');

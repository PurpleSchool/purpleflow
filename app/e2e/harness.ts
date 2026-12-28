// Обвязка сквозных тестов: настоящее окно из out/, отдельный профиль и фейковый claude вместо настоящего.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';

// Playwright собирает тесты в CommonJS: пакет app не объявлен как модуль, import.meta здесь недоступен.
const HERE = __dirname;
const APP_DIR = path.dirname(HERE);
const ROOT = path.dirname(APP_DIR);

/** Что происходит в тестовом каталоге: профиль окна, репозиторий проекта, фейковые CLI. */
export interface Sandbox {
  root: string;
  profile: string;
  repo: string;
  git: (...args: string[]) => string;
  /** Промпты, с которыми окно вызывало фейковый claude. */
  calls: () => { args: string[]; prompt: string; compactWindow?: string }[];
  cleanup: () => void;
}

export function makeSandbox(o: { tmpRoot?: string; delayMs?: number; settings?: Record<string, unknown> } = {}): Sandbox {
  // realpath: на macOS os.tmpdir() — симлинк, а git и окно отдают уже настоящий путь.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(o.tmpRoot ?? os.tmpdir(), 'pf-e2e-')));
  const profile = path.join(root, 'profile');
  const repo = path.join(root, 'demo');
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'calls.jsonl');
  fs.mkdirSync(profile);
  fs.mkdirSync(repo);
  fs.mkdirSync(bin);

  // Сценарий фейка — рядом с тестами. Через sh, потому что путь к node может содержать пробелы, а shebang их не умеет.
  const claude = path.join(bin, 'claude');
  fs.writeFileSync(
    claude,
    `#!/bin/sh\nFAKE_CLAUDE_DELAY_MS="${o.delayMs ?? 0}" FAKE_CLAUDE_LOG="${log}" exec "${process.execPath}" "${path.join(HERE, 'fake-claude.mjs')}" "$@"\n`,
    {
      mode: 0o755,
    },
  );
  // Пути заданы явно: окружение ядра берётся из login shell, и без них запустился бы настоящий claude разработчика.
  fs.writeFileSync(
    path.join(profile, 'settings.json'),
    JSON.stringify({
      onboarded: true,
      authPrompted: true,
      toolPaths: { claude, openspec: path.join(ROOT, 'node_modules/.bin/openspec') },
      agents: { planner: 'claude', executor: 'claude', reviewer: 'claude' },
      ...o.settings,
    }),
  );

  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'e2e@example.test');
  git('config', 'user.name', 'E2E');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src/math.js'), 'export const add = (a, b) => a + b;\n');
  fs.writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({ name: 'demo', type: 'module', scripts: { test: 'node --version' } }, null, 2),
  );
  git('add', '-A');
  git('commit', '-qm', 'Начало');

  return {
    root,
    profile,
    repo,
    git,
    calls: () =>
      fs.existsSync(log)
        ? fs
            .readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l) as { args: string[]; prompt: string })
            // Фоновый запрос названия чата — не ход чата: тесты смотрят на ходы.
            .filter((c) => !/^Придумай короткое название для чата/.test(c.prompt ?? ''))
        : [],
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

/** Окно приложения и ошибки страницы: необработанное исключение — повод уронить тест, даже если сценарий дошёл до конца. */
export interface Launched {
  app: ElectronApplication;
  page: Page;
  errors: string[];
}

export async function launch(box: Sandbox, env: Record<string, string> = {}, appDir = APP_DIR): Promise<Launched> {
  const app = await electron.launch({
    cwd: appDir,
    // В контейнере CI нет прав на песочницу Chromium.
    // «.», а не путь к файлу: от каталога приложения окно ищет промпты ядра, как и при обычном запуске.
    // На Linux-раннере нет системного хранилища ключей (libsecret): basic + PURPLEFLOW_E2E_PLAIN_STORAGE дают safeStorage
    // встроенный ключ, иначе ключ и токен не сохранить.
    args: [...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : []), '.'],
    env: {
      ...process.env,
      PURPLEFLOW_USER_DATA: box.profile,
      // Без звука и с видимым окном (PURPLEFLOW_E2E_SHOW=1): прогон тестов не пищит.
      PURPLEFLOW_MUTE: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      // Окно не всплывает и не забирает фокус, пока идут тесты. Посмотреть глазами: PURPLEFLOW_E2E_SHOW=1.
      ...(process.env.PURPLEFLOW_E2E_SHOW ? {} : { PURPLEFLOW_HIDDEN: '1' }),
      // Браузер агента чата (Playwright) в e2e не запускаем: фейковому claude он не нужен.
      PURPLEFLOW_CHAT_BROWSER: 'off',
      PURPLEFLOW_E2E_PLAIN_STORAGE: '1',
      // Сокеты Playwright CLI — в песочнице: иначе сессии тестов делят папку с настоящим приложением на этой машине
      // (pw-<пользователь>/cli во временной папке), и прогон браузерных тестов оставлял агента в приложении без браузера.
      PWTEST_SOCKETS_DIR: path.join(box.root, 's'),
      ...env,
    } as Record<string, string>,
  });
  // Системный диалог выбора папки автоматизировать нельзя — на его месте сразу ответ.
  await app.evaluate(({ dialog }, repo) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [repo] })) as typeof dialog.showOpenDialog;
  }, box.repo);
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.waitForLoadState('domcontentloaded');
  return { app, page, errors };
}

/**
 * «Указать элемент»: клик по странице в точке x, y от её угла, когда скрипт выбора уже подключён (подсказка появляется
 * раньше). Мышь — прямо в страницу: слой webview обрезан скруглёнными углами, и на Linux мгновенный клик мышью окна
 * (page.mouse) достаётся окну, а не странице. Клик в темпе человека доходит.
 */
export async function pickInPage(view: Locator, x: number, y: number) {
  await expect.poll(() => view.evaluate((w: Electron.WebviewTag) => w.executeJavaScript('Boolean(window.__pfPick)'))).toBe(true);
  await view.evaluate(
    async (w: Electron.WebviewTag, p) => {
      w.sendInputEvent({ type: 'mouseMove', ...p });
      await new Promise((r) => setTimeout(r, 50));
      w.sendInputEvent({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 });
      w.sendInputEvent({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 });
    },
    { x, y },
  );
}

/** Закрыть окно и дождаться выхода: следующий запуск на том же профиле иначе упрётся в блокировку одного экземпляра. */
export async function quit(l: Launched) {
  await l.app.close();
}

/** С экрана «Проекты»: мастер «Новый проект» → папка песочницы (диалог подменён) → «Настроить вручную» — экран проекта. */
export async function openRepoProject(page: Page) {
  // «Проекты» в панели при недавних проектах открывает меню — там «Новый проект» пунктом меню.
  const item = page.getByRole('menuitem', { name: 'Новый проект' });
  if (await item.isVisible()) await item.click();
  else await page.getByRole('button', { name: 'Новый проект', exact: true }).first().click();
  await page.getByRole('button', { name: 'Выбрать папку…' }).click();
  await page.getByRole('button', { name: 'Настроить вручную' }).click();
}

/** Выбор проекта в новой задаче: «Новый проект» → мастер → папка (диалог подменён) → подключение → снова задача. */
export async function connectProjectForTask(page: Page) {
  await page.getByRole('button', { name: /Выберите проект/ }).click();
  await page.getByRole('menuitem', { name: /Новый проект/ }).click();
  await page.getByRole('button', { name: 'Выбрать папку…' }).click();
  await page.getByRole('button', { name: /Быстрое подключение|Подключить и создать задачу/ }).click();
}

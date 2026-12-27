import fs from 'node:fs';
import path from 'node:path';
import { TomlError } from 'smol-toml';
import { note } from '../../../core/notes.js';
import { commandExists, homeDir } from '../../../core/os.js';
import { ensureAssistantCli } from '../../../core/applications.js';
import { hasWindowsUserEnvVar, removeFromAllShellRcs, removeWindowsUserEnvVars } from '../../../core/shellRc.js';
import { replaceToml, readToml, writeTomlField, removeTomlField } from '../../../core/toml.js';
import { backupFile } from '../../../core/backup.js';
import { isDryRun } from '../../../core/runtime.js';
import { codexMcp, type Servers } from '../../../core/mcp.js';
import type { SetupContext, Target } from '../../../core/types.js';

export function codexConfigPath(): string {
  const codexHome = process.env.CODEX_HOME?.trim();
  return path.join(codexHome ? path.resolve(codexHome) : path.join(homeDir(), '.codex'), 'config.toml');
}

interface CodexConfig {
  mcp_servers?: Servers;
  model?: string;
  model_provider?: string;
  profile?: string;
  profiles?: Record<string, Record<string, unknown>>;
  forced_login_method?: string;
  model_providers?: Record<string, unknown>;
}

export async function prepareCodexCore(): Promise<void> {
  const config = readToml<CodexConfig>(codexConfigPath());
  if (config?.forced_login_method === 'chatgpt')
    note('В Codex был принудительно выбран вход через ChatGPT — ограничение снято, иначе ключ PurpleSchool не работает.');
  if (config?.profile) {
    note(
      `Активен профиль Codex «${config.profile}». Модель и провайдер будут заданы и в этом профиле, чтобы он не перекрывал настройки PurpleSchool.`,
    );
  }
}

export function applyCodexCore(ctx: SetupContext): string[] {
  const configPath = codexConfigPath();
  const config = readToml<CodexConfig>(configPath);

  // Ключ пишем в сам config.toml, а не в переменную окружения. С env_key Codex требует
  // OPENAI_API_KEY в окружении процесса, а его нет в терминале, открытом до настройки, и в
  // редакторе, запущенном из Dock/меню «Пуск» (неделя 02–15.11.2026: `7797dcd3`, `b75e5dda`,
  // `b2f1f9cc` — «Missing environment variable: OPENAI_API_KEY»). experimental_bearer_token
  // проверен на Codex 0.167.2: ключ уходит в Authorization без переменной. env_key рядом
  // оставлять нельзя — с ним Codex снова требует переменную, поэтому таблица провайдера
  // перезаписывается целиком.
  writeTomlField(configPath, ['model_providers', 'purpleschool'], {
    name: 'PurpleSchool OpenAI Proxy',
    base_url: `${ctx.baseUrl}/v1`,
    experimental_bearer_token: ctx.apiKey,
    wire_api: 'responses',
    supports_websockets: false,
  });
  writeTomlField(configPath, ['model_provider'], 'purpleschool');
  if (ctx.model) writeTomlField(configPath, ['model'], ctx.model);
  if (config?.profile) {
    writeTomlField(configPath, ['profiles', config.profile, 'model_provider'], 'purpleschool');
    if (ctx.model) writeTomlField(configPath, ['profiles', config.profile, 'model'], ctx.model);
  }
  if (config?.forced_login_method === 'chatgpt') removeTomlField(configPath, ['forced_login_method']);
  const mcp = codexMcp.apply(configPath, ctx.apiKey);
  return [
    `Провайдер PurpleSchool и модель ${ctx.model ?? 'из существующих настроек'} записаны в ${configPath}.`,
    'Конфигурация общая для Codex CLI и расширений Codex во всех редакторах. Комментарии TOML не сохраняются; оригинал есть в резервной копии.',
    'Ключ записан в этот же файл, переменная OPENAI_API_KEY не нужна: Codex заработает и в текущем терминале, и в редакторе, открытом из Dock или меню «Пуск».',
    mcp,
  ];
}

// Клиенты, которым нужна переменная OPENAI_API_KEY. Задаётся в index.ts, чтобы не было циклического импорта.
let keyConsumers: readonly Target[] = [];
export function setOpenaiKeyConsumers(targets: readonly Target[]): void {
  keyConsumers = targets;
}

async function keyStillUsed(ctx: SetupContext): Promise<boolean> {
  for (const target of keyConsumers) {
    if (ctx.dryRun && ctx.removedTargetIds?.includes(target.id)) continue;
    try {
      if (await target.isConfigured?.()) return true;
    } catch {
      return true;
    } // Нечитаемая настройка не доказывает, что ключ не нужен.
  }
  return false;
}

function configFiles() {
  const main = codexConfigPath();
  const dir = path.dirname(main);
  const files = [main];
  const errors: string[] = [];
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name.endsWith('.config.toml')) files.push(path.join(dir, name));
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      errors.push(`Не удалось перечислить профили Codex в ${dir}. Проверьте права доступа.`);
  }
  return { files, errors };
}

function readConfig(file: string): CodexConfig | undefined {
  try {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return undefined;
    return readToml<CodexConfig>(file);
  } catch (error) {
    // Ошибка парсера может содержать строку с ключом.
    if (error instanceof TomlError)
      throw new Error(`Не удалось разобрать ${file}. Проверьте синтаксис TOML в строке ${error.line}.`, { cause: error });
    throw new Error(`Не удалось прочитать файл Codex ${file}. Проверьте путь и права доступа.`, { cause: error });
  }
}

function hasProxy(config: CodexConfig): boolean {
  return (
    config.model_provider === 'purpleschool' ||
    config.model_providers?.purpleschool !== undefined ||
    Object.values(config.profiles ?? {}).some((profile) => profile.model_provider === 'purpleschool') ||
    codexMcp.owns(config.mcp_servers)
  );
}

function disconnect(file: string, config: CodexConfig, notes: string[]): void {
  delete config.model_providers?.purpleschool;
  if (codexMcp.owns(config.mcp_servers)) delete config.mcp_servers?.purpleschool;
  for (const settings of [config, ...Object.values(config.profiles ?? {})]) {
    if (settings.model_provider !== 'purpleschool') continue;
    delete settings.model_provider;
  }
  if (isDryRun()) return;
  try {
    backupFile(file);
  } catch {
    notes.push(`Резервная копия ${file} не создана. Проверьте права на каталог резервных копий.`);
  }
  try {
    replaceToml(file, config);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new Error(`Не удалось записать ${file}${code ? ` (${code})` : ''}. Проверьте права на запись в файл и его каталог.`, {
      cause: error,
    });
  }
  const saved = readConfig(file);
  if (!saved) throw new Error(`После записи не найден файл настроек Codex ${file}.`);
  if (hasProxy(saved)) throw new Error(`В ${file} остались настройки PurpleSchool. Проверьте, не перезаписывает ли их другое приложение.`);
}

function inspectCodex() {
  let configured = false;
  const { files, errors } = configFiles();
  for (const file of files) {
    try {
      const config = readConfig(file);
      if (config && hasProxy(config)) configured = true;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : `Не удалось проверить ${file}.`);
    }
  }
  return { configured, error: errors.length ? errors.join(' ') : undefined };
}

export const openaiCodexCli: Target = {
  id: 'openai-codex-cli',
  title: 'Codex CLI (терминал)',
  hint: 'будет установлен автоматически, если отсутствует',
  detect: () => commandExists('codex'),
  ensureAvailable: (dryRun) => ensureAssistantCli('codex', dryRun),
  preflight: prepareCodexCore,
  async apply(ctx) {
    return { notes: [...applyCodexCore(ctx), 'Выполни codex в папке проекта.'] };
  },
  inspect: inspectCodex,
  isConfigured: () => inspectCodex().configured,
  async remove(ctx) {
    const notes: string[] = [];
    const { files, errors } = configFiles();
    let legacyEnvKey = false;
    const tokens = new Set<string>();
    for (const file of files) {
      try {
        const config = readConfig(file);
        if (!config || !hasProxy(config)) continue;
        const provider = config.model_providers?.purpleschool;
        if (provider && typeof provider === 'object') {
          const token = 'experimental_bearer_token' in provider ? provider.experimental_bearer_token : undefined;
          if (typeof token === 'string' && token) tokens.add(token);
          else if ('env_key' in provider && provider.env_key === 'OPENAI_API_KEY') legacyEnvKey = true;
        }
        disconnect(file, config, notes);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : `Не удалось обработать ${file}.`);
      }
    }
    if (errors.length) {
      throw new Error(
        ['Не удалось полностью отключить Codex.', ...errors, ...notes, 'OPENAI_API_KEY сохранён до исправления ошибок конфигурации.'].join(
          ' ',
        ),
      );
    }
    // До 0.8.1 ключ Codex лежал в OPENAI_API_KEY.
    if (!(await keyStillUsed(ctx))) {
      if (ctx.platform === 'win32') {
        try {
          if (tokens.size) removeWindowsUserEnvVars(['OPENAI_API_KEY'], tokens);
          else if (legacyEnvKey && hasWindowsUserEnvVar('OPENAI_API_KEY'))
            notes.push(
              'В переменных окружения Windows осталась переменная OPENAI_API_KEY. Установщик сохранил её, чтобы не затронуть ваш личный ключ. Если она использовалась только для PurpleSchool, удалите её вручную.',
            );
        } catch {
          notes.push('Не удалось проверить или удалить OPENAI_API_KEY в реестре Windows. Проверьте права доступа.');
        }
      } else notes.push(...removeFromAllShellRcs(['OPENAI_API_KEY']));
    }
    return { notes };
  },
};

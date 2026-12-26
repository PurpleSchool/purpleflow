import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir, linuxConfigHome, platform, windowsSystemTool } from './os.js';
import { RC_BLOCK_START, RC_BLOCK_END } from '../constants.js';
import { backupFile } from './backup.js';
import { isDryRun } from './runtime.js';

type EnvVarSet = Record<string, string>;

interface ShellRc {
  file: string;
  syntax: 'posix' | 'fish';
}

function detectShellRc(): ShellRc {
  const shell = process.env.SHELL ?? '';
  if (shell.includes('fish')) {
    return { file: path.join(linuxConfigHome(), 'fish', 'config.fish'), syntax: 'fish' };
  }
  if (shell.includes('zsh')) {
    return { file: path.join(process.env.ZDOTDIR || homeDir(), '.zshrc'), syntax: 'posix' };
  }
  if (shell.includes('bash')) {
    // macOS Terminal.app starts a login shell, which reads .bash_profile, not .bashrc.
    const file = platform() === 'darwin' ? path.join(homeDir(), '.bash_profile') : path.join(homeDir(), '.bashrc');
    return { file, syntax: 'posix' };
  }
  return { file: path.join(homeDir(), '.profile'), syntax: 'posix' };
}

function renderBlock(vars: EnvVarSet, syntax: ShellRc['syntax']): string {
  const lines = Object.entries(vars).map(([key, value]) => {
    const escaped = value.replace(syntax === 'fish' ? /[\\"$]/g : /[\\"$`]/g, (character) => `\\${character}`);
    return syntax === 'fish' ? `set -gx ${key} "${escaped}"` : `export ${key}="${escaped}"`;
  });
  return [RC_BLOCK_START, ...lines, RC_BLOCK_END].join('\n');
}

function findBlock(content: string) {
  const markers = [...content.matchAll(new RegExp(`^${RC_BLOCK_START}$|^${RC_BLOCK_END}$`, 'gm'))];
  if (!markers.length) return undefined;
  const [start, end] = markers;
  if (markers.length !== 2 || start?.[0] !== RC_BLOCK_START || end?.[0] !== RC_BLOCK_END) return null;
  const from = start.index;
  const to = end.index + RC_BLOCK_END.length;
  return { from, to, text: content.slice(from, to) };
}

function replaceBlock(content: string, block: { from: number; to: number }, replacement: string) {
  const tail = content.slice(block.to);
  return content.slice(0, block.from) + replacement + (replacement ? tail : tail.replace(/^\r?\n/, ''));
}

/** Reads back the KEY="value" (or fish `set -gx KEY "value"`) pairs from an already-matched block. */
function parseBlockVars(blockText: string, syntax: ShellRc['syntax']): EnvVarSet {
  const lineRe = syntax === 'fish' ? /^set -gx (\w+) "(.*)"$/ : /^export (\w+)="(.*)"$/;
  const result: EnvVarSet = {};
  for (const line of blockText.split(/\r?\n/)) {
    const m = line.match(lineRe);
    if (m) result[m[1]!] = m[2]!.replace(syntax === 'fish' ? /\\([\\"$])/g : /\\([\\"$`])/g, '$1');
  }
  return result;
}

/**
 * Inserts or updates vars in the single shared marked block in the user's shell rc file,
 * merging with whatever other targets/providers already put there (e.g. Claude Code CLI and
 * OpenAI Codex CLI share one block with different keys) — leaving the rest of the file, and
 * any keys this call doesn't mention, untouched. Safe to call repeatedly (idempotent).
 */
export function upsertShellEnvVars(vars: EnvVarSet): { file: string; created: boolean } {
  const { file, syntax } = detectShellRc();
  const exists = fs.existsSync(file);
  const original = exists ? fs.readFileSync(file, 'utf8') : '';

  const existingMatch = findBlock(original);
  if (existingMatch === null) throw new Error(`Повреждены границы блока PurpleSchool в ${file}.`);
  const merged = { ...(existingMatch ? parseBlockVars(existingMatch.text, syntax) : {}), ...vars };

  if (isDryRun()) return { file, created: !exists };

  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (exists) backupFile(file);

  const block = renderBlock(merged, syntax);
  const next = existingMatch
    ? replaceBlock(original, existingMatch, block)
    : `${original}${original.length > 0 ? (original.endsWith('\n') ? '\n' : '\n\n') : ''}${block}\n`;

  fs.writeFileSync(file, next, 'utf8');
  return { file, created: !exists };
}

/** Persists user-scoped env vars on native Windows via `setx`, picked up by newly opened terminals. */
export function setWindowsUserEnvVars(vars: EnvVarSet): void {
  if (isDryRun()) return;
  for (const [key, value] of Object.entries(vars)) {
    try {
      execFileSync(windowsSystemTool('setx'), [key, value], { stdio: 'ignore' });
    } catch {
      // setx missing or blocked — write the same HKCU\Environment value directly. Unlike setx this
      // doesn't broadcast the change, so it may only apply after re-login, but it still persists.
      execFileSync(windowsSystemTool('reg'), ['add', 'HKCU\\Environment', '/v', key, '/t', 'REG_SZ', '/d', value, '/f'], {
        stdio: 'ignore',
      });
    }
  }
}

/** True if the shared marker block currently defines this specific key — used to default-select targets for uninstall. */
export function hasShellEnvVar(key: string): boolean {
  return readShellEnvVar(key) !== undefined;
}

type RcRead = { status: 'missing' } | { status: 'not_file' } | { status: 'unreadable'; error: string } | { status: 'ok'; content: string };

function readRc(file: string): RcRead {
  const unreadable = { status: 'unreadable', error: `Не удалось прочитать ${file}. Проверьте путь и права доступа.` } as const;
  try {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return { status: 'missing' };
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { status: 'not_file' };
    if (!(stat.mode & 0o444)) return unreadable;
    return { status: 'ok', content: fs.readFileSync(file, 'utf8') };
  } catch {
    return unreadable;
  }
}

/** Read only our managed block; never evaluate shell expressions. */
export function readShellEnvVar(key: string): string | undefined {
  const { file, syntax } = detectShellRc();
  const rc = readRc(file);
  if (rc.status !== 'ok') return undefined;
  const match = findBlock(rc.content);
  return match ? parseBlockVars(match.text, syntax)[key] : undefined;
}

/**
 * Strips only the given keys from the shared marker block, leaving any other provider's keys
 * (and the rest of the file) untouched. Removes the whole block only once it's left empty.
 * No-op if the block, or none of the given keys within it, are present.
 */
export function removeShellEnvVars(keys: string[]) {
  return removeFromRc(detectShellRc(), keys);
}

export function removeFromAllShellRcs(keys: string[]): string[] {
  const home = homeDir();
  const files = new Set([
    ...['.bashrc', '.profile', '.bash_profile', '.zshrc'].map((name) => path.join(home, name)),
    path.join(process.env.ZDOTDIR || home, '.zshrc'),
    path.join(home, '.config/fish/config.fish'),
    path.join(linuxConfigHome(), 'fish/config.fish'),
  ]);
  const notes: string[] = [];
  for (const file of files) {
    const result = removeFromRc({ file, syntax: file.endsWith('.fish') ? 'fish' : 'posix' }, keys);
    if (result.warning) notes.push(result.warning);
  }
  return notes;
}

function removeFromRc({ file, syntax }: ShellRc, keys: string[]): { file: string; removed: boolean; warning?: string } {
  const rc = readRc(file);
  if (rc.status === 'missing') return { file, removed: false };
  if (rc.status === 'not_file') return { file, removed: false, warning: `Не удалось проверить ${file}. Нужен обычный файл.` };
  if (rc.status === 'unreadable') return { file, removed: false, warning: rc.error };
  const original = rc.content;
  const match = findBlock(original);
  if (match === null) return { file, removed: false, warning: `Повреждены границы блока PurpleSchool в ${file}. Файл не изменён.` };
  if (!match) return { file, removed: false };

  const assignment = syntax === 'fish' ? /^[ \t]*set[ \t]+-gx[ \t]+(\w+)[ \t]+/ : /^[ \t]*export[ \t]+(\w+)=/;
  const lines = match.text.split(/(?<=\n)/);
  const kept = lines.filter((line) => {
    const key = assignment.exec(line)?.[1];
    return !key || !keys.includes(key);
  });
  if (kept.length === lines.length) return { file, removed: false };

  if (isDryRun()) return { file, removed: true };

  try {
    if (!(fs.statSync(file).mode & 0o222)) throw new Error(`Файл ${file} доступен только для чтения.`);
    backupFile(file);

    const next = replaceBlock(original, match, kept.slice(1, -1).some((line) => line.trim()) ? kept.join('') : '');

    fs.writeFileSync(file, next, 'utf8');
    return { file, removed: true };
  } catch {
    return { file, removed: false, warning: `Не удалось убрать ${keys.join(', ')} из ${file}. Проверьте путь и права доступа.` };
  }
}

/** Checks whether a user-scoped env var is currently set on Windows (via the registry, not just the current process). */
export function hasWindowsUserEnvVar(key: string): boolean {
  return readWindowsUserEnvVar(key) !== undefined;
}

/** Parse reg query output without exposing credentials in command output or diagnostics. */
export function parseWindowsUserEnvVar(output: string, key: string): string | undefined {
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*(\S+)\s+REG_(?:SZ|EXPAND_SZ)(?:[ \t]+(.*))?$/);
    if (match?.[1]?.toLowerCase() === key.toLowerCase()) return match[2] ?? '';
  }
  return undefined;
}

export function readWindowsUserEnvVar(key: string): string | undefined {
  try {
    const output = execFileSync(windowsSystemTool('reg'), ['query', 'HKCU\\Environment', '/v', key], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parseWindowsUserEnvVar(output, key);
  } catch {
    return undefined;
  }
}

// reg query /v и reg delete возвращают код 1 и при отсутствии значения, и при отказе в доступе.
// Запрос всего раздела позволяет проверить отсутствие без разбора локализованных ошибок.
function queryEnvironment(): string {
  return execFileSync(windowsSystemTool('reg'), ['query', 'HKCU\\Environment'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

export function removeWindowsUserEnvVars(keys: string[], allowedValues?: ReadonlySet<string>): void {
  if (isDryRun()) return;
  for (const key of keys) {
    const value = parseWindowsUserEnvVar(queryEnvironment(), key);
    if (value === undefined || (allowedValues && !allowedValues.has(value))) continue;
    try {
      execFileSync(windowsSystemTool('reg'), ['delete', 'HKCU\\Environment', '/v', key, '/f'], { stdio: 'ignore' });
    } catch (error) {
      if (parseWindowsUserEnvVar(queryEnvironment(), key) !== undefined) {
        throw new Error(`Не удалось удалить ${key} из реестра Windows.`, { cause: error });
      }
    }
  }
}

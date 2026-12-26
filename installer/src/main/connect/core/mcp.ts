// MCP PurpleSchool (картинки, позже видео и озвучка) — тот же ключ и баланс, что у прокси для кода.
// Каждый клиент хранит MCP-серверы по-своему; здесь запись и удаление нашего сервера для каждого формата.
// Ключ пишем прямо в конфиг, а не ссылкой на переменную: приложения, открытые из Dock или меню «Пуск»,
// не видят переменных из ~/.zshrc (та же причина, по которой ключ Codex и OpenCode лежит в их конфигах).
import path from 'node:path';
import { readJsonc, writeJsoncField, removeJsoncField } from './jsonc.js';
import { writeTomlField } from './toml.js';
import { linuxConfigHome } from './os.js';
import { MCP_NAME, MCP_URL } from '../constants.js';

const bearer = (apiKey: string) => `Bearer ${apiKey}`;

export type Servers = Record<string, { url?: string; httpUrl?: string } | undefined>;

/** Сервер с нашим именем и нашим адресом: чужой сервер с тем же именем не трогаем. */
function ours(servers: Servers | undefined): boolean {
  const s = servers?.[MCP_NAME];
  return Boolean(s) && (s!.url === MCP_URL || s!.httpUrl === MCP_URL);
}

/** Claude Code: ~/.claude.json → mcpServers (то же, что `claude mcp add --scope user`). Читают CLI и расширения в редакторах. */
export const claudeMcp = {
  apply(file: string, apiKey: string): string {
    writeJsoncField(file, ['mcpServers', MCP_NAME], { type: 'http', url: MCP_URL, headers: { Authorization: bearer(apiKey) } });
    return `MCP PurpleSchool подключён к Claude Code (${file}): проверьте командой /mcp — должно быть «purpleschool · connected».`;
  },
  remove(file: string): void {
    if (ours(readJsonc<{ mcpServers?: Servers }>(file)?.mcpServers)) removeJsoncField(file, ['mcpServers', MCP_NAME]);
  },
};

/** Codex: config.toml → [mcp_servers.purpleschool], общий для CLI и расширений. */
export const codexMcp = {
  apply(file: string, apiKey: string): string {
    writeTomlField(file, ['mcp_servers', MCP_NAME], { url: MCP_URL, http_headers: { Authorization: bearer(apiKey) } });
    return `MCP PurpleSchool подключён к Codex (${file}): проверьте командой /mcp.`;
  },
  owns: ours,
};

/** OpenCode: opencode.json → mcp.purpleschool (type remote). */
export const openCodeMcp = {
  apply(file: string, apiKey: string): string {
    writeJsoncField(file, ['mcp', MCP_NAME], { type: 'remote', url: MCP_URL, headers: { Authorization: bearer(apiKey) }, enabled: true });
    return 'MCP PurpleSchool подключён к OpenCode.';
  },
  remove(file: string): void {
    if (ours(readJsonc<{ mcp?: Servers }>(file)?.mcp)) removeJsoncField(file, ['mcp', MCP_NAME]);
  },
};

/** Qwen Code (как Gemini CLI): settings.json → mcpServers.purpleschool с httpUrl — streamable HTTP. */
export const qwenMcp = {
  apply(file: string, apiKey: string): string {
    writeJsoncField(file, ['mcpServers', MCP_NAME], { httpUrl: MCP_URL, headers: { Authorization: bearer(apiKey) } });
    return 'MCP PurpleSchool подключён к Qwen Code: проверьте командой /mcp.';
  },
  remove(file: string): void {
    if (ours(readJsonc<{ mcpServers?: Servers }>(file)?.mcpServers)) removeJsoncField(file, ['mcpServers', MCP_NAME]);
  },
};

/** Глобальный crush.json рядом с crushrc: MCP-серверы Crush задаются в нём. */
export function crushJsonPath(): string {
  return path.join(linuxConfigHome(), 'crush', 'crush.json');
}

/** Crush: crush.json → mcp.purpleschool (type http). */
export const crushMcp = {
  apply(file: string, apiKey: string): string {
    writeJsoncField(file, ['mcp', MCP_NAME], { type: 'http', url: MCP_URL, headers: { Authorization: bearer(apiKey) } });
    return `MCP PurpleSchool подключён к Crush (${file}).`;
  },
  remove(file: string): void {
    if (ours(readJsonc<{ mcp?: Servers }>(file)?.mcp)) removeJsoncField(file, ['mcp', MCP_NAME]);
  },
};

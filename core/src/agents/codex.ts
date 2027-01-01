import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../proc.js';
import {
  addUsage,
  c,
  cleanEnv,
  clip,
  crlf,
  defined,
  emptyUsage,
  explainFailure,
  cut,
  plainOutput,
  requestTooLarge,
  stripAnsi,
  stripCodexHints,
  type AgentResult,
  type AgentRunOptions,
  type AgentStep,
  type McpTool,
  MEDIA_KEY_ENV,
  MEDIA_MCP_NAME,
  MEDIA_TOOLS,
} from './common.js';
import { toolName } from './tools.js';
import type { ChatTodo } from '../types.js';

export interface CodexOptions extends AgentRunOptions {
  /** danger-full-access — визуальной проверке: браузер, кэш npm и скриншоты вне рабочей копии. */
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access';
  /** JSON Schema финального ответа (--output-schema). */
  outputSchema?: object;
  /** Сохранить сессию (без --ephemeral), чтобы продолжить её в следующем ходе чата. */
  persist?: boolean;
  /** Продолжить сохранённую сессию: codex exec resume <id>. */
  resumeThread?: string;
  /** MCP-инструменты, которые можно вызывать без подтверждения (codex exec отказывает в остальных без readOnlyHint). */
  mcpApprove?: McpTool[];
}

const KEY_ENV = 'PURPLEFLOW_OPENAI_API_KEY';
const MCP_NAME = /^[A-Za-z0-9_-]+$/;

export function codexProxyBase(p: NonNullable<AgentRunOptions['proxy']>): string {
  if (p.codexBaseUrl?.trim()) return p.codexBaseUrl.trim();
  const b = p.baseUrl.replace(/\/+$/, '');
  return /\/v\d+$/.test(b) ? b : `${b}/v1`;
}

/**
 * codex exec --json; промпт читается из stdin ("-").
 * Прокси подключаем отдельным провайдером через -c, не трогая ~/.codex/config.toml.
 */
export function codexArgs(
  o: Pick<
    CodexOptions,
    | 'cwd'
    | 'model'
    | 'effort'
    | 'sandbox'
    | 'proxy'
    | 'images'
    | 'userConfig'
    | 'persist'
    | 'resumeThread'
    | 'mcpApprove'
    | 'media'
    | 'mcp'
    | 'addDirs'
    | 'noProjectDocs'
    | 'compactAt'
  >,
  extra: { schemaFile?: string; lastFile: string },
): string[] {
  // У resume нет -C и -s: папка — рабочая папка процесса, песочница — через -c.
  const args = o.resumeThread
    ? ['exec', 'resume', '--json', '--skip-git-repo-check', '-c', `sandbox_mode="${o.sandbox}"`]
    : ['exec', '--json', ...(o.persist ? [] : ['--ephemeral']), '--skip-git-repo-check', '--color', 'never', '-C', o.cwd, '-s', o.sandbox];
  if (o.proxy?.baseUrl) {
    // С настройками пользователя его config.toml (MCP и прочее) остаётся, провайдер переопределяется поверх через -c.
    if (!o.userConfig) args.push('--ignore-user-config');
    args.push(
      '-c',
      'model_provider=purpleflow',
      '-c',
      'model_providers.purpleflow.name=purpleflow',
      '-c',
      `model_providers.purpleflow.base_url=${codexProxyBase(o.proxy)}`,
      '-c',
      `model_providers.purpleflow.env_key=${KEY_ENV}`,
      '-c',
      'model_providers.purpleflow.wire_api=responses',
      // Прокси PurpleSchool не поддерживает WebSocket-транспорт Responses API.
      '-c',
      'model_providers.purpleflow.supports_websockets=false',
    );
  }
  // Исполнителю и планировщику на codex нужна сеть (зависимости, openspec) — в песочнице workspace-write она выключена по умолчанию.
  if (o.sandbox === 'workspace-write') args.push('-c', 'sandbox_workspace_write.network_access=true');
  // Другие папки (репозитории проекта, папки чата) — записываемые наравне с рабочей; через -c, потому что у resume нет --add-dir.
  if (o.sandbox === 'workspace-write' && o.addDirs?.length)
    args.push('-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(o.addDirs)}`);
  // Порог авто-сжатия в токенах: работает и при resume (через -c).
  if (o.compactAt) args.push('-c', `model_auto_compact_token_limit=${Math.round(o.compactAt)}`);
  if (o.model) args.push('-m', o.model);
  if (o.effort) args.push('-c', `model_reasoning_effort="${o.effort}"`);
  // AGENTS.md проекта — не в контекст (сессия дизайна).
  if (o.noProjectDocs) args.push('-c', 'project_doc_max_bytes=0');
  // MCP PurpleSchool (картинки): ключ — из окружения, его инструменты платные только по просьбе человека — вызывать без подтверждения.
  if (o.media?.url) {
    args.push(
      '-c',
      `mcp_servers.${MEDIA_MCP_NAME}.url=${JSON.stringify(o.media.url)}`,
      '-c',
      `mcp_servers.${MEDIA_MCP_NAME}.bearer_token_env_var="${MEDIA_KEY_ENV}"`,
    );
    for (const tool of MEDIA_TOOLS) args.push('-c', `mcp_servers.${MEDIA_MCP_NAME}.tools.${tool}.approval_mode="approve"`);
  }
  for (const m of o.mcp ?? []) {
    if (!MCP_NAME.test(m.name)) continue;
    args.push('-c', `mcp_servers.${m.name}.url=${JSON.stringify(m.url)}`);
    for (const tool of m.tools) if (MCP_NAME.test(tool)) args.push('-c', `mcp_servers.${m.name}.tools.${tool}.approval_mode="approve"`);
  }
  // Имя — ключ TOML без кавычек: пропускаем только безопасные.
  for (const t of o.mcpApprove ?? [])
    if (MCP_NAME.test(t.server) && MCP_NAME.test(t.tool))
      args.push('-c', `mcp_servers.${t.server}.tools.${t.tool}.approval_mode="approve"`);
  if (extra.schemaFile) args.push('--output-schema', extra.schemaFile);
  // --image=… по одному: иначе многозначный -i проглотит завершающий «-» (промпт из stdin).
  for (const img of o.images ?? []) args.push(`--image=${img}`);
  args.push('-o', extra.lastFile);
  if (o.resumeThread) args.push(o.resumeThread);
  args.push('-');
  return args;
}

const firstLine = (v: unknown, max = 160) =>
  cut(
    String(v ?? '')
      .trim()
      .split('\n')[0],
    max,
  );

/** Текст результата MCP-вызова codex: content — блоки, как в MCP. */
function mcpResultText(r: unknown): string {
  const content = (r as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b && typeof b === 'object' && 'text' in b ? String((b as { text: unknown }).text) : '')).join('\n');
}

function codexNotice(message: string): string | undefined {
  const plain = stripAnsi(message);
  const cleaned = stripCodexHints(plain);
  if (!cleaned) return;
  return requestTooLarge('codex', cleaned)?.error ?? `codex: ${cleaned === plain ? message : cleaned}`;
}

/**
 * Шаги чата по элементу codex exec --json. Вызов приходит в started и ещё раз в completed —
 * чат обновляет его по id, итог (tool_result) — только в completed.
 */
export function codexItemSteps(item: Record<string, unknown>, done: boolean): AgentStep[] {
  const id = typeof item.id === 'string' ? item.id : undefined;
  const failed = item.status === 'failed' || item.status === 'declined';
  const result = (ok: boolean, output?: string): AgentStep[] =>
    done && id ? [defined({ kind: 'tool_result', id, ok, output: output ? plainOutput(output) || undefined : undefined })] : [];
  switch (item.type) {
    case 'agent_message':
      return done && String(item.text ?? '').trim() ? [{ kind: 'text', text: String(item.text).trim() }] : [];
    case 'reasoning':
      return done && String(item.text ?? '').trim() ? [{ kind: 'thinking', text: String(item.text).trim() }] : [];
    case 'command_execution': {
      const cmd = String(item.command ?? '').trim();
      // Без id итог не к чему привязать, а сам вызов уже пришёл в started.
      if (done && !id) return [];
      const tool = defined({
        kind: 'tool' as const,
        id,
        text: `shell ${firstLine(cmd)}`,
        detail: cmd.includes('\n') || cmd.length > 160 ? cmd : undefined,
      });
      const code = typeof item.exit_code === 'number' ? item.exit_code : 0;
      return [tool, ...result(code === 0 && !failed, String(item.aggregated_output ?? ''))];
    }
    case 'file_change': {
      if (!done) return [];
      const ch = (item.changes as { path: string }[] | undefined) ?? [];
      return [defined({ kind: 'tool', id, text: `правка ${ch.map((x) => x.path).join(', ')}` }), ...result(!failed)];
    }
    case 'mcp_tool_call': {
      const args = (item.arguments ?? {}) as Record<string, unknown>;
      const main = Object.values(args).find((v) => typeof v === 'string' && v.trim());
      const text = `${toolName(`mcp__${String(item.server ?? '?')}__${String(item.tool ?? '?')}`)}${main ? ` ${firstLine(main)}` : ''}`;
      const detail = Object.keys(args).length ? cut(JSON.stringify(args, null, 2), 3000) : undefined;
      const err = (item.error as { message?: string } | null | undefined)?.message;
      const res = result(!err && !failed, err ?? mcpResultText(item.result));
      // codex exec не может спросить человека и отказывает: «MCP tool call requires approval, but approval policy is never».
      if (err && /requires approval/i.test(err) && item.server && item.tool)
        for (const r of res) if (r.kind === 'tool_result') r.approval = { server: String(item.server), tool: String(item.tool) };
      return [defined({ kind: 'tool', id, text, detail }), ...res];
    }
    case 'web_search':
      return [defined({ kind: 'tool', id, text: `Поиск в сети ${firstLine(item.query)}`.trim() }), ...result(!failed)];
    case 'todo_list': {
      const items: ChatTodo[] = ((item.items as { text?: string; completed?: boolean }[] | undefined) ?? [])
        .filter((t) => t.text?.trim())
        .map((t) => ({ text: String(t.text).trim(), status: t.completed ? 'completed' : 'pending' }));
      // Первый незакрытый пункт — тот, над которым агент работает сейчас.
      const cur = items.find((t) => t.status === 'pending');
      if (cur && !done) cur.status = 'in_progress';
      return items.length ? [{ kind: 'todos', items }] : [];
    }
    case 'error': {
      const text = done && item.message ? codexNotice(String(item.message)) : undefined;
      return text ? [{ kind: 'notice', level: 'warn', text }] : [];
    }
  }
  return [];
}

export async function runCodex(o: CodexOptions): Promise<AgentResult> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-codex-'));
  const lastFile = path.join(tmp, 'last.txt');
  let schemaFile: string | undefined;
  if (o.outputSchema) {
    schemaFile = path.join(tmp, 'schema.json');
    fs.writeFileSync(schemaFile, JSON.stringify(o.outputSchema));
  }
  const env = cleanEnv(o.env);
  if (o.proxy?.baseUrl) env[KEY_ENV] = o.proxy.apiKey;
  if (o.media?.key) env[MEDIA_KEY_ENV] = o.media.key;

  let usage = emptyUsage();
  let lastMessage = '';
  const errors: string[] = [];
  const out = (s: string) => o.onOutput(crlf(s));
  const prompt = o.systemPrompt ? `${o.systemPrompt}\n\n---\n\n${o.prompt}` : o.prompt;

  const r = await run(o.bin, codexArgs(o, { schemaFile, lastFile }), {
    cwd: o.cwd,
    env,
    input: prompt,
    timeoutMs: o.timeoutMs,
    idleTimeoutMs: o.idleTimeoutMs,
    group: o.group,
    onStdoutLine: (line) => {
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(line);
      } catch {
        out(c.dim(line) + '\n');
        return;
      }
      const item = ev.item as Record<string, unknown> | undefined;
      switch (ev.type) {
        case 'thread.started':
          out(c.dim(`● codex · ${o.model || 'модель по умолчанию'} · ${o.sandbox}`) + '\n');
          if (typeof ev.thread_id === 'string') o.onSession?.(ev.thread_id);
          break;
        case 'item.started':
        case 'item.updated':
        case 'item.completed': {
          if (!item) break;
          const done = ev.type === 'item.completed';
          if (ev.type === 'item.started' && item.type === 'command_execution')
            out(c.violet('▸ ') + `shell ${c.dim(String(item.command ?? '').slice(0, 200))}` + '\n');
          if (done) {
            if (item.type === 'agent_message') {
              lastMessage = String(item.text ?? '');
              out(lastMessage.trim() + '\n');
            } else if (item.type === 'reasoning' && item.text) {
              out(c.dim(clip(String(item.text), 500)) + '\n');
            } else if (item.type === 'command_execution') {
              const o2 = String(item.aggregated_output ?? '');
              if (o2.trim()) out(((item.exit_code ?? 0) === 0 ? c.dim : c.coral)(clip(o2, 400)) + '\n');
            } else if (item.type === 'file_change') {
              const ch = (item.changes as { path: string }[] | undefined) ?? [];
              out(c.violet('▸ ') + `правка ${c.dim(ch.map((x) => x.path).join(', '))}` + '\n');
            } else if (item.type === 'mcp_tool_call') {
              out(c.violet('▸ ') + `${String(item.server ?? '')} · ${String(item.tool ?? '')}` + '\n');
            } else if (item.type === 'error') {
              errors.push(String(item.message ?? ''));
            }
          }
          for (const st of codexItemSteps(item, done)) o.onStep?.(st);
          break;
        }
        case 'turn.completed': {
          const u = (ev.usage ?? {}) as Record<string, number>;
          usage = addUsage(usage, {
            input: u.input_tokens ?? 0,
            output: (u.output_tokens ?? 0) + (u.reasoning_output_tokens ?? 0),
            cacheRead: u.cached_input_tokens ?? 0,
            cacheWrite: u.cache_write_input_tokens ?? 0,
          });
          break;
        }
        case 'turn.failed':
          errors.push(String((ev.error as { message?: string } | undefined)?.message ?? 'turn.failed'));
          break;
        case 'error':
          errors.push(String(ev.message ?? 'ошибка'));
          out(c.coral(String(ev.message ?? '')) + '\n');
          // Чаще всего это переподключение к модели — ход ещё может закончиться ответом.
          if (ev.message) {
            const text = codexNotice(String(ev.message));
            if (text) o.onStep?.({ kind: 'notice', level: 'warn', key: 'retry', text });
          }
          break;
      }
    },
  });

  let text = lastMessage;
  try {
    if (fs.existsSync(lastFile)) text = fs.readFileSync(lastFile, 'utf8') || lastMessage;
  } catch {
    /* остаётся lastMessage */
  }
  fs.rmSync(tmp, { recursive: true, force: true });

  if (r.killed) return { ok: false, text, usage, stopped: true, error: 'Остановлено' };
  if (r.timedOut)
    return {
      ok: false,
      text,
      usage,
      timedOut: true,
      kind: r.idle ? 'agent_hung' : 'timeout',
      error: r.idle
        ? `codex: молчал ${Math.round((o.idleTimeoutMs ?? 0) / 60000)} мин — похоже, завис; остановлен`
        : `codex: превышен предельный таймаут ${Math.round(o.timeoutMs / 60000)} мин`,
    };
  if (r.spawnError) return { ok: false, text: '', usage, kind: 'tool_missing', error: `codex не запустился: ${r.spawnError}` };
  if (r.code !== 0 || (errors.length && !text.trim())) {
    const auth = o.proxy?.baseUrl ? 'proxy' : 'login';
    // Новая модель на старом codex падает невнятно — проверяем версию только при сбое, запуск не замедляется.
    const old = await codexTooOld(o.bin, o.env, o.model);
    if (old) return { ok: false, text, usage, kind: 'model', error: old };
    return { ok: false, text, usage, ...explainFailure('codex', [...errors, r.stderr].join('\n') || `код выхода ${r.code}`, auth) };
  }
  return { ok: true, text, usage };
}

/** Модели, которым нужен свежий Codex CLI: GPT-6.2 — с 0.166.0 (справка OpenAI). Та же таблица — в app/src/shared/presets.ts. */
const CODEX_MIN_VERSION: { model: RegExp; min: string }[] = [{ model: /^(?:purpleflow\/)?gpt-6\.2(?:-|$)/i, min: '0.166.0' }];

/** Какая версия codex нужна модели; null — подойдёт любая. */
export function codexMinFor(model: string | undefined): string | null {
  const m = (model ?? '').trim();
  return CODEX_MIN_VERSION.find((x) => x.model.test(m))?.min ?? null;
}

/** a < b по числам версии (0.165.2 < 0.166.0). */
export function versionBelow(a: string, b: string): boolean {
  const x = a.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
  const y = b.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}

/** Сбой из-за слишком старого codex для выбранной модели — понятное объяснение, иначе null. */
async function codexTooOld(bin: string, env: NodeJS.ProcessEnv, model: string | undefined): Promise<string | null> {
  const min = codexMinFor(model);
  if (!min) return null;
  const r = await run(bin, ['--version'], { cwd: os.homedir(), env, timeoutMs: 15_000 }).catch(() => null);
  const version = r ? /\d+\.\d+\.\d+/.exec(`${r.stdout}\n${r.stderr}`)?.[0] : undefined;
  if (!version || !versionBelow(version, min)) return null;
  return `codex ${version} не знает модель ${model!.trim().replace(/^purpleflow\//, '')} — нужен ${min} или новее. Обновите: npm i -g @openai/codex — или выберите в настройках модель постарше (gpt-6-sol).`;
}

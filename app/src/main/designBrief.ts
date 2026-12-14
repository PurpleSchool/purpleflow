// Короткое объявление design_execute для agy (адрес MCP с ?brief — см. acpMcp в core/src/agents/agy.ts).
//
// У agy на инструменты MCP, скиллы и агентов один бюджет токенов на сессию. Не влезло — он молча выбрасывает
// инструменты, начиная с самых длинных: первым пропадал design_execute, и агент мог только смотреть макет (#91).
// Поэтому объявление — в пару строк и без описаний в схеме, а полная справка — ответом на вызов без input.

export interface ToolDecl {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

const BRIEF =
  'Главный инструмент: читать, править, проверять и снимать макет скриптом на JavaScript. Без input — справка по API: прочитай её первой.';

/** Схема без описаний: они тоже идут в бюджет. */
function bare(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(bare);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k, x]) => !(k === 'description' && typeof x === 'string'))
      .map(([k, x]) => [k, bare(x)]),
  );
}

/** Инструмент для списка agy. alwaysLoad — с agy 1.5.26 остальные грузятся по требованию, главный нужен сразу. */
export function briefTool(t: ToolDecl): ToolDecl {
  if (t.name !== 'design_execute') return t;
  return {
    ...t,
    description: BRIEF,
    inputSchema: bare(t.inputSchema) as Record<string, unknown>,
    _meta: { 'antigravity/alwaysLoad': true },
  };
}

// Короткие объявления главных инструментов макета и доски для agy (адрес MCP с ?brief — см. acpMcp в core/src/agents/agy.ts).
//
// У agy на инструменты MCP, скиллы и агентов один бюджет токенов на сессию. Не влезло — он молча выбрасывает
// инструменты, начиная с самых длинных: первыми пропадали design_execute и canvas_add, и агент мог только смотреть (#91).
// Поэтому объявление — в пару строк и без описаний в схеме, а полная справка — ответом на вызов без аргументов.

export interface ToolDecl {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

const list = { type: 'array', items: { type: 'object' } };
const strings = { type: 'array', items: { type: 'string' } };

/** Имя → короткое описание и схема (нет схемы — своя же, без описаний). Поля нод и связей — в справке. */
const BRIEF: Record<string, { description: string; inputSchema?: Record<string, unknown> }> = {
  design_execute: {
    description:
      'Главный инструмент: читать, править, проверять и снимать макет скриптом на JavaScript. Без input — справка по API: прочитай её первой.',
  },
  canvas_add: {
    description: 'Положить на доску ноды и связи. Без аргументов — справка по полям: прочитай её первой.',
    inputSchema: { type: 'object', properties: { nodes: list, edges: list } },
  },
  canvas_update: {
    description: 'Поменять ноды и связи доски по id. Без аргументов — справка по полям.',
    inputSchema: { type: 'object', properties: { nodes: list, edges: list } },
  },
  canvas_questions: {
    description: 'Вопросы и ответы в списке «Вопросы» (node — его id). Без аргументов — справка по полям.',
    inputSchema: {
      type: 'object',
      properties: {
        node: { type: 'string' },
        title: { type: 'string' },
        add: list,
        answer: list,
        edit: list,
        reopen: strings,
        remove: strings,
      },
    },
  },
};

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

/** Инструмент для списка agy. alwaysLoad — с agy 1.5.26 остальные грузятся по требованию, главные нужны сразу. */
export function briefTool(t: ToolDecl): ToolDecl {
  const b = BRIEF[t.name];
  if (!b) return t;
  return {
    ...t,
    description: b.description,
    inputSchema: b.inputSchema ?? (bare(t.inputSchema) as Record<string, unknown>),
    _meta: { 'antigravity/alwaysLoad': true },
  };
}

/** Справка вместо вызова: инструмент со своей короткой схемой позвали без аргументов. null — обычный вызов. */
export function briefHelp(t: ToolDecl | undefined, args: Record<string, unknown>): string | null {
  if (!t || !BRIEF[t.name]?.inputSchema || Object.keys(args).some((k) => k in (t.inputSchema.properties as object))) return null;
  return `${t.description}\n\nАргументы (JSON Schema): ${JSON.stringify(t.inputSchema)}`;
}

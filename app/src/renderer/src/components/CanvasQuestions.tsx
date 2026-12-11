// Нода «Вопросы» на доске: список «вопрос — ответ» в одной карточке. Вопрос пишут человек или агент; ответ — человек
// сразу («Ответить») или агент предлагает («Предложить»), а человек принимает или отклоняет.
import { useEffect, useRef, useState } from 'react';
import { Check, CircleHelp, Loader2, Plus, RotateCcw, Sparkles, X } from 'lucide-react';
import { qaNewId, qaPending, type QaItem } from '../../../shared/canvas';
import { Markdown } from './Markdown';
import { useFresh } from '../lib/useFresh';

const stop = {
  onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
  onDoubleClick: (e: React.MouseEvent) => e.stopPropagation(),
};

export function QuestionsBody({
  items,
  title,
  far,
  running,
  onItems,
  onAsk,
}: {
  items: QaItem[];
  /** Название списка: к какому ТЗ или теме он. Списков на доске может быть несколько. */
  title: string;
  far: boolean;
  /** Вопросы, по которым агент сейчас думает. */
  running: string[];
  onItems(items: QaItem[], title?: string): void;
  onAsk(id: string): void;
}) {
  // Что правится: текст вопроса или ответ. Пустой вопрос (только что добавленный) правится сразу.
  const [edit, setEdit] = useState<{ id: string; field: 'q' | 'a' } | null>(null);
  // Новые вопросы и только что появившиеся ответы (свой или предложение агента) — мягко, а не скачком.
  const freshQ = useFresh(items.map((x) => x.id));
  const freshA = useFresh(items.filter((x) => x.state !== 'open' && x.a).map((x) => `${x.id}:${x.state}`));
  const [naming, setNaming] = useState(false);
  const pending = qaPending(items);
  const set = (id: string, patch: Partial<QaItem>) => onItems(items.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const drop = (id: string) => onItems(items.filter((x) => x.id !== id));
  const add = () => {
    const id = qaNewId(items);
    onItems([...items, { id, q: '', state: 'open' }]);
    setEdit({ id, field: 'q' });
  };
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (edit?.field === 'q' && list.current) list.current.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [edit, items.length]);

  return (
    <div className={`canvas-qa ${pending ? '' : 'is-done'}`}>
      <div className="canvas-qa-head">
        <CircleHelp size={14} />
        {naming ? (
          <input
            className="canvas-qa-title-field"
            autoFocus
            defaultValue={title}
            aria-label="Название списка вопросов"
            placeholder="Вопросы — к какому ТЗ"
            {...stop}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                e.currentTarget.value = title;
                e.currentTarget.blur();
              }
            }}
            onBlur={(e) => {
              setNaming(false);
              const v = e.currentTarget.value.trim() || 'Вопросы';
              if (v !== title) onItems(items, v);
            }}
          />
        ) : (
          <strong
            className="canvas-qa-title"
            {...stop}
            onClick={() => setNaming(true)}
            title="Нажмите, чтобы назвать список: к какому ТЗ или теме он"
          >
            {title}
          </strong>
        )}
        <span className="canvas-qa-count">{pending ? `без решения: ${pending}` : items.length ? 'все решены' : 'пусто'}</span>
        <button type="button" className="canvas-qa-add" {...stop} onClick={add} title="Добавить вопрос" aria-label="Добавить вопрос">
          <Plus size={14} />
        </button>
      </div>
      {!far && (
        <ol className="canvas-qa-list canvas-scroll" ref={list}>
          {items.map((x, i) => {
            const editQ = (edit?.id === x.id && edit.field === 'q') || !x.q.trim();
            const editA = edit?.id === x.id && edit.field === 'a';
            const busy = running.includes(x.id);
            return (
              <li key={x.id} className={`canvas-qa-item is-${x.state} ${freshQ.has(x.id) ? 'is-new' : ''}`} data-qa={x.id}>
                <div className="canvas-qa-q">
                  <span className="canvas-qa-n">{i + 1}</span>
                  {editQ ? (
                    <Field
                      value={x.q}
                      placeholder="Что нужно выяснить или решить"
                      onDone={(v) => {
                        setEdit(null);
                        if (!v.trim()) return drop(x.id);
                        if (v !== x.q) set(x.id, { q: v });
                      }}
                    />
                  ) : (
                    <div
                      className="canvas-qa-text"
                      {...stop}
                      onClick={() => setEdit({ id: x.id, field: 'q' })}
                      title="Нажмите, чтобы поправить"
                    >
                      {x.q}
                    </div>
                  )}
                  {/* Решённый — «Открыть снова» значком рядом с «×»: при наведении ничего не сдвигается. */}
                  {x.state === 'answered' && (
                    <button
                      type="button"
                      className="canvas-qa-x"
                      {...stop}
                      onClick={() => set(x.id, { state: 'open', a: undefined })}
                      title="Открыть снова — ответ уберётся"
                      aria-label="Открыть снова"
                    >
                      <RotateCcw size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="canvas-qa-x"
                    {...stop}
                    onClick={() => drop(x.id)}
                    title="Убрать вопрос"
                    aria-label="Убрать вопрос"
                  >
                    <X size={12} />
                  </button>
                </div>
                {editA ? (
                  <div className="canvas-qa-a">
                    <Field
                      value={x.a ?? ''}
                      placeholder="Ответ: что решили и почему"
                      onDone={(v) => {
                        setEdit(null);
                        if (v.trim()) set(x.id, { a: v, state: 'answered' });
                        else if (x.state === 'answered') set(x.id, { a: undefined, state: 'open' });
                      }}
                    />
                  </div>
                ) : x.state !== 'open' && x.a ? (
                  <div className={`canvas-qa-a ${freshA.has(`${x.id}:${x.state}`) ? 'is-new' : ''}`}>
                    {x.state === 'answered' ? <Check size={13} /> : <Sparkles size={13} />}
                    <div
                      className="canvas-qa-text"
                      {...stop}
                      onClick={() => setEdit({ id: x.id, field: 'a' })}
                      title="Нажмите, чтобы поправить"
                    >
                      <Markdown className="md chat-md" source={x.a} />
                    </div>
                  </div>
                ) : null}
                {!editQ && !editA && x.state !== 'answered' && (
                  <div className="canvas-qa-acts">
                    {x.state === 'open' && (
                      <>
                        <button
                          type="button"
                          className="canvas-qa-btn"
                          {...stop}
                          disabled={busy}
                          onClick={() => onAsk(x.id)}
                          title="Агент изучит материалы и предложит ответ — принимаете вы"
                        >
                          {busy ? <Loader2 size={12} className="spin" /> : <Sparkles size={12} />}
                          {busy ? 'Думает…' : 'Предложить'}
                        </button>
                        <button type="button" className="canvas-qa-btn is-main" {...stop} onClick={() => setEdit({ id: x.id, field: 'a' })}>
                          Ответить
                        </button>
                      </>
                    )}
                    {x.state === 'proposed' && (
                      <>
                        <button
                          type="button"
                          className="canvas-qa-btn"
                          {...stop}
                          onClick={() => set(x.id, { a: undefined, state: 'open' })}
                          title="Отклонить ответ агента — вопрос снова открыт"
                        >
                          Отклонить
                        </button>
                        <button type="button" className="canvas-qa-btn is-main" {...stop} onClick={() => set(x.id, { state: 'answered' })}>
                          <Check size={12} /> Принять
                        </button>
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** Поле правки: Enter — готово (⇧Enter — новая строка), Escape — отмена. */
function Field({ value, placeholder, onDone }: { value: string; placeholder: string; onDone(v: string): void }) {
  const [v, setV] = useState(value);
  const done = useRef(false);
  const finish = (x: string) => {
    if (done.current) return;
    done.current = true;
    onDone(x);
  };
  return (
    <textarea
      className="canvas-qa-field"
      autoFocus
      rows={Math.min(6, Math.max(1, v.split('\n').length))}
      value={v}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      {...stop}
      onBlur={() => finish(v)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          finish(v);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(value);
        }
      }}
    />
  );
}

import { useEffect, useRef } from 'react';
import { Editor, defaultValueCtx, editorViewOptionsCtx, remarkStringifyOptionsCtx, rootCtx } from '@milkdown/kit/core';
import { commonmark } from '@milkdown/kit/preset/commonmark';
import { gfm } from '@milkdown/kit/preset/gfm';
import { history } from '@milkdown/kit/plugin/history';
import { listener, listenerCtx } from '@milkdown/kit/plugin/listener';
import { replaceAll } from '@milkdown/kit/utils';

/**
 * Визуальный редактор markdown (Milkdown: ProseMirror + remark): пишут как в обычном документе, а в файл уходит .md.
 * Пишем в файл только после правки человеком: открыли и прочли — файл не тронут.
 */

/** Как в файле уже пишут списки и курсив — так и сохраняем, чтобы дифф был про правку, а не про стиль. */
function styleOf(md: string) {
  const count = (re: RegExp) => (md.match(re) ?? []).length;
  const bullet = count(/^\s*\* /gm) > count(/^\s*- /gm) ? '*' : count(/^\s*\+ /gm) > count(/^\s*- /gm) ? '+' : '-';
  const emphasis = count(/(^|[^_\w])_[^_\s][^_]*_(?![_\w])/gm) > count(/(^|[^*])\*[^*\s][^*]*\*(?!\*)/gm) ? '_' : '*';
  return { bullet, emphasis, strong: '*', rule: '-', fences: true, listItemIndent: 'one', incrementListMarker: true } as const;
}

export function MdEditor({
  value,
  onChange,
  className = '',
  rootRef,
}: {
  value: string;
  onChange(md: string): void;
  className?: string;
  /** Корень с текстом (.ProseMirror) — для подсветки комментариев и выделения. */
  rootRef?: (el: HTMLElement | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  /** Последний markdown, который знаем (свой или пришедший снаружи): совпало — нечего ни писать, ни заменять. */
  const known = useRef(value);
  /**
   * Человек что-то ввёл (набор, вставка, ⌘Z…) с прошлого сохранения. Без этого изменения — не правка человека:
   * разбор и обратная запись markdown или текст снаружи (обновление приходит с задержкой — по флагу замены не поймать).
   */
  const typed = useRef(false);
  const change = useRef(onChange);
  change.current = onChange;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let dead = false;
    // Ввод человека — нативными событиями: синтетический onBeforeInput React правки ProseMirror не видит.
    const mark = () => {
      typed.current = true;
    };
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key.length === 1 ||
        ['Backspace', 'Delete', 'Enter', 'Tab'].includes(e.key) ||
        ((e.metaKey || e.ctrlKey) && /^[zyxv]$/i.test(e.key))
      )
        mark();
    };
    const evs = ['beforeinput', 'paste', 'cut', 'drop'] as const;
    for (const ev of evs) el.addEventListener(ev, mark, true);
    el.addEventListener('keydown', onKey, true);
    const made = Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, el);
        ctx.set(defaultValueCtx, value);
        ctx.update(remarkStringifyOptionsCtx, (o) => ({ ...o, ...styleOf(value) }));
        ctx.update(editorViewOptionsCtx, (o) => ({ ...o, attributes: { class: `md canvas-doc-md ${className}`, spellcheck: 'false' } }));
        ctx.get(listenerCtx).markdownUpdated((_ctx, md) => {
          if (!typed.current) return;
          typed.current = false;
          if (md === known.current) return;
          known.current = md;
          change.current(md);
        });
      })
      .use(commonmark)
      .use(gfm)
      .use(history)
      .use(listener)
      .create();
    void made.then((ed) => {
      if (dead) return void ed.destroy();
      editor.current = ed;
      rootRef?.(el.querySelector<HTMLElement>('.ProseMirror'));
    });
    return () => {
      dead = true;
      for (const ev of evs) el.removeEventListener(ev, mark, true);
      el.removeEventListener('keydown', onKey, true);
      rootRef?.(null);
      void made.then((ed) => ed.destroy());
      editor.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- редактор один на документ; текст снаружи — ниже
  }, []);

  // Документ изменили снаружи (агент, git) — заменяем содержимое.
  useEffect(() => {
    if (value === known.current) return;
    known.current = value;
    const ed = editor.current;
    if (!ed) return;
    typed.current = false;
    ed.action(replaceAll(value));
  }, [value]);

  return <div ref={host} className="canvas-doc-editor" />;
}

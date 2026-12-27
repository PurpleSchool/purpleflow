// ⌘W и ⌘R (Ctrl на Windows и Linux) — пункты меню приложения, а не окна: стандартное меню Electron закрывало и
// перезагружало бы всё окно. ⌘W закрывает вкладку, с которой работают, а когда закрывать нечего — прячет окно;
// ⌘R обновляет страницу встроенного браузера, а без него не делает ничего.
import { useEffect, useRef } from 'react';
import { bridge } from './api';

export type WindowKey = 'close' | 'reload';
/** true — клавиша обработана, дальше не идёт. */
type Handler = () => boolean;

/** Сначала вкладки внутри инструмента (страница, терминал), потом сами инструменты чата. */
const handlers: Record<WindowKey, { inner: Set<Handler>; outer: Set<Handler> }> = {
  close: { inner: new Set(), outer: new Set() },
  reload: { inner: new Set(), outer: new Set() },
};

function pressWindowKey(key: WindowKey) {
  // Открыт диалог — вкладки под ним не трогаем и окно из-под него не прячем.
  if (document.querySelector('[aria-modal], dialog[open]')) return;
  for (const fn of [...handlers[key].inner, ...handlers[key].outer]) if (fn()) return;
  if (key === 'close') void bridge.hideWindow();
}

// На уровне модуля, а не App: окно прячется и когда вместо приложения показана ошибка отрисовки.
bridge.onWindowKey(pressWindowKey);

export function useWindowKey(key: WindowKey, fn: Handler, level: 'inner' | 'outer' = 'inner') {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  useEffect(() => {
    const h = () => latest.current();
    const set = handlers[key][level];
    set.add(h);
    return () => void set.delete(h);
  }, [key, level]);
}

/** Элемент на экране: у спрятанной вкладки (hidden) размера нет. */
export const isOnScreen = (el: Element | null): boolean => Boolean(el && el.getClientRects().length);

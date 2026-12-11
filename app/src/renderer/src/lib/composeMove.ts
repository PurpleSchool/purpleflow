// Поле ввода «Дизайна» и доски живёт в двух местах: таблеткой внизу холста и карточкой в панели «Чат».
// Панель открыли или закрыли — поле не прыгает, а переезжает: View Transition сводит старое и новое поле в одно
// (view-transition-name: chat-compose в design.css), остальная страница меняется без общего затухания.
import { flushSync } from 'react-dom';

type WithTransition = Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };

export function moveCompose(apply: () => void, moves: boolean): void {
  const doc = document as WithTransition;
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (!moves || !doc.startViewTransition || still) return apply();
  const root = document.documentElement;
  root.classList.add('vt-compose');
  doc
    .startViewTransition(() => flushSync(apply))
    .finished.catch(() => {})
    .finally(() => root.classList.remove('vt-compose'));
}

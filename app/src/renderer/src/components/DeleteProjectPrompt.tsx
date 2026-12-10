// Удаление проекта из PurpleFlow: подтверждение с тем, что именно пропадёт — задачи, чаты, настройки.
// Папку проекта и ветки git не трогаем: удаляется только то, что PurpleFlow хранит у себя.
import { useLayoutEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { bridge, cleanErr } from '../lib/api';
import { useStore } from '../lib/store';
import { plural, projectName } from '../screens/projects/common';
import { Button } from './ui';

/** Пути проекта и записей приходят абсолютными; хвостовой «/» не должен мешать сравнению. */
const norm = (p?: string) => (p ?? '').replace(/[\\/]+$/, '');

export function DeleteProjectPrompt({ path, onClose, onDeleted }: { path: string; onClose: () => void; onDeleted: () => void }) {
  const { state } = useStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    el.showModal();
    // Фокус — на «Отмене»: Enter по привычке не должен удалять проект.
    el.querySelector<HTMLButtonElement>('.pop-actions button')?.focus();
    return () => el.close();
  }, []);

  const mine = (p?: string) => norm(p) === norm(path);
  const runs = state.runs.filter((r) => mine(r.projectPath));
  const chats = state.chats.filter((c) => mine(c.projectPath));
  const active = runs.filter((r) => r.status === 'running' || r.status === 'waiting' || r.status === 'queued').length;
  const designs = chats.filter((c) => c.design).length;
  const boards = chats.filter((c) => c.canvas).length;
  const plainChats = chats.length - designs - boards;
  const what = [
    runs.length && `${runs.length} ${plural(runs.length, 'задача', 'задачи', 'задач')} с рабочими копиями и логами`,
    plainChats && `${plainChats} ${plural(plainChats, 'чат', 'чата', 'чатов')}`,
    designs && `${designs} ${plural(designs, 'сессия', 'сессии', 'сессий')} дизайна`,
    boards && `${boards} ${plural(boards, 'сессия', 'сессии', 'сессий')} доски`,
  ].filter(Boolean);

  const close = () => {
    if (busy) return;
    dialog.current?.close();
    onClose();
  };
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await bridge.core.deleteProject(path);
      dialog.current?.close();
      onDeleted();
    } catch (e) {
      setError(cleanErr(e));
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="pop delete-pop is-modal"
      aria-label="Удалить проект"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <strong>Удалить проект «{projectName(path)}»?</strong>
      <p className="delete-run-title">{path}</p>
      <p>
        Из PurpleFlow удалятся настройки и знания проекта
        {what.length ? `, а также ${what.join(', ')}` : ''}. Это нельзя отменить.
        {active > 0 &&
          ` ${active} ${plural(active, 'задача сейчас идёт', 'задачи сейчас идут', 'задач сейчас идут')} — они будут остановлены.`}
      </p>
      <p className="muted">Папку проекта, его файлы и ветки git не трогаем.</p>
      {error && (
        <p className="pop-error" role="alert">
          {error}
        </p>
      )}
      <div className="pop-actions">
        <Button tone="quiet" disabled={busy} onClick={close}>
          Отмена
        </Button>
        <Button tone="danger" icon={<Trash2 size={14} />} busy={busy} onClick={() => void remove()}>
          Удалить проект
        </Button>
      </div>
    </dialog>
  );
}

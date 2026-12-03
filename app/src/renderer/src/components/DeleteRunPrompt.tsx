import { useLayoutEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { RunFile } from '@purpleflow/core';
import { bridge, cleanErr } from '../lib/api';
import { Button } from './ui';

export function DeleteRunPrompt({
  run,
  open = true,
  modal = false,
  onClose,
}: {
  run: RunFile;
  open?: boolean;
  modal?: boolean;
  onClose: () => void;
}) {
  const [withBranch, setWithBranch] = useState(Boolean(run.merged) || run.status === 'cancelled');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    el.showModal();
    el.querySelector<HTMLButtonElement>('.pop-actions button')?.focus();
    return () => el.close();
  }, [modal, open]);

  if (!open) return null;

  const close = () => {
    const el = dialog.current;
    if (modal && !el?.open) return;
    el?.close();
    onClose();
  };
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await bridge.core.dispatch({ type: 'run.delete', runId: run.id, deleteBranch: withBranch });
      close();
    } catch (e) {
      setError(cleanErr(e));
      setBusy(false);
    }
  };
  const content = (
    <>
      <strong>Удалить прогон?</strong>
      {modal && <p className="delete-run-title">{run.title}</p>}
      <p>
        {run.status === 'running'
          ? 'Прогон ещё идёт — он будет остановлен. '
          : run.status === 'waiting'
            ? 'Прогон ждёт вашего решения — он будет закрыт без него. '
            : ''}
        {run.workspace === 'branch'
          ? 'Удалятся лог, скриншоты и запись в истории. Файлы проекта не трогаем.'
          : 'Удалятся рабочая копия прогона (worktree), лог, скриншоты и запись в истории. Ваш проект не изменится.'}
      </p>
      <label className="check">
        <input type="checkbox" checked={withBranch} onChange={(e) => setWithBranch(e.target.checked)} />
        <span>
          Удалить и ветку <code>{run.branch}</code>
          {run.merged ? ' (уже влита)' : run.commit ? ' — в ней коммит с результатом' : ''}
        </span>
      </label>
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
          Удалить
        </Button>
      </div>
    </>
  );
  if (modal) {
    return (
      <dialog
        ref={dialog}
        className="pop delete-pop is-modal"
        aria-label="Удалить прогон"
        onCancel={(e) => {
          e.preventDefault();
          if (!busy) close();
        }}
      >
        {content}
      </dialog>
    );
  }
  return (
    <>
      <div className="pop-backdrop" onClick={() => !busy && close()} />
      <div className="pop delete-pop" role="dialog" aria-label="Удалить прогон">
        {content}
      </div>
    </>
  );
}

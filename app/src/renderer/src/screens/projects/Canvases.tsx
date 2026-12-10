// Вкладка «Доски» проекта: все .canvas в репозитории (без игнорируемых git), открыть в новой сессии доски
// или продолжить последнюю по этому файлу; «Новая доска…» — сразу в папке проекта. Устроена как «Макеты».
import { useEffect, useMemo, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { bridge, cleanErr } from '../../lib/api';
import { useStore } from '../../lib/store';
import { when } from '../../lib/format';
import { CanvasThumb } from '../Canvas';
import { Button } from '../../components/ui';

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const dirName = (p: string) => (p.includes('/') ? p.replace(/\/[^/]*$/, '') : '');

export function CanvasesView({ repo }: { repo: string }) {
  const { state, go } = useStore();
  const [files, setFiles] = useState<{ path: string; mtime: number }[] | null>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void bridge.core
      .listCanvasFiles(repo)
      .then((f) => live && setFiles(f))
      .catch((e) => live && (setFiles([]), setError(cleanErr(e))));
    return () => {
      live = false;
    };
  }, [repo]);

  // Сессии по файлу — последняя первой (чаты уже отсортированы по времени).
  const sessions = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const c of state.chats) if (c.canvas) m.set(c.canvas.file, [...(m.get(c.canvas.file) ?? []), c.id]);
    return m;
  }, [state.chats]);

  const open = async (file: string) => {
    setError(null);
    try {
      const chat = await bridge.core.createChat({ canvasFile: file, projectPath: repo, agent: state.settings?.agents.executor });
      go({ name: 'canvas', chatId: chat.id });
    } catch (e) {
      setError(cleanErr(e));
    }
  };
  const create = async () => {
    const f = await bridge.saveCanvas(repo);
    if (!f) return;
    try {
      await open(await bridge.core.newCanvasFile(f));
    } catch (e) {
      setError(cleanErr(e));
    }
  };

  const q = query.trim().toLowerCase();
  const shown = (files ?? []).filter((f) => !q || f.path.toLowerCase().includes(q));
  return (
    <section className="panel design-pick-panel" aria-label="Доски проекта">
      <header className="design-pick-bar">
        <h3>
          Доски .canvas <span className="muted">{files?.length || ''}</span>
        </h3>
        <label className="design-pick-search">
          <Search size={13} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Найти доску" aria-label="Найти доску" />
        </label>
        <Button icon={<Plus size={14} />} onClick={() => void create()}>
          Новая доска…
        </Button>
      </header>
      {error && <p className="inline-error">{error}</p>}
      {files === null ? (
        <p className="muted">Ищу доски…</p>
      ) : shown.length === 0 ? (
        <p className="muted">{q ? 'Ничего не нашлось.' : 'Досок .canvas в проекте нет. Создайте новую — она появится здесь.'}</p>
      ) : (
        <ul className="design-files design-files-project">
          {shown.map((f) => {
            const abs = `${repo}/${f.path}`;
            const ids = sessions.get(abs) ?? [];
            return (
              <li key={f.path}>
                <div className="design-file-row">
                  <CanvasThumb file={abs} />
                  <span className="design-file-name">{baseName(f.path)}</span>
                  <span className="design-file-dir">{dirName(f.path)}</span>
                  <span className="design-file-when">{when(new Date(f.mtime).toISOString())}</span>
                  {ids.length > 0 && (
                    <Button tone="ghost" onClick={() => go({ name: 'canvas', chatId: ids[0] })} title={`Сессий по доске: ${ids.length}`}>
                      Продолжить
                    </Button>
                  )}
                  <Button tone={ids.length ? 'quiet' : 'ghost'} onClick={() => void open(abs)}>
                    {ids.length ? 'Новая сессия' : 'Открыть'}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// Вкладка «Git»: ветки, история всех веток с графом и дифф коммита. Из изменений — только переключение и создание ветки.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRightLeft,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  GitBranch,
  GitCommitHorizontal,
  Plus,
  RefreshCw,
  ScanSearch,
  Workflow,
} from 'lucide-react';
import type { DiffFile, GitBranchInfo, GitCommitInfo, GitGraph } from '@purpleflow/core';
import { layoutGraph, type GraphRow } from '../lib/gitGraph';
import { DiffReview } from './diff/DiffReview';
import { Button, Empty } from './ui';
import { bridge, cleanErr } from '../lib/api';
import { when } from '../lib/format';
import { useStore } from '../lib/store';

const PAGE = 400;
const ROW = 30;
const LANE = 14;
const COLORS = ['#8a74ee', '#74c4a0', '#e0a458', '#6fb3e0', '#df7e8d', '#c39ae8', '#9fcf6a', '#e6c86e'];
const laneColor = (i: number) => COLORS[i % COLORS.length];
const x = (lane: number) => 9 + lane * LANE;

/** refresh — меняется, когда репозиторий мог измениться (закончился ход агента). */
/** focus — ветка, коммит которой подсветить сразу (ветка прогона). */
export function GitView({
  projectPath,
  refresh,
  focus,
  onBranchChange,
}: {
  projectPath: string;
  refresh?: string;
  focus?: string;
  onBranchChange?: () => void;
}) {
  const [graph, setGraph] = useState<GitGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [branchesOpen, setBranchesOpen] = useState(false);
  const [picked, setPicked] = useState<GitCommitInfo | null>(null);
  const [mark, setMark] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const load = async (n = limit) => {
    setLoading(true);
    setError(null);
    try {
      setGraph(await Promise.resolve().then(() => bridge.core.getGitGraph(projectPath, n)));
    } catch (e) {
      setError(cleanErr(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectPath, refresh]);
  // Ветка прогона — сразу подсвечена и видна.
  useEffect(() => {
    const b = focus && graph?.branches.find((x) => x.name === focus);
    if (!b) return;
    setMark(b.hash);
    requestAnimationFrame(() => list.current?.querySelector(`[data-hash="${b.hash}"]`)?.scrollIntoView({ block: 'center' }));
  }, [focus, graph]);
  const rows = useMemo(() => (graph ? layoutGraph(graph.commits) : []), [graph]);
  const lanes = Math.min(12, Math.max(1, ...rows.map((r) => r.width)));

  // Клик по ветке — к её коммиту в истории.
  const showBranch = (b: GitBranchInfo) => {
    setMark(b.hash);
    setBranchesOpen(false);
    requestAnimationFrame(() => list.current?.querySelector(`[data-hash="${b.hash}"]`)?.scrollIntoView({ block: 'center' }));
  };
  const onSwitched = () => {
    onBranchChange?.();
    void load();
  };

  if (picked) return <CommitView projectPath={projectPath} c={picked} onBack={() => setPicked(null)} />;

  return (
    <div className="git-view">
      <div className="git-bar">
        {graph && (
          <button className="git-branches-toggle" aria-expanded={branchesOpen} onClick={() => setBranchesOpen(!branchesOpen)}>
            {branchesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <GitBranch size={14} />
            <span className="mono">{graph.current ?? `HEAD ${graph.head.slice(0, 7)}`}</span>
            <span className="muted">· веток: {graph.branches.length}</span>
            {!branchesOpen && <span className="git-switch-hint">Сменить</span>}
          </button>
        )}
        <span className="grow" />
        <Button tone="quiet" icon={<RefreshCw size={14} />} busy={loading} onClick={() => void load()}>
          Обновить
        </Button>
      </div>
      {error ? (
        <Empty icon={<CircleAlert />} title="Не удалось прочитать git">
          {error}
        </Empty>
      ) : !graph ? (
        <div className="center">
          <span className="spinner big" />
        </div>
      ) : (
        <>
          {branchesOpen && <BranchList graph={graph} onPick={showBranch} projectPath={projectPath} onSwitched={onSwitched} />}
          {!graph.commits.length ? (
            <Empty icon={<GitCommitHorizontal />} title="Коммитов пока нет">
              История появится после первого коммита.
            </Empty>
          ) : (
            <div className="git-log" ref={list} role="list" aria-label="История коммитов">
              {graph.commits.map((c, i) => (
                <button
                  key={c.hash}
                  role="listitem"
                  data-hash={c.hash}
                  className={`git-row ${mark === c.hash ? 'is-marked' : ''} ${c.hash === graph.head ? 'is-head' : ''}`}
                  onClick={() => setPicked(c)}
                  title={`${c.hash.slice(0, 7)} · ${c.author} · ${when(c.at)}`}
                >
                  <GraphCell row={rows[i]} lanes={lanes} />
                  <span className="git-subject">
                    {c.refs.map((r) => (
                      <span
                        key={r}
                        className={`git-ref ${r.startsWith('tag: ') ? 'is-tag' : r.includes('/') && r.startsWith('origin/') ? 'is-remote' : ''} ${r === graph.current ? 'is-current' : ''}`}
                      >
                        {r.replace(/^tag: /, '')}
                      </span>
                    ))}
                    <span className="git-msg">{c.subject}</span>
                  </span>
                  <span className="git-meta muted">
                    {c.author} · {when(c.at)}
                  </span>
                  <span className="git-hash mono muted">{c.hash.slice(0, 7)}</span>
                </button>
              ))}
              {graph.more && (
                <button
                  className="git-more"
                  onClick={() => {
                    setLimit(limit + PAGE);
                    void load(limit + PAGE);
                  }}
                >
                  Показать ещё
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function GraphCell({ row, lanes }: { row: GraphRow; lanes: number }) {
  const w = x(lanes - 1) + 9;
  const mid = ROW / 2;
  const seg = (x1: number, y1: number, x2: number, y2: number) =>
    x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
  const clip = (l: number) => Math.min(l, lanes - 1);
  return (
    <svg className="git-graph" width={w} height={ROW} aria-hidden>
      {row.top.map((s, i) => (
        <path key={`t${i}`} d={seg(x(clip(s.from)), 0, x(clip(s.to)), mid)} stroke={laneColor(s.color)} />
      ))}
      {row.bottom.map((s, i) => (
        <path key={`b${i}`} d={seg(x(clip(s.from)), mid, x(clip(s.to)), ROW)} stroke={laneColor(s.color)} />
      ))}
      <circle cx={x(clip(row.col))} cy={mid} r={4} fill={laneColor(row.color)} />
    </svg>
  );
}

function BranchList({
  graph,
  onPick,
  projectPath,
  onSwitched,
}: {
  graph: GitGraph;
  onPick: (b: GitBranchInfo) => void;
  projectPath: string;
  onSwitched: () => void;
}) {
  const { go } = useStore();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  // Правки мешают переключению — спросить: отменить или отложить их и вернуть на новой ветке.
  const [carry, setCarry] = useState<{ branch: string; create: boolean; error?: string } | null>(null);
  const local = new Set(graph.branches.filter((b) => !b.remote).map((b) => b.name));
  // origin/x, у которой есть локальная x, — переключаться на саму x; на неё кнопки нет.
  const canSwitch = (b: GitBranchInfo) => b.name !== graph.current && !(b.remote && local.has(b.name.replace(/^origin\//, '')));
  const switchTo = async (branch: string, create = false) => {
    setBusy(create ? '+' : branch);
    setError(null);
    try {
      await bridge.core.switchGitBranch(projectPath, branch, create);
      if (create) setName('');
      onSwitched();
    } catch (e) {
      const msg = cleanErr(e);
      if (/помешают переключению/.test(msg)) setCarry({ branch, create });
      else setError(msg);
    } finally {
      setBusy(null);
    }
  };
  const carryOver = async () => {
    if (!carry) return;
    setBusy('carry');
    try {
      await bridge.core.switchGitBranch(projectPath, carry.branch, carry.create, true);
      if (carry.create) setName('');
      setCarry(null);
      onSwitched();
    } catch (e) {
      const msg = cleanErr(e);
      // Переключились, но правки вернулись с конфликтами — окно закрыть, ветку обновить, объяснение — над списком.
      if (/^Переключились на/.test(msg)) {
        setCarry(null);
        setError(msg);
        onSwitched();
      } else setCarry({ ...carry, error: msg });
    } finally {
      setBusy(null);
    }
  };
  const target = carry ? (carry.create ? carry.branch : carry.branch.replace(/^origin\//, '')) : '';
  return (
    <div className="git-branches" role="list" aria-label="Ветки">
      <form
        className="git-branch-new"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && !busy) void switchTo(name.trim(), true);
        }}
      >
        <Plus size={13} />
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={`Новая ветка от ${graph.current ?? graph.head.slice(0, 7)}`}
          aria-label="Имя новой ветки"
          spellCheck={false}
        />
        <Button tone="quiet" type="submit" busy={busy === '+'} disabled={!name.trim() || !!busy}>
          Создать
        </Button>
      </form>
      {carry &&
        createPortal(
          <>
            <div className="pop-backdrop git-carry-scrim" onClick={() => busy !== 'carry' && setCarry(null)} />
            <div className="pop git-carry" role="dialog" aria-modal aria-label="Незакоммиченные правки">
              <strong>
                Переключиться на <code>{target}</code>?
              </strong>
              <p>
                Незакоммиченные правки мешают переключению. Их можно отложить (git stash), переключиться и вернуть уже на{' '}
                <code>{target}</code>. Если правки заденут те же строки, спорные места будут помечены в файлах, а копия останется в
                «Отложено».
              </p>
              {carry.error && <p className="pop-error">{carry.error}</p>}
              <div className="pop-actions">
                <Button tone="quiet" disabled={busy === 'carry'} onClick={() => setCarry(null)}>
                  Отмена
                </Button>
                <Button tone="primary" icon={<ArrowRightLeft size={14} />} busy={busy === 'carry'} onClick={() => void carryOver()}>
                  Перенести правки
                </Button>
              </div>
            </div>
          </>,
          document.body,
        )}
      {error && (
        <div className="chat-code-error git-branch-error" role="alert">
          <CircleAlert size={14} />
          <span>{error}</span>
        </div>
      )}
      {graph.branches.map((b) => (
        <div key={b.name} role="listitem" className={`git-branch ${b.name === graph.current ? 'is-current' : ''}`}>
          <button className="git-branch-main" onClick={() => onPick(b)} title="Показать в истории">
            <GitBranch size={13} />
            <span className={`mono ${b.remote ? 'muted' : ''}`}>{b.name}</span>
            {b.name === graph.current && <span className="git-chip">открыта</span>}
            {b.name === graph.base && b.name !== graph.current && <span className="git-chip">основная</span>}
          </button>
          {b.run && (
            <button className="git-branch-run" title="Открыть прогон" onClick={() => go({ name: 'run', runId: b.run!.id })}>
              <Workflow size={12} />
              <span>{b.run.title}</span>
            </button>
          )}
          <span className="grow" />
          {(b.ahead != null || b.behind != null) && (
            <span className="git-ab muted" title={`Относительно ${graph.base}: впереди на ${b.ahead}, позади на ${b.behind}`}>
              ↑{b.ahead} ↓{b.behind}
            </span>
          )}
          {graph.base && b.name !== graph.base && (b.ahead ?? 0) > 0 && (
            <button
              className="git-branch-run git-review"
              title={`Ревью кода: коммиты ${b.name}, которых нет в ${graph.base}`}
              aria-label={`Ревью ветки ${b.name}`}
              onClick={() => go({ name: 'new', project: projectPath, review: { kind: 'branch', branch: b.name, against: graph.base! } })}
            >
              <ScanSearch size={12} />
              <span>Ревью</span>
            </button>
          )}
          <span className="muted git-branch-at">{b.at ? when(b.at) : ''}</span>
          {canSwitch(b) ? (
            <button
              className="git-branch-switch"
              title={
                b.remote
                  ? `Создать локальную ${b.name.replace(/^origin\//, '')} от ${b.name} и переключиться`
                  : `Переключить рабочую копию на ${b.name}`
              }
              aria-label={`Переключиться на ${b.name}`}
              disabled={!!busy}
              onClick={() => void switchTo(b.name)}
            >
              {busy === b.name ? <span className="spinner" /> : <ArrowRightLeft size={12} />}
              <span>Переключить</span>
            </button>
          ) : (
            <span className="git-branch-switch is-placeholder" aria-hidden />
          )}
        </div>
      ))}
    </div>
  );
}

function CommitView({ projectPath, c, onBack }: { projectPath: string; c: GitCommitInfo; onBack: () => void }) {
  const { go } = useStore();
  const [diff, setDiff] = useState<DiffFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.resolve()
      .then(() => bridge.core.getGitCommitDiff(projectPath, c.hash))
      .then((d) => alive && setDiff(d))
      .catch((e) => alive && setError(cleanErr(e)));
    return () => {
      alive = false;
    };
  }, [projectPath, c.hash]);
  return (
    <div className="git-view">
      <div className="git-bar">
        <Button tone="quiet" icon={<ArrowLeft size={14} />} onClick={onBack}>
          История
        </Button>
        <span className="git-commit-title" title={c.subject}>
          {c.subject}
        </span>
        {c.parents.length > 0 && (
          <Button
            tone="quiet"
            icon={<ScanSearch size={14} />}
            title="Ревью кода этого коммита: замечания без правок"
            onClick={() => go({ name: 'new', project: projectPath, review: { kind: 'commit', hash: c.hash } })}
          >
            Ревью
          </Button>
        )}
      </div>
      <p className="git-commit-meta muted">
        <span className="mono">{c.hash.slice(0, 10)}</span> · {c.author} · {when(c.at)}
        {c.parents.length > 1 ? ' · слияние: изменения относительно основной линии' : ''}
      </p>
      {error ? (
        <Empty icon={<CircleAlert />} title="Не удалось получить дифф">
          {error}
        </Empty>
      ) : !diff ? (
        <div className="center">
          <span className="spinner big" />
        </div>
      ) : !diff.length ? (
        <Empty icon={<GitCommitHorizontal />} title="Файлы не менялись">
          Пустой коммит или слияние без изменений относительно основной линии.
        </Empty>
      ) : (
        <div className="git-diff">
          <DiffReview
            files={diff}
            viewedKey={`git:${c.hash}`}
            visualItems={[]}
            comments={[]}
            onComments={() => {}}
            readOnly
            tab="code"
            onTab={() => {}}
          />
        </div>
      )}
    </div>
  );
}

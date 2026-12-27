// Вкладка «Макет» в чате: макет, по которому верстают, — на холсте только для просмотра. Выделил блок —
// «В чат» (или ⌘C → ⌘V в поле) кладёт указатель на него чипом «⌖…»: агент получит адрес узла и сверстает именно его.
import { useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, Maximize, MessageSquarePlus, Minus, PenTool, Plus, X } from 'lucide-react';
import type { ChatFile } from '@purpleflow/core';
import type { PenDocument, PenNode, RawPen } from '@purpleflow/design';
import { bridge, cleanErr } from '../lib/api';
import { useStore } from '../lib/store';
import { shortPath } from '../lib/format';
import { buildDoc, nodeAt, pathOf, sortByDoc } from '../lib/designDoc';
import { closeLibs, importsOf, openLibs, type Lib } from '../lib/designLibs';
import { blockRef } from '../lib/designRef';
import { DesignResources } from '../lib/designResources';
import { comboKey } from '../lib/shortcuts';
import { DesignCanvas, type DesignCanvasApi } from '../components/DesignCanvas';
import { Button } from '../components/ui';
import { Select } from '../components/Dropdown';
import { TYPE_NAMES } from './DesignInspector';

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** Пределы ползунка зума: 2 %…800 %. Шкала логарифмическая — шаг ползунка одинаково заметен на любом масштабе. */
// Пределы кратны шагу ползунка (0,01), иначе значение не ложится на шкалу: log2(0,02) ≈ −5,64, log2(8) = 3.
const ZOOM_MIN = -5.64;
const ZOOM_MAX = 3;
const zoomLabel = (z: number) => `${z < 0.1 ? (z * 100).toFixed(1) : Math.round(z * 100)}%`;

/** Зум холста: «−», ползунок, «+» и процент; клик по проценту — 100 %. */
function ZoomControl({ zoom, onZoomTo, onZoomBy }: { zoom: number; onZoomTo: (z: number) => void; onZoomBy: (f: number) => void }) {
  return (
    <div className="chat-design-zoom" role="group" aria-label="Масштаб">
      <button type="button" aria-label="Уменьшить" title="Уменьшить" onClick={() => onZoomBy(0.8)}>
        <Minus size={13} />
      </button>
      <input
        type="range"
        aria-label="Масштаб"
        aria-valuetext={zoomLabel(zoom)}
        min={ZOOM_MIN}
        max={ZOOM_MAX}
        step={0.01}
        value={Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.log2(zoom)))}
        onChange={(e) => onZoomTo(2 ** Number(e.currentTarget.value))}
      />
      <button type="button" aria-label="Увеличить" title="Увеличить" onClick={() => onZoomBy(1.25)}>
        <Plus size={13} />
      </button>
      <button type="button" className="chat-design-zoom-value" title="Масштаб 100 %" onClick={() => onZoomTo(1)}>
        {zoomLabel(zoom)}
      </button>
    </div>
  );
}
const dirName = (p: string) => p.replace(/[\\/][^\\/]*$/, '') || p;

export function ChatDesignPane({ chat, onRef }: { chat: ChatFile; onRef: (ref: { label: string; full: string }) => void }) {
  const mockups = useMemo(() => chat.mockups ?? [], [chat.mockups]);
  const [active, setActive] = useState<string | null>(mockups[0] ?? null);
  const [adding, setAdding] = useState(false);
  // Только что подключённый макет ещё не дошёл до чата — не сбрасываем выбор, пока он не появится в списке.
  const pending = useRef<string | null>(null);
  useEffect(() => {
    if (pending.current && !mockups.includes(pending.current)) return;
    pending.current = null;
    if (!active || !mockups.includes(active)) setActive(mockups[0] ?? null);
  }, [mockups, active]);
  const attach = (file: string) => {
    setAdding(false);
    pending.current = file;
    setActive(file);
    if (!mockups.includes(file)) void bridge.core.updateChat(chat.id, { mockups: [...mockups, file] }).catch(() => {});
  };
  if (!active || adding)
    return <MockupPicker projectPath={chat.projectPath} onPick={attach} onCancel={mockups.length ? () => setAdding(false) : undefined} />;
  return (
    <MockupView
      key={active}
      file={active}
      files={mockups}
      onSwitch={setActive}
      onAdd={() => setAdding(true)}
      onDetach={() => void bridge.core.updateChat(chat.id, { mockups: mockups.filter((m) => m !== active) }).catch(() => {})}
      onRef={onRef}
    />
  );
}

/** Выбор макета: макеты проекта или файл с диска — он подключается к чату. */
function MockupPicker({ projectPath, onPick, onCancel }: { projectPath?: string; onPick: (f: string) => void; onCancel?: () => void }) {
  const [files, setFiles] = useState<{ path: string }[] | null>(projectPath ? null : []);
  useEffect(() => {
    if (!projectPath) return;
    let live = true;
    void bridge.core
      .listDesignFiles(projectPath)
      .then((f) => live && setFiles(f))
      .catch(() => live && setFiles([]));
    return () => {
      live = false;
    };
  }, [projectPath]);
  const fromDisk = async () => {
    const f = await bridge.pickDesign(projectPath);
    if (f) onPick(f);
  };
  // Макеты из других мест: файлы сессий «Дизайна» (любых проектов), свежие сверху, без тех, что уже в списке проекта.
  const { state } = useStore();
  const own = new Set((files ?? []).map((f) => (projectPath ? `${projectPath}/${f.path}` : f.path)));
  const recent = [
    ...new Map(
      [...state.chats]
        .filter((c) => c.design && !c.design.missing && !/\.lib\.pen$/i.test(c.design.file) && !own.has(c.design.file))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((c) => [c.design!.file, c] as const),
    ).values(),
  ].slice(0, 8);
  return (
    <div className="chat-design-pick">
      <PenTool size={22} />
      <p>
        Макет, по которому верстаете: выделите блок — и он уйдёт в чат указателем, агент возьмёт его размеры, отступы и цвета из макета.
      </p>
      {files === null && <p className="muted">Ищу макеты в проекте…</p>}
      {!!files?.length && (
        <ul className="design-files" aria-label="Макеты проекта">
          {files
            .filter((f) => !/\.lib\.pen$/i.test(f.path))
            .map((f) => (
              <li key={f.path}>
                <button type="button" onClick={() => onPick(projectPath ? `${projectPath}/${f.path}` : f.path)}>
                  <PenTool size={14} />
                  <span>{baseName(f.path)}</span>
                  <span className="muted">{f.path}</span>
                </button>
              </li>
            ))}
        </ul>
      )}
      {recent.length > 0 && (
        <>
          <p className="chat-design-pick-head muted">Недавние макеты</p>
          <ul className="design-files" aria-label="Недавние макеты">
            {recent.map((c) => (
              <li key={c.design!.file}>
                <button type="button" onClick={() => onPick(c.design!.file)}>
                  <PenTool size={14} />
                  <span>{baseName(c.design!.file)}</span>
                  <span className="muted">{shortPath(dirName(c.design!.file))}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="chat-design-pick-actions">
        <Button tone="quiet" icon={<FolderOpen size={14} />} onClick={() => void fromDisk()}>
          Другой файл с диска…
        </Button>
        {onCancel && (
          <Button tone="quiet" onClick={onCancel}>
            Отмена
          </Button>
        )}
      </div>
    </div>
  );
}

/** Холст макета только для просмотра: фреймы, выделение, указатель на блок. */
function MockupView({
  file,
  files,
  onSwitch,
  onAdd,
  onDetach,
  onRef,
}: {
  file: string;
  files: string[];
  onSwitch: (f: string) => void;
  onAdd: () => void;
  onDetach: () => void;
  onRef: (ref: { label: string; full: string }) => void;
}) {
  const [doc, setDoc] = useState<PenDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [selected, setSelected] = useState<PenNode | null>(null);
  // Несколько блоков (Shift+клик, рамка) — по адресам: документ пересобирается, узлы новые.
  const [multi, setMulti] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const [zoom, setZoom] = useState(0.1);
  const api = useRef<DesignCanvasApi>(null);
  // Абсолютный масштаб — через zoomBy от текущего: камера сама держит центр видимой области.
  const zoomTo = (z: number) => {
    const cur = api.current?.zoom();
    if (cur) api.current?.zoomBy(z / cur);
  };
  const resources = useMemo(() => new DesignResources(dirName(file), () => setTick((t) => t + 1)), [file]);
  const fitted = useRef(false);

  // Макет и его общая система — у хозяина документа; правят их в «Дизайне» — здесь перерисовываем.
  useEffect(() => {
    let live = true;
    let raw: RawPen | null = null;
    let libs: Lib[] = [];
    const rebuild = async () => {
      if (!raw) return;
      const d = await buildDoc(raw, resources, undefined, importsOf(libs));
      if (!live) return;
      setDoc(d);
      setSelected((s) => (s?.id ? (find(d.children, s.id) ?? null) : null));
    };
    const load = async () => {
      try {
        raw = (await bridge.design.open(file)).raw as unknown as RawPen;
        closeLibs(libs);
        libs = (await openLibs(file, raw)).libs;
        await rebuild();
      } catch (e) {
        if (live) setError(cleanErr(e));
      }
    };
    void load();
    const off = bridge.design.onEvent((e) => {
      if (e.type === 'focus') return;
      if (e.file === file || libs.some((l) => l.file === e.file)) void (e.file === file ? load() : rebuild());
    });
    return () => {
      live = false;
      off();
      void bridge.design.close(file).catch(() => {});
      closeLibs(libs);
      resources.dispose();
    };
  }, [file, resources]);
  useEffect(() => {
    if (!doc || fitted.current) return;
    fitted.current = true;
    requestAnimationFrame(() => {
      if (!api.current?.restoreView()) api.current?.fitAll();
    });
  }, [doc]);

  const selection = useMemo(
    () => (doc && multi.length > 1 ? multi.map((p) => nodeAt(doc, p)).filter((n): n is PenNode => Boolean(n)) : []),
    [doc, multi],
  );
  const select = (n: PenNode | null) => {
    setMulti([]);
    setSelected(n);
  };
  const selectMany = (nodes: PenNode[]) => {
    setMulti(nodes.length > 1 ? [...new Set(nodes.map(pathOf))] : []);
    setSelected(nodes[nodes.length - 1] ?? null);
  };
  // Указатели — на каждый выделенный, в порядке макета.
  const chosen = selection.length > 1 && doc ? sortByDoc(doc, selection) : selected ? [selected] : [];
  const refs = chosen.map((n) => blockRef(n, file));
  const ref = refs[0] ?? null;
  const send = () => refs.forEach((r) => onRef(r));
  const copy = async () => {
    if (!ref) return;
    // Тот же формат, что у ⌘C в «Дизайне»: ⌘V в поле чата вставит по чипу на блок.
    await navigator.clipboard.writeText(JSON.stringify({ purpleflowRef: ref, purpleflowRefs: refs }));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  if (error)
    return (
      <div className="chat-design-pick">
        <p className="muted">Макет не открылся: {error}</p>
        <Button tone="quiet" onClick={onDetach}>
          Отключить макет
        </Button>
      </div>
    );
  return (
    <div
      className="chat-design"
      tabIndex={-1}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && comboKey(e) === 'c' && ref) {
          e.preventDefault();
          void copy();
        }
        if (e.key === 'Escape') select(null);
      }}
    >
      <div className="chat-design-bar">
        <Select<string>
          className="insp-select"
          ariaLabel="Макет"
          value={file}
          options={files.map((f) => ({ value: f, label: baseName(f), hint: f }))}
          onChange={onSwitch}
        />
        {doc && doc.children.length > 0 && (
          <Select<string>
            className="insp-select"
            ariaLabel="Фрейм"
            value=""
            options={[{ value: '', label: 'Фрейм…' }, ...doc.children.map((n) => ({ value: n.id ?? '', label: n.name ?? n.id ?? n.type }))]}
            onChange={(id) => {
              const n = doc.children.find((x) => x.id === id);
              if (n) {
                api.current?.fitNode(n);
                select(n);
              }
            }}
          />
        )}
        <span className="grow" />
        <button
          type="button"
          className="insp-icon-btn"
          aria-label="Показать всё"
          title="Показать всё"
          onClick={() => api.current?.fitAll()}
        >
          <Maximize size={14} />
        </button>
        <button type="button" className="insp-icon-btn" aria-label="Ещё макет" title="Подключить ещё макет" onClick={onAdd}>
          <Plus size={14} />
        </button>
        <button type="button" className="insp-icon-btn" aria-label="Отключить макет" title="Отключить макет от чата" onClick={onDetach}>
          <X size={14} />
        </button>
      </div>
      <div className="chat-design-canvas">
        {doc && (
          <DesignCanvas
            ref={api}
            viewKey={`chat:${file}`}
            doc={doc}
            resources={resources}
            selected={selected}
            onSelect={select}
            selection={selection}
            onSelectMany={selectMany}
            onZoom={setZoom}
            tick={tick}
          />
        )}
        {doc && <ZoomControl zoom={zoom} onZoomTo={zoomTo} onZoomBy={(f) => api.current?.zoomBy(f)} />}
      </div>
      <div className={`chat-design-foot ${selected ? 'is-on' : ''}`}>
        {selected ? (
          <>
            {chosen.length > 1 ? (
              <span className="chat-design-sel">
                <strong>Выделено блоков: {chosen.length}</strong>
              </span>
            ) : (
              <span className="chat-design-sel">
                <strong>{TYPE_NAMES[selected.type] ?? selected.type}</strong>
                {selected.name ? ` «${selected.name}»` : ''}
                <span className="muted">
                  {' '}
                  · {Math.round(selected.$.w)}×{Math.round(selected.$.h)}
                </span>
              </span>
            )}
            <button type="button" className="ds-link" onClick={() => void copy()} title="Скопировать указатель (⌘C) — ⌘V в поле чата">
              {copied ? 'Скопировано' : '⌘C'}
            </button>
            <Button tone="primary" icon={<MessageSquarePlus size={14} />} onClick={send}>
              В чат
            </Button>
          </>
        ) : (
          <span className="muted">Выделите блок, который верстать (Shift или рамкой — несколько), — он уйдёт в чат указателем.</span>
        )}
      </div>
    </div>
  );
}

function find(list: PenNode[] | undefined, id: string): PenNode | undefined {
  for (const n of list ?? []) {
    if (n.id === id) return n;
    const r = find(n.children, id);
    if (r) return r;
  }
}

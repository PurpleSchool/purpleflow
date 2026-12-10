// Карточка ui_show в ответе агента: текст, крупные числа, таблица, график, кнопки, форма — нашими компонентами.
// Кнопка и отправка формы уходят агенту сообщением чата; после ответа человека карточка только для чтения.
import { useEffect, useState, type ReactNode } from 'react';
import type { ChatUiBlock, ChatUiField, ChatUiNote, ChatUiSurface } from '@purpleflow/core';
import { CircleCheck, FileText, ImageOff, Info, LayoutPanelTop, OctagonAlert, Pin, Send, TriangleAlert } from 'lucide-react';
import { Markdown } from './Markdown';
import { Select } from './Dropdown';
import { Lightbox } from './GeneratedMedia';
import { Button } from './ui';
import { bridge } from '../lib/api';
import {
  fileRefParts,
  fmt,
  formAnswer,
  initialValues,
  isAbsPath,
  missing,
  niceScale,
  optKey,
  outOfRange,
  pctText,
  donutSlices,
  stackTotals,
  type UiValue,
  type UiValues,
} from '../lib/chatUi';

// Доли кольца — до 10, ряды — до 6: первые шесть цветов общие.
const COLORS = ['#8a74ee', '#74c4a0', '#e0a458', '#6fb3e0', '#df7e8d', '#c39ae8', '#9fcf6a', '#e6c35c', '#5fc7c0', '#a3a3b8'];

const NOTE_ICON: Record<ChatUiNote, ReactNode> = {
  info: <Info size={15} />,
  success: <CircleCheck size={15} />,
  warning: <TriangleAlert size={15} />,
  danger: <OctagonAlert size={15} />,
};

/** Что карточке нужно от чата: id — для картинок, onOpenFile — открыть файл во вкладке «Файлы» (нет — не открываем). */
interface Ctx {
  chatId?: string;
  answerable: boolean;
  onAnswer: (text: string) => void;
  onOpenFile?: (path: string, line?: number) => void;
  /** Положить карточку на доску (чат доски); нет — кнопки нет. */
  onPin?: (surface: ChatUiSurface) => void;
}

/** На доску есть что положить: что-то кроме кнопок, форм и картинок из папки чата. */
const canPin = (s: ChatUiSurface) => s.blocks.some((b) => b.type !== 'buttons' && b.type !== 'form' && !(b.type === 'image' && !b.url));

export function ChatUiCard({ surface, ...ctx }: Ctx & { surface: ChatUiSurface }) {
  return (
    <section className="chat-ui" aria-label={surface.title ?? 'Карточка агента'}>
      {(surface.title || ctx.onPin) && (
        <header className="chat-ui-title">
          <LayoutPanelTop size={14} />
          <span>{surface.title}</span>
          {ctx.onPin && canPin(surface) && (
            <button
              type="button"
              className="chat-ui-pin"
              onClick={() => ctx.onPin!(surface)}
              title="Положить карточку на доску — без кнопок и форм"
            >
              <Pin size={13} /> На доску
            </button>
          )}
        </header>
      )}
      {surface.blocks.map((b, i) => (
        <Block key={i} b={b} surface={surface} ctx={ctx} />
      ))}
    </section>
  );
}

function Block({ b, surface, ctx }: { b: ChatUiBlock; surface: ChatUiSurface; ctx: Ctx }) {
  const { answerable, onAnswer } = ctx;
  switch (b.type) {
    case 'text':
      return b.tone ? (
        <div className={`chat-ui-note is-${b.tone}`}>
          {NOTE_ICON[b.tone]}
          <Markdown className="md chat-md chat-ui-text" source={b.text} />
        </div>
      ) : (
        <Markdown className="md chat-md chat-ui-text" source={b.text} />
      );
    case 'files':
      return (
        <ul className="chat-ui-files" aria-label="Файлы">
          {b.items.map((f, i) => {
            const { name, dir } = fileRefParts(f);
            const abs = isAbsPath(f.path);
            const open = abs ? () => void bridge.openPath(f.path) : ctx.onOpenFile && (() => ctx.onOpenFile!(f.path, f.line));
            return (
              <li key={i}>
                <button type="button" className="chat-ui-file" title={f.path} disabled={!open} onClick={open}>
                  <FileText size={14} />
                  <span className="chat-ui-file-name">{name}</span>
                  {dir && <span className="chat-ui-file-dir">{dir}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      );
    case 'image':
      return <UiImage chatId={ctx.chatId} file={b.file} url={b.url} caption={b.caption} />;
    case 'stats':
      return (
        <div className="chat-ui-stats">
          {b.items.map((s, i) => (
            <div key={i} className="chat-ui-stat">
              <span className="chat-ui-stat-label">{s.label}</span>
              <strong>{s.value}</strong>
              {s.hint && <span className="chat-ui-stat-hint">{s.hint}</span>}
            </div>
          ))}
        </div>
      );
    case 'table':
      return (
        <div className="chat-ui-table">
          <table>
            <thead>
              <tr>
                {b.columns.map((c, i) => (
                  <th key={i}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, i) => (
                <tr key={i}>
                  {b.columns.map((_, j) => (
                    <td key={j}>{r[j] ?? ''}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'chart':
      return <Chart b={b} />;
    case 'buttons':
      // С пояснением — варианты карточками: выбор подхода с плюсами и минусами.
      if (b.items.some((it) => it.hint))
        return (
          <div className="chat-ui-choices">
            {b.items.map((it, i) => (
              <button
                key={i}
                type="button"
                className={`chat-ui-choice ${it.tone && it.tone !== 'default' ? `is-${it.tone}` : ''}`}
                disabled={!answerable}
                onClick={() => onAnswer(optKey(it))}
              >
                <strong>{it.label}</strong>
                {it.hint && <span>{it.hint}</span>}
              </button>
            ))}
          </div>
        );
      return (
        <div className="chat-ui-buttons">
          {b.items.map((it, i) => (
            <Button
              key={i}
              tone={it.tone === 'primary' ? 'primary' : it.tone === 'danger' ? 'danger' : 'ghost'}
              disabled={!answerable}
              onClick={() => onAnswer(optKey(it))}
            >
              {it.label}
            </Button>
          ))}
        </div>
      );
    case 'form':
      return <Form fields={b.fields} submit={b.submit} surface={surface} answerable={answerable} onAnswer={onAnswer} />;
  }
}

function Form({
  fields,
  submit,
  surface,
  answerable,
  onAnswer,
}: {
  fields: ChatUiField[];
  submit?: string;
  surface: ChatUiSurface;
  answerable: boolean;
  onAnswer: (text: string) => void;
}) {
  const [values, setValues] = useState<UiValues>(() => initialValues(fields));
  const [problem, setProblem] = useState<string | null>(null);
  const set = (name: string, v: UiValue) => {
    setValues((all) => ({ ...all, [name]: v }));
    setProblem(null);
  };
  return (
    <form
      className="chat-ui-form"
      // Обязательные и диапазон проверяем сами — подсказкой в карточке, а не всплывашкой браузера.
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!answerable) return;
        const empty = missing(fields, values);
        const range = outOfRange(fields, values);
        if (empty.length) return setProblem(`Заполните: ${empty.join(', ')}`);
        if (range.length) return setProblem(range.join('; '));
        onAnswer(formAnswer(surface, fields, values));
      }}
    >
      {fields.map((f) => (
        <FieldInput key={f.name} f={f} value={values[f.name]} disabled={!answerable} onChange={(v) => set(f.name, v)} />
      ))}
      {problem && (
        <p className="chat-ui-problem" role="alert">
          {problem}
        </p>
      )}
      {answerable && (
        <div className="chat-ui-buttons">
          <Button tone="primary" type="submit" icon={<Send size={14} />}>
            {submit ?? 'Отправить'}
          </Button>
        </div>
      )}
    </form>
  );
}

function FieldInput({
  f,
  value,
  disabled,
  onChange,
}: {
  f: ChatUiField;
  value: UiValue;
  disabled: boolean;
  onChange: (v: UiValue) => void;
}) {
  const label = (
    <span className="field-label">
      {f.label}
      {'required' in f && f.required && <span className="chat-ui-req"> *</span>}
    </span>
  );
  switch (f.kind) {
    case 'checkbox':
      return (
        <label className="chat-ui-check">
          <input type="checkbox" checked={Boolean(value)} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
          <span>{f.label}</span>
        </label>
      );
    case 'checkboxes': {
      const sel = value as string[];
      return (
        <fieldset className="chat-ui-group" disabled={disabled}>
          <legend>{label}</legend>
          {f.options.map((o) => {
            const k = optKey(o);
            return (
              <label key={k} className="chat-ui-check">
                <input
                  type="checkbox"
                  checked={sel.includes(k)}
                  onChange={(e) => onChange(e.target.checked ? [...sel, k] : sel.filter((x) => x !== k))}
                />
                <span>{o.label}</span>
              </label>
            );
          })}
        </fieldset>
      );
    }
    case 'radio':
      return (
        <fieldset className="chat-ui-group" disabled={disabled}>
          <legend>{label}</legend>
          {f.options.map((o) => {
            const k = optKey(o);
            return (
              <label key={k} className="chat-ui-check">
                <input type="radio" name={f.name} checked={value === k} onChange={() => onChange(k)} />
                <span>{o.label}</span>
              </label>
            );
          })}
        </fieldset>
      );
    case 'select':
      return (
        <div className="field">
          {label}
          <Select<string>
            value={(value as string) || undefined}
            options={f.options.map((o) => ({ value: optKey(o), label: o.label }))}
            onChange={(v) => onChange(v)}
            disabled={disabled}
            ariaLabel={f.label}
          />
        </div>
      );
    case 'textarea':
      return (
        <label className="field">
          {label}
          <textarea
            className="input textarea"
            rows={3}
            value={value as string}
            placeholder={f.placeholder}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          />
        </label>
      );
    default:
      return (
        <label className="field">
          {label}
          <input
            className="input"
            type={f.kind === 'number' ? 'number' : 'text'}
            min={f.kind === 'number' ? f.min : undefined}
            max={f.kind === 'number' ? f.max : undefined}
            value={value as string}
            placeholder={f.placeholder}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          />
        </label>
      );
  }
}

/** Картинка карточки: копия в папке чата (через ядро) или https-ссылка (через main — CSP окна её не пустит). */
function UiImage({ chatId, file, url, caption }: { chatId?: string; file?: string; url?: string; caption?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    let alive = true;
    let blob: string | null = null;
    const load = async (): Promise<string | null> => {
      if (file && chatId) return bridge.core.getChatUiImage(chatId, file);
      if (!url) return null;
      const m = await bridge.mediaFetch(url);
      if (!m) return null;
      blob = URL.createObjectURL(new Blob([m.data as BlobPart], { type: m.mime }));
      return blob;
    };
    Promise.resolve()
      .then(load)
      .then((s) => alive && (s ? setSrc(s) : setFailed(true)))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [chatId, file, url]);
  const alt = caption ?? 'Картинка от агента';
  return (
    <figure className="chat-ui-image">
      {src ? (
        <button type="button" onClick={() => setZoom(true)} title="Увеличить">
          <img src={src} alt={alt} />
        </button>
      ) : failed ? (
        <div className="chat-ui-image-gone">
          <ImageOff size={18} />
          <span>Картинки нет</span>
        </div>
      ) : (
        <div className="chat-ui-image-gone">
          <span className="spinner" />
        </div>
      )}
      {caption && <figcaption>{caption}</figcaption>}
      {zoom && src && <Lightbox src={src} alt={alt} url={url} onClose={() => setZoom(false)} />}
    </figure>
  );
}

const W = 560;
const H = 220;
const PAD = { l: 48, r: 12, t: 12, b: 28 };

type ChartBlock = Extract<ChatUiBlock, { type: 'chart' }>;
const short = (l: string, max: number) => (l.length > max ? `${l.slice(0, max - 1)}…` : l);

/** Столбцы, линии или кольцо; подпись для скринридера — все числа. */
function Chart({ b }: { b: ChartBlock }) {
  const unit = b.unit ? ` ${b.unit}` : '';
  const legend = b.kind !== 'donut' && (b.series.length > 1 || b.unit);
  return (
    <figure className={`chat-ui-chart ${b.kind === 'donut' ? 'is-donut' : ''}`}>
      {b.title && <figcaption>{b.title}</figcaption>}
      {b.kind === 'donut' ? <Donut b={b} unit={unit} /> : b.horizontal ? <HBars b={b} unit={unit} /> : <Plot b={b} unit={unit} />}
      {legend && (
        <div className="chat-ui-legend">
          {b.series.length > 1 &&
            b.series.map((s, i) => (
              <span key={i}>
                <i style={{ background: COLORS[i % COLORS.length] }} />
                {s.name}
              </span>
            ))}
          {b.unit && <span className="chat-ui-unit">{b.unit}</span>}
        </div>
      )}
    </figure>
  );
}

const seriesLabel = (b: ChartBlock, unit: string) =>
  `${b.title ?? 'График'}: ${b.series.map((s) => `${s.name} — ${s.values.map((v, i) => `${b.labels[i]} ${fmt(v)}${unit}`).join(', ')}`).join('; ')}`;

/** Столбцы стоя (рядом или друг на друге) или линии; ось Y с круглыми делениями, подписи X — не чаще, чем помещаются. */
function Plot({ b, unit }: { b: ChartBlock; unit: string }) {
  const n = b.labels.length;
  const stacked = b.kind === 'bar' && b.stacked;
  const sc = niceScale(stacked ? stackTotals(b.series, n) : b.series.flatMap((s) => s.values));
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const y = (v: number) => PAD.t + ih - ((v - sc.min) / (sc.max - sc.min)) * ih;
  const slot = iw / n;
  const cx = (i: number) => PAD.l + slot * i + slot / 2;
  const every = Math.ceil(n / 12);
  const tip = (si: number, i: number) => `${b.series[si].name} · ${b.labels[i]}: ${fmt(b.series[si].values[i])}${unit}`;
  const bar = (key: string, x: number, w: number, from: number, to: number, si: number, i: number) => (
    <rect
      key={key}
      x={x}
      y={Math.min(y(from), y(to))}
      width={w}
      height={Math.max(1, Math.abs(y(to) - y(from)))}
      rx={2}
      fill={COLORS[si % COLORS.length]}
    >
      <title>{tip(si, i)}</title>
    </rect>
  );
  let bars: ReactNode = null;
  if (stacked) {
    const bw = Math.max(2, slot * 0.56);
    bars = b.labels.map((_, i) => {
      let up = 0;
      let down = 0;
      return b.series.map((s, si) => {
        const v = s.values[i];
        const from = v >= 0 ? up : down;
        if (v >= 0) up += v;
        else down += v;
        return bar(`${si}-${i}`, cx(i) - bw / 2, bw, from, from + v, si, i);
      });
    });
  } else if (b.kind === 'bar') {
    const bw = Math.max(2, (slot * 0.72) / b.series.length);
    bars = b.series.map((s, si) =>
      s.values.map((v, i) => bar(`${si}-${i}`, cx(i) - (bw * b.series.length) / 2 + bw * si, bw - 1, 0, v, si, i)),
    );
  }
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={seriesLabel(b, unit)}>
      {sc.ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className={t === 0 ? 'is-zero' : ''} />
          <text x={PAD.l - 8} y={y(t)} className="chat-ui-axis" textAnchor="end" dominantBaseline="middle">
            {fmt(t)}
          </text>
        </g>
      ))}
      {b.labels.map((l, i) =>
        i % every === 0 ? (
          <text key={i} x={cx(i)} y={H - 8} className="chat-ui-axis" textAnchor="middle">
            {short(l, 10)}
          </text>
        ) : null,
      )}
      {bars}
      {b.kind === 'line' &&
        b.series.map((s, si) => (
          <g key={si} stroke={COLORS[si % COLORS.length]} fill={COLORS[si % COLORS.length]}>
            <polyline fill="none" strokeWidth={2} points={s.values.map((v, i) => `${cx(i)},${y(v)}`).join(' ')} />
            {n <= 40 &&
              s.values.map((v, i) => (
                <circle key={i} cx={cx(i)} cy={y(v)} r={3}>
                  <title>{tip(si, i)}</title>
                </circle>
              ))}
          </g>
        ))}
    </svg>
  );
}

const HW = 560;
const HPAD = { l: 150, r: 56, t: 6, b: 22 };

/** Столбцы лёжа: подпись слева целиком (до 24 знаков), число — у конца столбца; рядов много — график выше. */
function HBars({ b, unit }: { b: ChartBlock; unit: string }) {
  const n = b.labels.length;
  const k = b.stacked ? 1 : b.series.length;
  const row = Math.max(22, Math.min(40, 10 + 12 * k));
  const h = HPAD.t + row * n + HPAD.b;
  const sc = niceScale(b.stacked ? stackTotals(b.series, n) : b.series.flatMap((s) => s.values));
  const iw = HW - HPAD.l - HPAD.r;
  const x = (v: number) => HPAD.l + ((v - sc.min) / (sc.max - sc.min)) * iw;
  const thick = (row * 0.7) / k;
  const rect = (key: string, top: number, from: number, to: number, si: number, i: number) => (
    <rect
      key={key}
      x={Math.min(x(from), x(to))}
      y={top}
      width={Math.max(1, Math.abs(x(to) - x(from)))}
      height={Math.max(2, thick - 1)}
      rx={2}
      fill={COLORS[si % COLORS.length]}
    >
      <title>{`${b.series[si].name} · ${b.labels[i]}: ${fmt(b.series[si].values[i])}${unit}`}</title>
    </rect>
  );
  return (
    <svg viewBox={`0 0 ${HW} ${h}`} role="img" aria-label={seriesLabel(b, unit)}>
      {sc.ticks.map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={HPAD.t} y2={h - HPAD.b} className={t === 0 ? 'is-zero' : ''} />
          <text x={x(t)} y={h - 6} className="chat-ui-axis" textAnchor="middle">
            {fmt(t)}
          </text>
        </g>
      ))}
      {b.labels.map((l, i) => {
        const top = HPAD.t + row * i + (row - thick * k) / 2;
        const mid = HPAD.t + row * i + row / 2;
        let up = 0;
        let down = 0;
        const total = b.series.reduce((a, s) => a + s.values[i], 0);
        return (
          <g key={i}>
            <text x={HPAD.l - 8} y={mid} className="chat-ui-axis is-label" textAnchor="end" dominantBaseline="middle">
              <title>{l}</title>
              {short(l, 24)}
            </text>
            {b.stacked
              ? b.series.map((s, si) => {
                  const v = s.values[i];
                  const from = v >= 0 ? up : down;
                  if (v >= 0) up += v;
                  else down += v;
                  return rect(`${si}`, top, from, from + v, si, i);
                })
              : b.series.map((s, si) => rect(`${si}`, top + thick * si, 0, s.values[i], si, i))}
            {(b.stacked || k === 1) && (
              <text x={x(Math.max(0, b.stacked ? up : total)) + 6} y={mid} className="chat-ui-axis" dominantBaseline="middle">
                {fmt(b.stacked ? up : total)}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

const DS = 180;

/** Кольцо долей: в центре — итог, рядом — список долей с процентами. */
function Donut({ b, unit }: { b: ChartBlock; unit: string }) {
  const values = b.series[0].values;
  const total = values.reduce((a, v) => a + v, 0);
  const slices = donutSlices(values);
  const r = DS / 2 - 6;
  const ri = r * 0.62;
  const pt = (rad: number, a: number) => `${DS / 2 + rad * Math.sin(a)},${DS / 2 - rad * Math.cos(a)}`;
  const arc = (from: number, to: number): string => {
    // Полный круг одной дугой не рисуется — делим на две половины.
    if (to - from >= Math.PI * 2 - 1e-6) return `${arc(0, Math.PI)} ${arc(Math.PI, Math.PI * 2)}`;
    const big = to - from > Math.PI ? 1 : 0;
    return `M${pt(r, from)} A${r},${r} 0 ${big} 1 ${pt(r, to)} L${pt(ri, to)} A${ri},${ri} 0 ${big} 0 ${pt(ri, from)} Z`;
  };
  const label = `${b.title ?? 'Доли'}: ${b.labels.map((l, i) => `${l} ${fmt(values[i])}${unit} (${pctText(slices[i].pct)})`).join(', ')}`;
  return (
    <div className="chat-ui-donut">
      <svg viewBox={`0 0 ${DS} ${DS}`} role="img" aria-label={label}>
        {slices.map((s, i) =>
          s.to > s.from ? (
            <path key={i} d={arc(s.from, s.to)} fill={COLORS[i % COLORS.length]}>
              <title>{`${b.labels[i]}: ${fmt(values[i])}${unit} · ${pctText(s.pct)}`}</title>
            </path>
          ) : null,
        )}
        <text x={DS / 2} y={DS / 2 - 4} className="chat-ui-donut-total" textAnchor="middle">
          {fmt(total)}
        </text>
        <text x={DS / 2} y={DS / 2 + 16} className="chat-ui-axis" textAnchor="middle">
          {b.unit ?? 'всего'}
        </text>
      </svg>
      <ul className="chat-ui-donut-list">
        {b.labels.map((l, i) => (
          <li key={i}>
            <i style={{ background: COLORS[i % COLORS.length] }} />
            <span className="chat-ui-donut-name">{l}</span>
            <span className="chat-ui-donut-val">{fmt(values[i])}</span>
            <span className="chat-ui-donut-pct">{pctText(slices[i].pct)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

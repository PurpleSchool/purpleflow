// Главный экран: что делаем — чат, задачу через весь конвейер или дизайн. Три большие карточки и «Продолжить».
// С проектом (клик по проекту в истории) — то же, но всё создаётся в нём, а «Продолжить» — только его записи.
import { ArrowRight, ChevronRight, FolderGit2, FolderPlus, LayoutDashboard, MessageSquare, PenTool, Workflow, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { ChatKindIcon, chatKindName, chatRoute } from '../lib/chatKind';
import { when } from '../lib/format';
import { MODES } from '../lib/stages';
import { useStore } from '../lib/store';
import { ChatTitleText } from '../components/ChatTitle';
import { bridge } from '../lib/api';
import { shortcutLabel, withShortcut, type ShortcutId } from '../lib/shortcuts';
import { triggerShortcut } from '../lib/shortcutBus';
import { projectName } from './projects/common';

/** Карточка — одна большая кнопка: значок, стрелка, название и описание внизу. */
function Card({
  kind,
  title,
  desc,
  icon,
  shortcut,
  onOpen,
}: {
  kind: 'task' | 'chat' | 'design' | 'canvas';
  title: string;
  desc: string;
  icon: ReactNode;
  shortcut: ShortcutId;
  onOpen: () => void;
}) {
  const mac = bridge.platform === 'darwin';
  return (
    <button type="button" className={`home-card is-${kind}`} title={withShortcut(title, shortcut, mac)} onClick={onOpen}>
      <span className="home-card-icon">{icon}</span>
      <kbd className="home-card-kbd" aria-hidden>
        {shortcutLabel(shortcut, mac)}
      </kbd>
      <ArrowRight size={18} className="home-card-go" />
      <span className="home-card-text">
        <strong>{title}</strong>
        <span>{desc}</span>
      </span>
    </button>
  );
}

export function HomeScreen() {
  const { state, go } = useStore();
  const project = state.view.name === 'home' ? state.view.project : undefined;
  const inScope = (p?: string) => !project || p === project;
  const waiting = state.runs.filter((r) => r.status === 'waiting' && inScope(r.projectPath));
  // «Продолжить» — последние прогоны и чаты вместе, свежие сверху.
  const recent = [
    ...state.runs.map((r) => ({
      kind: 'run' as const,
      id: r.id,
      title: r.title,
      at: r.updatedAt,
      project: r.projectPath,
      mode: r.mode,
      titling: false,
      chat: undefined,
    })),
    ...state.chats.map((c) => ({
      kind: 'chat' as const,
      id: c.id,
      title: c.title,
      at: c.activeAt ?? c.updatedAt,
      project: c.projectPath,
      mode: undefined,
      titling: c.titling,
      chat: c,
    })),
  ]
    .filter((it) => inScope(it.project))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, project ? 5 : 3);
  return (
    <div className="screen home">
      <div className="home-inner">
        {project && (
          <nav className="home-scope" aria-label="Проект">
            <button
              type="button"
              className="home-scope-project"
              title={`${project}\nОткрыть страницу проекта`}
              onClick={() => go({ name: 'project', path: project })}
            >
              <FolderGit2 size={14} aria-hidden />
              {projectName(project)}
            </button>
            <button
              type="button"
              className="home-scope-clear"
              aria-label="Без привязки к проекту"
              title="Без привязки к проекту"
              onClick={() => go({ name: 'home' })}
            >
              <X size={13} />
            </button>
          </nav>
        )}
        <h1 className="home-title">Что делаем?</h1>
        <div className="home-cards">
          <Card
            kind="chat"
            title="Новый чат"
            desc="Простые задачи, вопросы по проекту и удобная вёрстка — сразу с агентом."
            icon={<MessageSquare size={26} />}
            shortcut="newChat"
            onOpen={() => go({ name: 'chat', project })}
          />
          <Card
            kind="task"
            title="Создать задачу"
            desc="Сложные задачи: агенты доводят их до результата и показывают каждый шаг."
            icon={<Workflow size={26} />}
            shortcut="newTask"
            onOpen={() => go({ name: 'new', project })}
          />
          <Card
            kind="design"
            title="Новый дизайн"
            desc="Создание дизайна: правите сами или вместе с агентом, потом верстаете по нему."
            icon={<PenTool size={26} />}
            shortcut="newDesign"
            onOpen={() => go({ name: 'design', project })}
          />
          <Card
            kind="canvas"
            title="Новая доска"
            desc="Документы, прототипы и материалы на одном полотне — агент работает прямо на нём."
            icon={<LayoutDashboard size={26} />}
            shortcut="newCanvas"
            onOpen={() => go({ name: 'canvas', project })}
          />
        </div>
        {/* Проект — реже, чем чат и задача: строкой под карточками, открывает мастер «папка → сканирование → готово». */}
        {!project && (
          <button type="button" className="home-project" onClick={() => go({ name: 'addProject' })}>
            <span className="home-project-icon">
              <FolderPlus size={16} />
            </span>
            <span className="home-project-text">
              <strong>Новый проект</strong>
              <span>Папка, сканирование — и можно работать</span>
            </span>
            <ArrowRight size={15} className="home-project-go" />
          </button>
        )}
        <p className="home-keys">
          <button type="button" className="link" onClick={() => triggerShortcut('palette')}>
            <kbd>{shortcutLabel('palette', bridge.platform === 'darwin')}</kbd> команды и поиск
          </button>
          <button type="button" className="link" onClick={() => triggerShortcut('help')}>
            <kbd>{shortcutLabel('help', bridge.platform === 'darwin')}</kbd> все горячие клавиши
          </button>
        </p>
        {waiting.length > 0 && (
          <button type="button" className="home-waiting" onClick={() => go({ name: 'run', runId: waiting[0].id })}>
            <span className="home-waiting-dot" />
            {waiting.length === 1 ? `Ждёт вашего решения: ${waiting[0].title}` : `Ждут вашего решения: ${waiting.length}`}
            <ArrowRight size={14} />
          </button>
        )}
        {recent.length > 0 && (
          <section className="home-recent" aria-label="Продолжить">
            <h2>Продолжить</h2>
            <ul>
              {recent.map((it) => (
                <li key={`${it.kind}:${it.id}`}>
                  <button type="button" onClick={() => go(it.chat ? chatRoute(it.chat) : { name: 'run', runId: it.id })}>
                    <span className={`home-recent-kind is-${it.kind}`}>
                      {it.chat ? <ChatKindIcon c={it.chat} /> : <Workflow size={14} />}
                    </span>
                    <ChatTitleText className="home-recent-title" title={it.title} titling={it.titling} />
                    <span className="home-recent-sub">
                      {it.project ? projectName(it.project) : 'без проекта'} ·{' '}
                      {it.chat ? chatKindName(it.chat) : (MODES.find((m) => m.id === (it.mode ?? 'task'))?.title ?? 'Задача')} ·{' '}
                      {when(it.at)}
                    </span>
                    <ChevronRight size={14} className="home-recent-go" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

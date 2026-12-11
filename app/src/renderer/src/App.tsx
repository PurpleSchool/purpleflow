import { useEffect, useRef, useState } from 'react';
import { applyTheme } from './lib/theme';
import { Sidebar } from './components/Sidebar';
import { WhatsNewHost } from './components/WhatsNew';
import { useActions, useStore } from './lib/store';
import { NewTaskScreen } from './screens/NewTask';
import { ProjectScreen } from './screens/projects/ProjectScreen';
import { ProjectsScreen } from './screens/projects/ProjectsScreen';
import { HomeScreen } from './screens/Home';
import { RunScreen } from './screens/Run';
import { SettingsScreen } from './screens/settings/SettingsScreen';
import { WelcomeScreen } from './screens/Welcome';
import { startDesignRenderService } from './lib/designRender';
import { DesignScreen } from './screens/Design';
import { CanvasScreen } from './screens/Canvas';
import { ChatScreen } from './screens/Chat';
import { FirstProjectScreen } from './screens/FirstProject';
import { bridge } from './lib/api';
import { ChatWebHost } from './components/ChatWebHost';
import { dropChat, getAllChatWebIds, isRunOwner } from './lib/chatWeb';
import { dropChatTerminals, getAllTermChatIds } from './lib/terminals';
import { CommandPalette } from './components/CommandPalette';
import { ShortcutsHelp } from './components/ShortcutsHelp';
import { contextProject, matchPane, matchShortcut, yieldsTo, type ShortcutId } from './lib/shortcuts';
import { requestHistorySearch } from './lib/historySearch';
import { onShortcut, triggerPane } from './lib/shortcutBus';

const SIDEBAR_KEY = 'purpleflow.sidebarCollapsed';

export function App() {
  const { state } = useStore();
  const v = state.view;
  // Чат удалили — закрываем вкладки его браузера.
  useEffect(() => {
    const ids = new Set(state.chats.map((c) => c.id));
    for (const id of getAllChatWebIds()) if (!isRunOwner(id) && !ids.has(id)) dropChat(id);
    for (const id of getAllTermChatIds()) if (!ids.has(id)) dropChatTerminals(id);
  }, [state.chats]);
  const viewKey =
    v.name === 'chat'
      ? // Новый чат из разных проектов — разные экраны: иначе проект первого так и останется выбранным.
        `chat:${v.chatId ?? `new:${v.project ?? ''}`}`
      : v.name === 'design' || v.name === 'canvas'
        ? `${v.name}:${v.chatId ?? `new:${v.project ?? ''}`}`
        : v.name === 'run'
          ? `run:${v.runId}`
          : v.name === 'project'
            ? `project:${v.path}`
            : v.name === 'new'
              ? `new:${v.project ?? ''}`
              : v.name;
  const [fullscreen, setFullscreen] = useState(false);
  // preload старше окна (горячая перезагрузка в разработке) — сигнала нет, подложка просто остаётся.
  useEffect(() => bridge.onFullscreen?.(setFullscreen), []);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggle = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem(SIDEBAR_KEY, c ? '0' : '1');
      } catch {
        /* без памяти о панели */
      }
      return !c;
    });
  const { go } = useActions();
  // Тема фона меняется в настройках — окно перекрашивается сразу.
  const theme = state.settings?.windowTheme;
  useEffect(() => {
    if (theme) applyTheme(theme);
  }, [theme]);
  // Скриншоты и экспорт макетов для агента (MCP дизайна) рисует окно — тем же движком, что холст.
  useEffect(() => startDesignRenderService(), []);
  // Звук внимания (прогон ждёт решения, готов или упал) и переход к прогону по клику на уведомление.
  useEffect(() => {
    const offChime = bridge.onChime(chime);
    const offGo = bridge.onGo((runId) => go({ name: 'run', runId }));
    return () => {
      offChime();
      offGo();
    };
  }, [go]);

  // Горячие клавиши окна (реестр — lib/shortcuts): палитра команд, справка, создание, навигация.
  const [overlay, setOverlay] = useState<'palette' | 'help' | null>(null);
  const actions: Record<ShortcutId, () => void> = {
    palette: () => setOverlay((o) => (o === 'palette' ? null : 'palette')),
    help: () => setOverlay((o) => (o === 'help' ? null : 'help')),
    settings: () => go({ name: 'settings' }),
    newChat: () => go({ name: 'chat', project: contextProject(state.view, state.chats, state.runs) }),
    newTask: () => go({ name: 'new', project: contextProject(state.view, state.chats, state.runs) }),
    newDesign: () => go({ name: 'design', project: contextProject(state.view, state.chats, state.runs) }),
    newCanvas: () => go({ name: 'canvas', project: contextProject(state.view, state.chats, state.runs) }),
    toggleSidebar: () => toggle(),
    search: () => {
      // Поиск живёт в развёрнутой панели: свёрнута — сначала раскрываем.
      if (collapsed) toggle();
      requestHistorySearch();
    },
  };
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  useEffect(() => onShortcut((id) => actionsRef.current[id]()), []);
  const onboarding = v.name === 'welcome' || v.name === 'start';
  useEffect(() => {
    if (onboarding) return;
    const mac = bridge.platform === 'darwin';
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      // Чужое модальное окно (диалог подписки, подтверждение) — клавиши окна не уводят из-под него.
      // ⌘B работает и над ним, как раньше: диалог из боковой панели закрывается вместе с ней.
      const modal = document.querySelector('[aria-modal]:not(.palette):not(.keys-help), dialog[open]');
      // ⌘1…⌘8 — вкладки правой панели чата; откроет их полоса, если она на экране.
      const pane = matchPane(e);
      if (pane) {
        if (modal || yieldsTo(target, 'pane', mac, e.ctrlKey)) return;
        e.preventDefault();
        setOverlay(null);
        triggerPane(pane);
        return;
      }
      const id = matchShortcut(e);
      if (!id || yieldsTo(target, id, mac, e.ctrlKey)) return;
      if (modal && id !== 'help' && id !== 'toggleSidebar') return;
      e.preventDefault();
      // Палитра и справка закрываются, когда действие уводит на другой экран.
      if (id !== 'palette' && id !== 'help') setOverlay(null);
      else if (overlayRef.current && overlayRef.current !== id) setOverlay(null);
      actionsRef.current[id]();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onboarding]);

  // Экран входа при первом запуске — на всё окно, без боковой панели.
  // Онбординг первого проекта — так же на всё окно: при первом запуске это главный шаг.
  if (v.name === 'welcome' || v.name === 'start') {
    return (
      <div className={`app app-onboard os-${bridge.platform}`}>{v.name === 'welcome' ? <WelcomeScreen /> : <FirstProjectScreen />}</div>
    );
  }

  return (
    <div
      className={`app os-${bridge.platform} ${collapsed ? 'is-collapsed' : ''} ${fullscreen ? 'is-fullscreen' : ''} ${v.name === 'design' && v.chatId ? 'is-design' : ''} ${v.name === 'canvas' && v.chatId ? 'is-canvas' : ''}`}
    >
      <Sidebar collapsed={collapsed} onToggle={toggle} />
      {/* Вкладки браузера чатов: живут здесь, панель «Браузер» только показывает их на своём месте. */}
      <ChatWebHost />
      <main className="main">
        {/* Полоса сверху вместо заголовка окна: за неё окно перетаскивается. */}
        <div className="main-drag drag" aria-hidden />
        <div className="screen-enter" key={viewKey}>
          {v.name === 'new' && (
            <NewTaskScreen
              key={v.draft ? `draft-${v.draft.task.length}` : v.review ? `review-${JSON.stringify(v.review)}` : 'new'}
              initialProject={v.project ?? v.draft?.projectPath}
              draft={v.draft}
              review={v.review}
            />
          )}
          {v.name === 'home' && <HomeScreen />}
          {v.name === 'projects' && <ProjectsScreen />}
          {v.name === 'addProject' && <FirstProjectScreen mode="add" />}
          {v.name === 'project' && <ProjectScreen path={v.path} initialTab={v.tab} />}
          {v.name === 'run' && <RunScreen runId={v.runId} />}
          {v.name === 'settings' && <SettingsScreen />}
          {v.name === 'chat' && <ChatScreen chatId={v.chatId} initialProject={v.project} initialText={v.text} />}
          {v.name === 'design' && <DesignScreen chatId={v.chatId} initialProject={v.project} />}
          {v.name === 'canvas' && <CanvasScreen chatId={v.chatId} initialProject={v.project} />}
        </div>
      </main>
      <WhatsNewHost />
      {overlay === 'palette' && <CommandPalette actions={actions} onClose={() => setOverlay(null)} />}
      {overlay === 'help' && <ShortcutsHelp onClose={() => setOverlay(null)} />}
    </div>
  );
}

/** Короткий мягкий двухтоновый сигнал без звуковых файлов. */
function chime() {
  try {
    const ctx = new AudioContext();
    const now = ctx.currentTime;
    for (const [i, f] of [880, 1318.5].entries()) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      const t = now + i * 0.14;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.18, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.55);
    }
    setTimeout(() => void ctx.close(), 1200);
  } catch {
    /* без звука */
  }
}

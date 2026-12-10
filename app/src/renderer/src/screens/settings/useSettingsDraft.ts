// Черновики моделей и путей сохраняются при подтверждении поля.
import type { AgentKind, ConnectionCheck, Models, ToolName } from '@purpleflow/core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PublicSettings, SettingsPatch } from '../../../../shared/ipc';
import { useToast } from '../../components/Toast';
import { bridge } from '../../lib/api';
import { useStore } from '../../lib/store';
import { restrictAgents } from '../../lib/presets';
import { enabledList, TOOL_NAMES, toolNeeded } from '../../lib/tools';
import { setupStep } from '../../lib/setupUsage';

export type SettingsDraft = ReturnType<typeof useSettingsDraft>;

type ModelPatch = Pick<
  SettingsPatch,
  | 'models'
  | 'efforts'
  | 'agents'
  | 'enabledAgents'
  | 'agentTimeoutMin'
  | 'testTimeoutMin'
  | 'designCompactK'
  | 'maxParallel'
  | 'userConfig'
  | 'claudeAuth'
>;

const emptyModels: Models = { planner: '', executor: '', reviewer: '', visual: '', manager: '', scan: '' };
const initialAgents: PublicSettings['agents'] = { planner: 'claude', executor: 'claude', reviewer: 'codex' };
const TOOLS_TOAST = 'tool-settings-saved';
type ToolPaths = PublicSettings['toolPaths'];

export function useSettingsDraft() {
  const { state, saveSettings, refreshTools } = useStore();
  const s = state.settings;
  const pendingWrite = useRef<ModelPatch | null>(null);
  // Последняя запись, которая дошла до диска, хотя её уже перекрыла следующая.
  const savedWrite = useRef<ModelPatch | null>(null);
  const [pending, setPending] = useState<ModelPatch | null>(null);
  const [modelSave, setModelSave] = useState<'idle' | 'saving' | 'error'>('idle');
  const { showToast, dismissToast } = useToast();
  const models = { ...(s?.models ?? emptyModels), ...pending?.models };
  const agents = { ...(s?.agents ?? initialAgents), ...pending?.agents };
  const efforts = { ...s?.efforts, ...pending?.efforts };
  const agentTimeout = pending?.agentTimeoutMin ?? s?.agentTimeoutMin ?? 30;
  const testTimeout = pending?.testTimeoutMin ?? s?.testTimeoutMin ?? 10;
  const parallel = pending?.maxParallel ?? s?.maxParallel ?? 2;
  const compactK = pending?.designCompactK ?? s?.designCompactK ?? 200;
  const savedPaths = useRef(s?.toolPaths);
  const pendingPaths = useRef<ToolPaths | null>(null);
  const pathWrite = useRef<Promise<void> | null>(null);
  const [pathPatch, setPathPatch] = useState<ToolPaths | null>(null);
  const [pathSave, setPathSave] = useState<'idle' | 'saving' | 'error'>('idle');
  const [checking, setChecking] = useState(false);
  const [checks, setChecks] = useState<ConnectionCheck[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savingEnabled, setSavingEnabled] = useState(false);

  const paths = { ...s?.toolPaths, ...pathPatch };
  useLayoutEffect(() => {
    savedPaths.current = s?.toolPaths;
  }, [s?.toolPaths]);

  const notifyToolsSaved = () => showToast({ id: TOOLS_TOAST, tone: 'success', title: 'Сохранено', description: 'Настройки инструментов' });

  const saveModels = async (patch: ModelPatch, source: 'field' | 'preset' | 'tools' = 'field') => {
    // Main пишет настройки синхронно. Каждый запрос включает неподтверждённые правки: следующая запись повторит их даже после ошибки.
    const prev = pendingWrite.current;
    const next = {
      ...prev,
      ...patch,
      models: { ...prev?.models, ...patch.models },
      agents: { ...prev?.agents, ...patch.agents },
      efforts: { ...prev?.efforts, ...patch.efforts },
    };
    pendingWrite.current = next;
    setPending(next);
    setModelSave('saving');
    try {
      await saveSettings(next);
      savedWrite.current = next;
      if (pendingWrite.current === next) {
        pendingWrite.current = null;
        setPending(null);
        setModelSave('idle');
        if (source !== 'tools')
          showToast({ id: 'model-settings-saved', tone: 'success', title: 'Сохранено', description: 'Настройки моделей' });
      }
      return true;
    } catch {
      if (pendingWrite.current === next) {
        // В диалоге и на вкладке инструментов повтор контролирует вызывающий экран.
        // Предыдущая запись могла уже сохраниться — тогда откатываться не на что, ошибку не показываем.
        const retry = source === 'field' ? next : prev && prev !== savedWrite.current ? prev : null;
        pendingWrite.current = retry;
        setPending(retry);
        setModelSave(retry ? 'error' : 'idle');
        dismissToast('model-settings-saved');
      }
      return false;
    }
  };

  /** Повторить несохранённые правки моделей: перед «Готово» на первом запуске. */
  const flushModels = async () => (pendingWrite.current ? saveModels({}) : true);

  // Ушли из настроек с несохранённой правкой (запись упала или ещё идёт) — последняя попытка, а при сбое сообщаем.
  const unsaved = useRef({ saveSettings, showToast });
  unsaved.current = { saveSettings, showToast };
  useEffect(
    () => () => {
      const { saveSettings: write, showToast: toast } = unsaved.current;
      const fail = (description: string) => () => toast({ tone: 'error', title: 'Не удалось сохранить', description, durationMs: null });
      const models = pendingWrite.current;
      if (models) void write(models).catch(fail('Последние изменения моделей не сохранены — проверьте их в настройках'));
      const toolPaths = pendingPaths.current;
      if (toolPaths) void write({ toolPaths }).catch(fail('Пути к инструментам не сохранены — проверьте их в настройках'));
    },
    [],
  );

  const commitModel = (slot: keyof Models, value: string) => {
    // Enter подтверждает значение, а затем снимает фокус. Оба события могут прийти до ответа от main.
    if (value !== (pendingWrite.current?.models?.[slot] ?? s?.models[slot] ?? '')) void saveModels({ models: { [slot]: value } });
  };

  const writePaths = (patch: ToolPaths) => {
    const next = { ...pendingPaths.current, ...patch };
    pendingPaths.current = next;
    setPathPatch(next);
    setPathSave('saving');
    const write = async () => {
      try {
        const saved = await saveSettings({ toolPaths: next });
        if (pendingPaths.current === next) {
          savedPaths.current = saved.toolPaths;
          pendingPaths.current = null;
          setPathPatch(null);
          setPathSave('idle');
          setChecks(null);
          notifyToolsSaved();
          await refreshTools();
        }
      } catch {
        if (pendingPaths.current === next) {
          setPathSave('error');
          dismissToast(TOOLS_TOAST);
        }
      }
    };
    const request = write().finally(() => {
      if (pathWrite.current === request) pathWrite.current = null;
    });
    pathWrite.current = request;
    return request;
  };

  const commitPath = (tool: ToolName, value: string) => {
    const current = pendingPaths.current?.[tool] ?? savedPaths.current?.[tool] ?? '';
    if (value !== current) void writePaths({ [tool]: value });
  };

  const save = async () => {
    let request = pathWrite.current ?? (pendingPaths.current && writePaths(pendingPaths.current));
    // Пока проверяется CLI, пользователь может сохранить другой путь.
    while (request) {
      await request;
      request = pathWrite.current;
    }
    return pendingPaths.current === null;
  };
  const findTools = () => (pathWrite.current || pendingPaths.current ? save() : refreshTools());

  /** Дождаться сохранения пути и отправить агентам короткий запрос. */
  const check = async () => {
    if (!(await save())) return;
    setError(null);
    setChecking(true);
    setChecks(null);
    const firstRun = !s?.onboarded;
    if (firstRun) setupStep('check');
    try {
      const res = await bridge.core.testConnection();
      setChecks(res);
      if (firstRun && res.some((c) => !c.ok)) setupStep('check', 'check');
    } catch (e) {
      if (firstRun) setupStep('check', 'check');
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };

  const enabled = enabledList(s?.enabledAgents);
  /** Агенты идут через AI-прокси: есть включённый ключ. */
  const proxyOn = Boolean(s?.proxy.hasKey && s.proxy.enabled);
  /**
   * Включить или выключить CLI — сразу, вместе с ролями: роли выключенного переходят на оставшийся.
   * Пересчитываем черновик, а не сохранённое, чтобы не потерять несохранённые правки ролей.
   */
  const setEnabled = async (next: AgentKind[]) => {
    if (!next.length) return;
    const moved = restrictAgents(next, agents, models, proxyOn);
    setSavingEnabled(true);
    setError(null);
    try {
      if (await saveModels({ enabledAgents: next, agents: moved.agents, models: moved.models }, 'tools')) {
        setChecks(null);
        notifyToolsSaved();
      } else {
        setError('Не удалось изменить список агентов');
        dismissToast(TOOLS_TOAST);
      }
    } finally {
      setSavingEnabled(false);
    }
  };

  const tools = state.tools;
  const claudeFound = Boolean(tools?.claude.path && !tools.claude.error);
  const found = (a: AgentKind) => Boolean(tools?.[a].path && !tools[a].error);
  // Без явного выбора: визуальная проверка — claude; менеджер и сканирование — первый включённый и найденный (claude, codex, opencode).
  const autoAgent: AgentKind = (tools && enabled.find(found)) || enabled[0];
  const visualAgent = agents.visual ?? (enabled.includes('claude') ? 'claude' : enabled[0]);
  const managerAgent = agents.manager ?? autoAgent;
  const scanAgent = agents.scan ?? autoAgent;
  const pickAgent = (id: keyof Models, a: AgentKind) => {
    const current = id === 'visual' ? visualAgent : id === 'manager' ? managerAgent : id === 'scan' ? scanAgent : agents[id];
    // Менеджер и сканирование без явного выбора — «авто»: нажатие на текущий вариант закрепляет его.
    if (current === a && (id === 'manager' ? agents.manager : id === 'scan' ? agents.scan : true)) return;
    // Имя модели одного CLI другому не подходит — сбрасываем на модель по умолчанию.
    void saveModels({ agents: { [id]: a }, models: { [id]: '' } });
  };

  const allFound = tools && TOOL_NAMES.every((t) => (tools[t].path && !tools[t].error) || !toolNeeded(t, agents, enabled));

  return {
    models,
    commitModel,
    efforts,
    agents,
    modelSave,
    claudeAuth: pending?.claudeAuth ?? s?.claudeAuth,
    saveModels,
    flushModels,
    paths,
    commitPath,
    findTools,
    pathSave,
    agentTimeout,
    testTimeout,
    parallel,
    compactK,
    userConfig: pending?.userConfig ?? s?.userConfig ?? false,
    error,
    setError,
    save,
    checking,
    checks,
    setChecks,
    check,
    claudeFound,
    enabled,
    proxyOn,
    setEnabled,
    savingEnabled,
    visualAgent,
    managerAgent,
    scanAgent,
    pickAgent,
    allFound,
  };
}

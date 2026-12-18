import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInside } from './files.js';
import { migrateRun } from './migrate.js';
import { trace } from './trace.js';
import { normalizeHistoryOrg, type HistoryOrg, type ManagerMessage, type ProjectConfig, type RunFile, type RunSummary } from './types.js';
import { runProcessGroups } from './run-processes.js';

interface IndexEntry {
  id: string;
  runJsonPath: string;
  createdAt: string;
}

export function writeAtomic(file: string, data: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (e) {
    // Недописанный tmp (например, при заполненном диске) не оставляем рядом с файлом.
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Источник правды — openspec/changes/<id>/run.json внутри worktree.
 * В каталоге данных приложения храним только индекс путей (для истории) и логи агентов.
 */
export class RunStore {
  private indexFile: string;
  private logsDir: string;
  private logFailed = false;

  constructor(private dataDir: string) {
    this.indexFile = path.join(dataDir, 'runs.json');
    this.logsDir = path.join(dataDir, 'logs');
    fs.mkdirSync(this.logsDir, { recursive: true });
  }

  /**
   * Каталог для новых рабочих копий. На macOS данные лежат в «Application Support» — с пробелом, а на нём падают
   * сборщики, которые склеивают путь в URI без экранирования (CocoaPods у React Native, issue #92). Тогда копии
   * уходят в ~/.purpleflow: в имени — хэш каталога данных, чтобы dev-сборка и e2e не делили копии с основной.
   */
  worktreesDir(homeDir = os.homedir()): string {
    const own = path.join(this.dataDir, 'worktrees');
    if (!/\s/.test(own)) return own;
    const tag = crypto.createHash('sha1').update(path.resolve(this.dataDir)).digest('hex').slice(0, 8);
    const spaceless = path.join(homeDir, '.purpleflow', `worktrees-${tag}`);
    // Пробел и в домашнем каталоге (Windows: «C:\Users\Имя Фамилия») — переезжать некуда.
    return /\s/.test(spaceless) ? own : spaceless;
  }

  /** Рабочая копия наша — в каталоге для новых или в прежнем: прогоны до переезда остались на своих местах. */
  ownsWorktree(p: string, homeDir = os.homedir()): boolean {
    return [this.worktreesDir(homeDir), path.join(this.dataDir, 'worktrees')].some((d) => isInside(d, p));
  }

  /** Все каталоги с нашими рабочими копиями — для поиска брошенных. */
  worktreeRoots(homeDir = os.homedir()): string[] {
    return [...new Set([this.worktreesDir(homeDir), path.join(this.dataDir, 'worktrees')])];
  }

  private readIndex(): IndexEntry[] {
    if (!fs.existsSync(this.indexFile)) return [];
    try {
      return JSON.parse(fs.readFileSync(this.indexFile, 'utf8')) as IndexEntry[];
    } catch (e) {
      // Следующая запись перезапишет индекс — битый откладываем рядом, чтобы прогоны можно было вернуть руками.
      const aside = `${this.indexFile}.broken-${Date.now()}`;
      try {
        fs.copyFileSync(this.indexFile, aside);
      } catch {
        /* копия не удалась — хотя бы запись в журнале */
      }
      trace('store: runs.json', `${(e as Error).message}; копия — ${aside}`);
      return [];
    }
  }

  private writeIndex(list: IndexEntry[]) {
    writeAtomic(this.indexFile, JSON.stringify(list, null, 2));
  }

  static runJsonPath(run: RunFile): string {
    return run.archivedPath ?? path.join(run.worktreePath, 'openspec', 'changes', run.changeId, 'run.json');
  }

  /** Копия run.json в данных приложения: в режиме «ветка» основной файл пропадает, когда пользователь переключает ветку. */
  private backupPath(id: string): string {
    return path.join(this.dataDir, 'runs', `${id}.json`);
  }

  /**
   * В режиме «ветка» run.json в проекте живёт только до коммита прогона (и вовсе не пишется в быстрой правке):
   * иначе рабочая копия пользователя остаётся грязной. Дальше — только копия в данных приложения.
   */
  static inProject(run: RunFile): boolean {
    if (run.worktreeRemoved || run.workspacePending) return false;
    return !(run.workspace === 'branch' && (run.mode === 'quick' || run.commit));
  }

  save(run: RunFile): void {
    run.updatedAt = new Date().toISOString();
    const json = JSON.stringify(run, null, 2) + '\n';
    fs.mkdirSync(path.join(this.dataDir, 'runs'), { recursive: true });
    writeAtomic(this.backupPath(run.id), json);
    const file = RunStore.inProject(run) ? RunStore.runJsonPath(run) : this.backupPath(run.id);
    if (file !== this.backupPath(run.id)) writeAtomic(file, json);
    const index = this.readIndex();
    const entry = index.find((e) => e.id === run.id);
    if (entry) entry.runJsonPath = file;
    else index.unshift({ id: run.id, runJsonPath: file, createdAt: run.createdAt });
    this.writeIndex(index);
  }

  load(id: string): RunFile | null {
    const entry = this.readIndex().find((e) => e.id === id);
    if (!entry) return null;
    return this.readOf(entry);
  }

  /**
   * Сперва копия в данных приложения: save пишет её всегда, а файл в рабочей копии может править агент,
   * и из него нельзя брать команды и пути. Он — для старых прогонов, у которых копии ещё нет.
   */
  private readOf(e: { id: string; runJsonPath: string }): RunFile | null {
    return this.readFile(this.backupPath(e.id)) ?? this.readFile(e.runJsonPath);
  }

  /** Все сохранённые прогоны, даже если индекс битый или потерян. */
  allBackups(): RunFile[] {
    const dir = path.join(this.dataDir, 'runs');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
    return files.map((f) => this.readFile(path.join(dir, f))).filter((r): r is RunFile => Boolean(r));
  }

  private readFile(file: string): RunFile | null {
    if (!fs.existsSync(file)) return null;
    try {
      return migrateRun(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (e) {
      trace(`store: ${file}`, e);
      return null;
    }
  }

  list(): RunSummary[] {
    return this.readIndex().map((e) => {
      const r = this.readOf(e);
      if (!r) {
        return {
          id: e.id,
          title: 'run.json не найден',
          changeId: '',
          projectPath: '',
          branch: '',
          status: 'stopped',
          next: 'plan',
          createdAt: e.createdAt,
          updatedAt: e.createdAt,
          runJsonPath: e.runJsonPath,
          implAttemptsUsed: 0,
          totals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          missing: true,
        } satisfies RunSummary;
      }
      return {
        id: r.id,
        title: r.title,
        changeId: r.changeId,
        projectPath: r.projectPath,
        branch: r.branch,
        status: r.status,
        next: r.next,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        runJsonPath: e.runJsonPath,
        implAttemptsUsed: r.implAttemptsUsed,
        totals: r.totals,
        mode: r.mode,
      };
    });
  }

  remove(id: string): void {
    this.writeIndex(this.readIndex().filter((e) => e.id !== id));
  }

  /** Копия документов изменения OpenSpec, когда openspec/ не коммитится: после удаления копии прогона их больше нигде нет. */
  specsCopyDir(id: string): string {
    return path.join(this.dataDir, 'specs', id);
  }

  /** Всё, что прогон хранит в данных приложения: индекс, копия run.json, документы изменения, лог, PID-файлы. */
  forget(id: string): void {
    this.remove(id);
    fs.rmSync(this.specsCopyDir(id), { recursive: true, force: true });
    for (const f of [this.backupPath(id), this.logFile(id), this.chatFile(id), ...runProcessGroups(id).map((group) => this.pidFile(group))])
      fs.rmSync(f, { force: true });
  }

  private pidFile(group: string): string {
    // «:» в имени файла на NTFS означал бы альтернативный поток, а не файл.
    return path.join(this.dataDir, 'pids', `${group.replaceAll(':', '%3A')}.json`);
  }

  readPids(group: string): number[] {
    try {
      return JSON.parse(fs.readFileSync(this.pidFile(group), 'utf8')) as number[];
    } catch {
      return [];
    }
  }

  /** Когда файл PID записан в последний раз (мс); undefined — файла нет. */
  pidsTime(group: string): number | undefined {
    return fs.statSync(this.pidFile(group), { throwIfNoEntry: false })?.mtimeMs;
  }

  writePids(group: string, pids: number[]): void {
    if (pids.length) writeAtomic(this.pidFile(group), JSON.stringify(pids));
    else fs.rmSync(this.pidFile(group), { force: true });
  }

  private historyOrgFile(): string {
    return path.join(this.dataDir, 'history-folders.json');
  }

  /** Папки и закреплённые записи истории; файла нет или он испорчен — пусто. */
  readHistoryOrg(): HistoryOrg {
    try {
      return normalizeHistoryOrg(JSON.parse(fs.readFileSync(this.historyOrgFile(), 'utf8')));
    } catch {
      return normalizeHistoryOrg(null);
    }
  }

  writeHistoryOrg(org: unknown): HistoryOrg {
    const clean = normalizeHistoryOrg(org);
    writeAtomic(this.historyOrgFile(), JSON.stringify(clean, null, 2));
    return clean;
  }

  private projectsFile(): string {
    return path.join(this.dataDir, 'projects.json');
  }

  /** Настройки проектов по абсолютному пути корня репозитория. */
  readProjects(): Record<string, ProjectConfig> {
    try {
      return JSON.parse(fs.readFileSync(this.projectsFile(), 'utf8')) as Record<string, ProjectConfig>;
    } catch {
      return {};
    }
  }

  writeProject(repo: string, cfg: ProjectConfig): void {
    const all = this.readProjects();
    all[repo] = cfg;
    writeAtomic(this.projectsFile(), JSON.stringify(all, null, 2));
  }

  removeProject(repo: string): void {
    const all = this.readProjects();
    delete all[repo];
    writeAtomic(this.projectsFile(), JSON.stringify(all, null, 2));
  }

  /** Чат менеджера прогона — отдельно от run.json: тот целиком уходит в окно при каждом изменении. */
  chatFile(id: string): string {
    return path.join(this.dataDir, 'manager', `${id}.json`);
  }

  readChat(id: string): ManagerMessage[] {
    try {
      return JSON.parse(fs.readFileSync(this.chatFile(id), 'utf8')) as ManagerMessage[];
    } catch {
      return [];
    }
  }

  writeChat(id: string, messages: ManagerMessage[]): void {
    writeAtomic(this.chatFile(id), JSON.stringify(messages, null, 2));
  }

  logFile(id: string): string {
    return path.join(this.logsDir, `${id}.log`);
  }

  /** Лог агента — не данные прогона: при сбое записи (диск заполнен) прогон не роняем, вывод всё равно уходит в окно. */
  appendLog(id: string, text: string): void {
    try {
      fs.appendFileSync(this.logFile(id), text);
      this.logFailed = false;
    } catch (e) {
      if (!this.logFailed) trace('appendLog', e);
      this.logFailed = true;
    }
  }

  readLog(id: string, maxBytes = 2 * 1024 * 1024): string {
    try {
      const file = this.logFile(id);
      const size = fs.statSync(file).size;
      if (size <= maxBytes) return fs.readFileSync(file, 'utf8');
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(maxBytes);
      fs.readSync(fd, buf, 0, maxBytes, size - maxBytes);
      fs.closeSync(fd);
      return buf.toString('utf8');
    } catch {
      return '';
    }
  }
}

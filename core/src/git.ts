import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FailureError } from './failure.js';
import { exec, run } from './proc.js';

/** Последние строки вывода git — суть ошибки без простыни. */
const tail = (t: string) =>
  t
    .trim()
    .split('\n')
    .filter((l) => l.trim())
    .slice(-3)
    .join(' ');

interface Hunk {
  old: [number, number];
  new: [number, number];
  lines: string[];
}

/** Строка «@@ -a,b +c,d @@» → диапазоны строк; пустой (b или d = 0) — точка [n, n]. */
const span = (start: number, count: number): [number, number] => (count === 0 ? [start, start] : [start, start + count - 1]);

/** Дифф одного файла → шапка (diff --git, index, ---, +++) и куски с их строками. */
export function parseHunks(diff: string): { header: string[]; hunks: Hunk[] } {
  const header: string[] = [];
  const hunks: Hunk[] = [];
  for (const line of diff.replace(/\n$/, '').split('\n')) {
    const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (m) hunks.push({ old: span(+m[1], m[2] == null ? 1 : +m[2]), new: span(+m[3], m[4] == null ? 1 : +m[4]), lines: [line] });
    else if (hunks.length) hunks[hunks.length - 1].lines.push(line);
    else if (line) header.push(line);
  }
  return { header, hunks };
}

const overlaps = (a: [number, number], b: [number, number]) => a[0] <= b[1] && b[0] <= a[1];
import type { DiffFile, DiffMedia } from './types.js';

/** Картинки и видео, которые окно умеет показать в диффе, — по расширению. */
const MEDIA: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
};
/** Больше — не тащим в окно: дифф ходит по IPC целиком. */
const MEDIA_LIMIT = { image: 8 * 1024 * 1024, video: 30 * 1024 * 1024 };

export function mediaType(file: string): string | null {
  return MEDIA[path.extname(file).slice(1).toLowerCase()] ?? null;
}

/** Обе версии медиафайла для диффа; null — это не картинка и не видео. */
function diffMedia(file: string, original: Buffer | null, modified: Buffer | null): DiffMedia | null {
  const type = mediaType(file);
  if (!type) return null;
  const limit = MEDIA_LIMIT[type.startsWith('video/') ? 'video' : 'image'];
  let tooLarge = false;
  const bytes = (b: Buffer | null) => {
    if (!b?.length) return undefined;
    if (b.length > limit) {
      tooLarge = true;
      return undefined;
    }
    return new Uint8Array(b.buffer, b.byteOffset, b.length);
  };
  const m: DiffMedia = { mime: type, original: bytes(original), modified: bytes(modified) };
  if (tooLarge) m.tooLarge = true;
  return m;
}

/** Очередь операций по worktree: дифф для окна и коммит стадии не должны одновременно брать index.lock. */
/** Вывод git status --porcelain -z: пути как есть, без кавычек; у переименования следом идёт старый путь. */
export function parseStatusZ(out: string): string[] {
  const parts = out.split('\0');
  const files: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].length < 4) continue;
    files.push(parts[i].slice(3));
    if (/[RC]/.test(parts[i].slice(0, 2))) i++;
  }
  return files;
}

const queues = new Map<string, Promise<unknown>>();
function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const k = path.resolve(key);
  const prev = queues.get(k) ?? Promise.resolve();
  const next = prev.then(fn);
  // Хвост очереди никогда не отклоняется: ошибку получает вызвавший, а тут она стала бы необработанной.
  const tail: Promise<unknown> = next
    .catch(() => {})
    .finally(() => {
      if (queues.get(k) === tail) queues.delete(k);
    });
  queues.set(k, tail);
  return next;
}

/** Ошибка переключения, когда незакоммиченные правки мешают: интерфейс по ней предлагает перенести их. */
export const SWITCH_DIRTY = 'Незакоммиченные правки помешают переключению: закоммитьте их или отмените, потом переключайтесь.';

export class Git {
  constructor(
    private bin: string,
    private env: NodeJS.ProcessEnv,
  ) {}

  /** git с повтором, если index.lock держит посторонний процесс (IDE, другой git). */
  private async git(cwd: string, args: string[], timeoutMs?: number): Promise<string> {
    for (let i = 0; ; i++) {
      try {
        return await exec(this.bin, args, cwd, this.env, timeoutMs);
      } catch (e) {
        if (i >= 5 || !String((e as Error).message).includes('index.lock')) throw e;
        await new Promise((r) => setTimeout(r, 400 * (i + 1)));
      }
    }
  }

  async isRepo(dir: string): Promise<boolean> {
    const r = await run(this.bin, ['rev-parse', '--is-inside-work-tree'], { cwd: dir, env: this.env, timeoutMs: 10_000 });
    return r.code === 0 && r.stdout.trim() === 'true';
  }

  async topLevel(dir: string): Promise<string> {
    return (await this.git(dir, ['rev-parse', '--show-toplevel'])).trim();
  }

  /** Корень репозитория, внутри которого лежит папка, — если сама папка не корень (подпапка чужого репозитория). */
  async enclosingRoot(dir: string): Promise<string | null> {
    const root = await this.topLevel(dir);
    // native раскрывает короткие имена Windows (RUNNER~1 → runneradmin): git отдаёт корень с полными именами,
    // и без этого сама папка-корень выглядела бы подпапкой чужого репозитория. Регистр на Windows не различается.
    const real = (p: string) => {
      let resolved: string;
      try {
        resolved = fs.realpathSync.native(p);
      } catch {
        resolved = path.resolve(p);
      }
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    return real(root) === real(dir) ? null : root;
  }

  /**
   * Сделать папку репозиторием с первым коммитом: git init (ветка main), .gitignore, если его нет, и коммит всего, что есть.
   * Уже репозиторий с коммитами — ничего не трогаем. Возвращает коммит.
   */
  async initRepo(dir: string, gitignore: string): Promise<string> {
    const own = (await this.isRepo(dir)) && !(await this.enclosingRoot(dir));
    if (own) {
      const head = await this.head(dir).catch(() => '');
      if (head) return head;
    } else {
      await this.git(dir, ['init', '-q']);
      // Без -b: старые git его не знают. Ветка ещё не родилась — просто называем её main.
      await this.git(dir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    }
    const ignore = path.join(dir, '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, gitignore);
    await this.git(dir, ['add', '-A'], 120_000);
    const identity = await this.identity(dir);
    await this.git(dir, [...identity, 'commit', '-q', '--allow-empty', '--no-verify', '-m', 'Первый коммит'], 120_000);
    return this.head(dir);
  }

  /**
   * Снимок рабочей копии отдельным коммитом поверх HEAD: правки, удаления и новые файлы (кроме игнорируемых).
   * Через временный индекс — индекс, файлы и ветки проекта не меняются; коммит ни на какую ветку не ставится.
   */
  async snapshotWorkingTree(repo: string, message: string): Promise<string> {
    const index = path.join(os.tmpdir(), `purpleflow-index-${process.pid}-${Date.now()}`);
    const env = {
      ...this.env,
      GIT_INDEX_FILE: index,
      GIT_AUTHOR_NAME: 'PurpleFlow',
      GIT_AUTHOR_EMAIL: 'purpleflow@localhost',
      GIT_COMMITTER_NAME: 'PurpleFlow',
      GIT_COMMITTER_EMAIL: 'purpleflow@localhost',
    };
    try {
      const head = await this.head(repo);
      await exec(this.bin, ['read-tree', head], repo, env, 60_000);
      await exec(this.bin, ['add', '-A'], repo, env, 120_000);
      const tree = (await exec(this.bin, ['write-tree'], repo, env, 60_000)).trim();
      return (await exec(this.bin, ['commit-tree', tree, '-p', head, '-m', message], repo, env, 60_000)).trim();
    } finally {
      fs.rmSync(index, { force: true });
    }
  }

  /** Общий предок двух коммитов — от него считается дифф ветки. */
  async mergeBase(repo: string, a: string, b: string): Promise<string> {
    return (await this.git(repo, ['merge-base', a, b])).trim();
  }

  /** Первый родитель коммита; у самого первого коммита его нет — null. */
  async parentOf(repo: string, hash: string): Promise<string | null> {
    const out = await run(this.bin, ['rev-parse', '--verify', '--quiet', `${hash}^1`], { cwd: repo, env: this.env, timeoutMs: 10_000 });
    return out.code === 0 ? out.stdout.trim() : null;
  }

  async head(dir: string): Promise<string> {
    return (await this.git(dir, ['rev-parse', 'HEAD'])).trim();
  }

  /**
   * Новая worktree на ветке purpleflow/<id> от HEAD пользователя.
   * Рабочая копия пользователя не меняется: ни checkout, ни stash.
   */
  async addWorktree(repo: string, worktreePath: string, branch: string, base: string): Promise<void> {
    fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
    await this.git(repo, ['worktree', 'add', '-b', branch, worktreePath, base], 120_000);
  }

  /** Worktree на уже существующей ветке (рабочая копия прогона удалена, а ветка осталась). */
  async addWorktreeAt(repo: string, worktreePath: string, branch: string): Promise<void> {
    fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
    await this.git(repo, ['worktree', 'prune']).catch(() => undefined);
    await this.git(repo, ['worktree', 'add', worktreePath, branch], 120_000);
  }

  async checkout(dir: string, branch: string): Promise<void> {
    await this.git(dir, ['checkout', branch]);
  }

  /** Подтянуть чужие коммиты в ветку PR (предложения ревьюера, правки на GitHub) — только перемоткой. */
  async pullFastForward(dir: string, branch: string): Promise<'updated' | 'same' | 'diverged' | 'no-remote'> {
    const before = await this.head(dir);
    try {
      await this.git(dir, ['fetch', 'origin', branch], 120_000);
    } catch {
      return 'no-remote';
    }
    try {
      await this.git(dir, ['merge', '--ff-only', 'FETCH_HEAD']);
    } catch {
      return 'diverged';
    }
    return (await this.head(dir)) === before ? 'same' : 'updated';
  }

  /** Влить ref в текущую ветку. Конфликты не отменяются — слияние остаётся незавершённым, файлы с маркерами. */
  async mergeRef(dir: string, ref: string, message: string): Promise<{ conflicts: string[]; changed: boolean }> {
    const before = await this.head(dir);
    const identity = await this.identity(dir);
    const r = await run(this.bin, [...identity, 'merge', '--no-ff', '--no-edit', '-m', message, ref], {
      cwd: dir,
      env: this.env,
      timeoutMs: 120_000,
    });
    if (r.code === 0) return { conflicts: [], changed: (await this.head(dir)) !== before };
    const u = await run(this.bin, ['diff', '--name-only', '--diff-filter=U'], { cwd: dir, env: this.env });
    const conflicts = u.stdout
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean);
    if (!conflicts.length)
      throw new FailureError('workspace', `git merge ${ref} не прошёл: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
    return { conflicts, changed: true };
  }

  async fetchRef(dir: string, ref: string): Promise<void> {
    await this.git(dir, ['fetch', 'origin', ref], 120_000);
  }

  /** Текущая ветка рабочей копии (null — detached HEAD). */
  async currentBranch(dir: string): Promise<string | null> {
    const r = await run(this.bin, ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: dir, env: this.env });
    return r.stdout.trim() || null;
  }

  /** Отпечаток состояния репозитория: HEAD и незакоммиченные изменения — сравнить «до» и «после», не меняя index. */
  async fingerprint(dir: string): Promise<string> {
    const head = (await this.git(dir, ['rev-parse', 'HEAD']).catch(() => '')).trim();
    const status = await this.git(dir, ['--no-optional-locks', 'status', '--porcelain']);
    return `${head}\n${status}`;
  }

  /** Незакоммиченные изменения рабочей копии, включая неотслеживаемые файлы. */
  /** Файлы рабочей копии: отслеживаемые и новые, без игнорируемых. */
  /** Отслеживаемые git файлы в этих каталогах (пути от корня). */
  async trackedIn(dir: string, paths: string[]): Promise<string[]> {
    const out = await this.git(dir, ['--no-optional-locks', 'ls-files', '-z', '--', ...paths]);
    return out.split('\0').filter(Boolean);
  }

  /**
   * Строка в .git/info/exclude: локальный .gitignore, который не коммитится и общий для всех worktree репозитория.
   * on=false убирает строку. Возвращает, изменился ли файл.
   */
  async setLocalExclude(dir: string, pattern: string, on: boolean): Promise<boolean> {
    const common = path.resolve(dir, (await this.git(dir, ['rev-parse', '--git-common-dir'])).trim());
    const file = path.join(common, 'info', 'exclude');
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const lines = text.split('\n');
    const has = lines.some((l) => l.trim() === pattern);
    if (has === on) return false;
    const next = on
      ? `${text}${text && !text.endsWith('\n') ? '\n' : ''}# PurpleFlow: спецификации только у разработчика\n${pattern}\n`
      : lines.filter((l) => l.trim() !== pattern && l.trim() !== '# PurpleFlow: спецификации только у разработчика').join('\n');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, next);
    return true;
  }

  async listFiles(dir: string): Promise<string[]> {
    const out = await this.git(dir, ['--no-optional-locks', 'ls-files', '--cached', '--others', '--exclude-standard', '-z']);
    return [...new Set(out.split('\0').filter(Boolean))];
  }

  /** Неотслеживаемые папки целиком (git сворачивает их в «папка/»), включая пустые; без игнорируемых. Пути без «/» на конце. */
  async untrackedDirs(dir: string): Promise<string[]> {
    const out = await this.git(dir, ['--no-optional-locks', 'ls-files', '--others', '--exclude-standard', '--directory', '-z']);
    return out
      .split('\0')
      .filter((p) => p.endsWith('/'))
      .map((p) => p.slice(0, -1));
  }

  /** Есть правки отслеживаемых файлов (новые файлы не в счёт: checkout их не трогает). */
  async hasTrackedChanges(dir: string): Promise<boolean> {
    return Boolean((await this.git(dir, ['status', '--porcelain', '--untracked-files=no'])).trim());
  }

  async dirtyFiles(dir: string): Promise<string[]> {
    return parseStatusZ(await this.git(dir, ['status', '--porcelain', '-z', '--untracked-files=all']));
  }

  /** Спрятать все незакоммиченные изменения, включая неотслеживаемые файлы; вернуть их — git stash pop. */
  async stashAll(dir: string, message: string): Promise<void> {
    await this.git(dir, ['stash', 'push', '--include-untracked', '-m', message], 60_000);
  }

  /** Автор коммита, если в репозитории он не настроен: коммит важнее красивой подписи. */
  private async identity(dir: string): Promise<string[]> {
    const hasUser = (await run(this.bin, ['config', 'user.email'], { cwd: dir, env: this.env })).stdout.trim();
    return hasUser ? [] : ['-c', 'user.name=PurpleFlow', '-c', 'user.email=purpleflow@localhost'];
  }

  /**
   * refs/stash один на все worktree репозитория: параллельные прогоны иначе брали бы чужую запись —
   * «верхняя после push» и номер stash@{n} верны, только пока никто другой не пишет.
   */
  private async stashLock(dir: string): Promise<string> {
    const common = (await this.git(dir, ['rev-parse', '--git-common-dir'])).trim();
    return `${path.resolve(dir, common)}#stash`;
  }

  /**
   * Пути из keep, которые действительно есть смысл исключать: игнорируемые и неотслеживаемые (.env) прятать
   * и так нечем — `--include-untracked` их не берёт, — а названный в exclude-pathspec такой путь валит
   * `git stash push` («The following paths are ignored…», код 1) и дерево остаётся неубранным.
   */
  private async stashKeeps(dir: string, keep: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const p of keep) {
      const tracked = await run(this.bin, ['ls-files', '--', p], { cwd: dir, env: this.env, timeoutMs: 10_000 });
      if (tracked.stdout.trim()) {
        out.push(p);
        continue;
      }
      const ignored = await run(this.bin, ['check-ignore', '-q', '--no-index', '--', p], {
        cwd: dir,
        env: this.env,
        timeoutMs: 10_000,
      });
      if (ignored.code !== 0) out.push(p);
    }
    return out;
  }

  /**
   * Спрятать изменения рабочей копии, кроме перечисленных путей (файлы прогона, .env), и вернуть ссылку на stash.
   * null — прятать нечего.
   */
  async stashExcept(dir: string, message: string, keep: string[]): Promise<string | null> {
    if (!(await this.dirtyFiles(dir)).length) return null;
    return serialized(await this.stashLock(dir), async () => {
      const status = (...spec: string[]) =>
        this.git(dir, [
          '--no-optional-locks',
          'status',
          '--porcelain',
          '-z',
          '--untracked-files=all',
          ...(spec.length ? ['--', ...spec] : []),
        ]);
      const before = (await this.git(dir, ['stash', 'list', '--format=%H'])).trim().split('\n')[0] ?? '';
      // Было ли что-то в индексе до push: если нет, после сбоя индекс можно смело вернуть к HEAD.
      const entries = (await status()).split('\0');
      const stagedBefore = entries.some((e) => e.length > 3 && e[0] !== ' ' && e[0] !== '?');
      // Файлы, помеченные «git add -N» (статус « A»), stash не берёт: «not uptodate. Cannot merge». Снимаем пометку —
      // файл снова просто новый, и --include-untracked прячет его, а apply возвращает.
      const intentToAdd = entries.filter((e) => e.startsWith(' A ')).map((e) => e.slice(3));
      for (let i = 0; i < intentToAdd.length; i += 500) {
        const chunk = intentToAdd.slice(i, i + 500).map((f) => `:(literal)${f}`);
        await this.git(dir, ['reset', '-q', '--', ...chunk], 60_000);
      }
      const excludes = (await this.stashKeeps(dir, keep)).map((k) => `:(glob,exclude)${k}`);
      const spec = ['.', ...excludes];
      try {
        await this.git(dir, ['stash', 'push', '--include-untracked', '-m', message, '--', ...spec], 60_000);
      } catch (e) {
        const top = (await this.git(dir, ['stash', 'list', '--format=%H']).catch(() => '')).trim().split('\n')[0] ?? '';
        if (!top || top === before) throw e;
        // push успел записать stash и упал позже. Успех — только если дерево (кроме keep) действительно чистое.
        if (!(await status(...spec).catch(() => 'unknown'))) return top;
        // Дерево не сброшено: правки на месте, git лишь переложил их в индекс («M », «A »). Запись дублирует рабочую
        // копию — убираем её из общего списка, иначе каждый сбой оставлял бы там копию всей работы; индекс
        // возвращаем, как был, и отдаём ошибку: «исходный код» не получен.
        const ref = (await this.git(dir, ['stash', 'list', '--format=%gd %H']).catch(() => ''))
          .trim()
          .split('\n')
          .find((l) => l.endsWith(` ${top}`))
          ?.split(' ')[0];
        if (ref) await this.git(dir, ['stash', 'drop', ref], 60_000).catch(() => {});
        if (!stagedBefore) await this.git(dir, ['reset', '-q'], 60_000).catch(() => {});
        throw e;
      }
      const top = (await this.git(dir, ['stash', 'list', '--format=%H'])).trim().split('\n')[0] ?? '';
      return top && top !== before ? top : null;
    });
  }

  /** Вернуть изменения из stash по ссылке и убрать его из списка. */
  async restoreStash(dir: string, sha: string): Promise<void> {
    return serialized(await this.stashLock(dir), async () => {
      await this.git(dir, ['stash', 'apply', sha], 60_000);
      const list = (await this.git(dir, ['stash', 'list', '--format=%gd %H'])).trim().split('\n');
      const ref = list.find((l) => l.endsWith(` ${sha}`))?.split(' ')[0];
      if (ref) await this.git(dir, ['stash', 'drop', ref]);
    });
  }

  /** Отменить все незакоммиченные изменения: правки отслеживаемых файлов и новые файлы. Игнорируемые (.env, node_modules) не трогаем. */
  async discardAll(dir: string): Promise<void> {
    await this.git(dir, ['reset', '--hard', 'HEAD'], 60_000);
    await this.git(dir, ['clean', '-fd'], 60_000);
  }

  /** Режим «ветка»: новая ветка от base прямо в рабочей копии пользователя. */
  async checkoutNewBranch(repo: string, branch: string, base: string): Promise<void> {
    await this.git(repo, ['checkout', '-b', branch, base], 60_000);
  }

  /** Дифф между двумя коммитами — для завершённого прогона, когда рабочая копия уже на другой ветке. */
  async diffCommits(repo: string, base: string, head: string, skip: (path: string) => boolean = () => false): Promise<DiffFile[]> {
    const out = await this.git(repo, ['diff', '--name-status', '-M', '-z', base, head]);
    const parts = out.split('\0').filter(Boolean);
    const files: DiffFile[] = [];
    for (let i = 0; i < parts.length;) {
      const code = parts[i++];
      const st = code[0] as DiffFile['status'];
      const oldPath = parts[i++];
      const newPath = st === 'R' ? parts[i++] : oldPath;
      if (skip(newPath)) continue;
      const original = st === 'A' ? '' : await this.show(repo, base, oldPath);
      const modified = st === 'D' ? '' : await this.show(repo, head, newPath);
      const binary = original.includes('\0') || modified.includes('\0');
      const media =
        binary && mediaType(newPath)
          ? diffMedia(
              newPath,
              st === 'A' ? null : await this.showBuffer(repo, base, oldPath),
              st === 'D' ? null : await this.showBuffer(repo, head, newPath),
            )
          : null;
      files.push({
        path: newPath,
        status: st === 'A' || st === 'M' || st === 'D' || st === 'R' ? st : 'M',
        original: binary ? '' : original,
        modified: binary ? '' : modified,
        binary,
        ...(st === 'R' && oldPath !== newPath ? { from: oldPath } : {}),
        ...(media ? { media } : {}),
      });
    }
    return files;
  }

  /** Файлы каталога в коммите (пути от корня репозитория). */
  async listAt(repo: string, rev: string, dir: string): Promise<string[]> {
    const r = await run(this.bin, ['ls-tree', '-r', '--name-only', rev, '--', dir], { cwd: repo, env: this.env, timeoutMs: 20_000 });
    return r.code === 0
      ? r.stdout
          .split('\n')
          .map((x) => x.trim())
          .filter(Boolean)
      : [];
  }

  /** Убрать worktree прогона (вместе с незакоммиченным в ней). */
  async removeWorktree(repo: string, worktreePath: string): Promise<void> {
    await run(this.bin, ['worktree', 'remove', '--force', worktreePath], { cwd: repo, env: this.env, timeoutMs: 60_000 });
    fs.rmSync(worktreePath, { recursive: true, force: true });
    await run(this.bin, ['worktree', 'prune'], { cwd: repo, env: this.env });
  }

  async deleteBranch(repo: string, branch: string): Promise<void> {
    await this.git(repo, ['branch', '-D', branch]);
  }

  async worktreeExists(repo: string, worktreePath: string): Promise<boolean> {
    if (!fs.existsSync(worktreePath)) return false;
    const out = await this.git(repo, ['worktree', 'list', '--porcelain']).catch(() => '');
    const norm = (p: string) => path.resolve(p).toLowerCase();
    return out.split('\n').some((l) => l.startsWith('worktree ') && norm(l.slice(9)) === norm(worktreePath));
  }

  /**
   * Дифф ветки против базового коммита, включая новые неотслеживаемые файлы.
   * Только читает: index не трогает — агент может в это время работать в той же рабочей копии.
   */
  diff(worktree: string, base: string, skip: (path: string) => boolean = () => false): Promise<DiffFile[]> {
    return serialized(worktree, () => this.diffUnsafe(worktree, base, skip));
  }

  /** Новые файлы, которых git ещё не видит, — без записи в index. */
  private async untracked(worktree: string): Promise<string[]> {
    const out = await this.git(worktree, ['--no-optional-locks', 'ls-files', '--others', '--exclude-standard', '-z']);
    return out.split('\0').filter(Boolean);
  }

  private async diffUnsafe(worktree: string, base: string, skip: (path: string) => boolean): Promise<DiffFile[]> {
    const tracked = await this.git(worktree, ['--no-optional-locks', 'diff', '--name-status', '-M', '-z', base]);
    const out = tracked + (await this.untracked(worktree)).map((f) => `A\0${f}\0`).join('');
    const parts = out.split('\0').filter(Boolean);
    const files: DiffFile[] = [];
    for (let i = 0; i < parts.length;) {
      const code = parts[i++];
      const st = code[0] as DiffFile['status'];
      let oldPath: string;
      let newPath: string;
      if (st === 'R') {
        oldPath = parts[i++];
        newPath = parts[i++];
      } else {
        oldPath = newPath = parts[i++];
      }
      if (skip(newPath)) continue;
      const original = st === 'A' ? '' : await this.show(worktree, base, oldPath);
      const full = path.join(worktree, newPath);
      // Новая папка-ссылка или вложенный репозиторий (create-next-app) — не файл: чтение уронило бы весь дифф.
      const kind = st === 'D' ? null : fs.lstatSync(full, { throwIfNoEntry: false });
      const notFile = Boolean(kind && !kind.isFile());
      const modified = kind?.isFile() ? fs.readFileSync(full, 'utf8') : '';
      const binary = notFile || original.includes('\0') || modified.includes('\0');
      const media =
        binary && !notFile && mediaType(newPath)
          ? diffMedia(
              newPath,
              st === 'A' ? null : await this.showBuffer(worktree, base, oldPath),
              kind?.isFile() ? fs.readFileSync(full) : null,
            )
          : null;
      files.push({
        path: newPath,
        status: st === 'A' || st === 'M' || st === 'D' || st === 'R' ? st : 'M',
        original: binary ? '' : original,
        modified: binary ? '' : modified,
        binary,
        ...(st === 'R' && oldPath !== newPath ? { from: oldPath } : {}),
        ...(media ? { media } : {}),
      });
    }
    return files;
  }

  /** Пути, изменения которых уже в индексе (git add) — отличаются от HEAD. Без коммитов — всё, что в индексе. */
  stagedPaths(repo: string): Promise<string[]> {
    return serialized(repo, async () => {
      const out = (await this.hasHead(repo))
        ? await this.git(repo, ['--no-optional-locks', 'diff', '--cached', '--name-only', '-z', 'HEAD'])
        : await this.git(repo, ['--no-optional-locks', 'ls-files', '--cached', '-z']);
      return out.split('\0').filter(Boolean);
    });
  }

  /** Добавить файлы в индекс (git add), включая удаления. */
  stagePaths(repo: string, paths: string[]): Promise<void> {
    return serialized(repo, async () => {
      const spec = this.safeSpec(repo, paths);
      if (spec.length) await this.git(repo, ['add', '-A', '--', ...spec], 60_000);
    });
  }

  /**
   * Переключить рабочую копию на ветку. origin/x — на локальную x (нет её — создаётся и отслеживает origin/x).
   * create — новая ветка от текущего коммита. Незакоммиченные правки git переносит сам; если они мешают — ошибка SWITCH_DIRTY,
   * ничего не меняется. carry — тогда отложить их в stash, переключиться и вернуть на новой ветке.
   */
  switchBranch(repo: string, name: string, create = false, carry = false): Promise<string> {
    return serialized(repo, async () => {
      name = name.trim();
      const bad =
        !name ||
        name.startsWith('-') ||
        (await run(this.bin, ['check-ref-format', '--branch', name], { cwd: repo, env: this.env, timeoutMs: 10_000 })).code !== 0;
      if (bad) throw new Error(`Недопустимое имя ветки: ${name || '(пусто)'}`);
      const has = async (ref: string) =>
        (await run(this.bin, ['rev-parse', '--verify', '--quiet', ref], { cwd: repo, env: this.env, timeoutMs: 10_000 })).code === 0;
      let args: string[];
      let target = name;
      if (create) {
        if (await has(`refs/heads/${name}`)) throw new Error(`Ветка ${name} уже есть`);
        args = ['switch', '-c', name];
      } else if (await has(`refs/heads/${name}`)) {
        args = ['switch', name];
      } else if (name.startsWith('origin/') && (await has(`refs/remotes/${name}`))) {
        target = name.slice(7);
        args = (await has(`refs/heads/${target}`)) ? ['switch', target] : ['switch', '--track', name];
      } else throw new Error(`Ветка ${name} не найдена`);
      const explain = (e: unknown): Error => {
        const msg = String((e as Error).message);
        if (/would be overwritten|overwritten by checkout/.test(msg)) return new Error(SWITCH_DIRTY);
        if (/already (checked out|used by worktree)/.test(msg))
          return new Error(`Ветка ${target} уже открыта в другой рабочей копии (прогон PurpleFlow или git worktree).`);
        return e as Error;
      };
      try {
        await this.git(repo, args, 60_000);
        return target;
      } catch (e) {
        const err = explain(e);
        if (!carry || err.message !== SWITCH_DIRTY) throw err;
      }
      // Перенос правок: отложить всё (и новые файлы), переключиться, вернуть на новой ветке.
      return serialized(await this.stashLock(repo), async () => {
        const from = (await this.git(repo, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')).trim() || 'HEAD';
        const before = (await this.git(repo, ['stash', 'list', '--format=%H']).catch(() => '')).trim().split('\n')[0] ?? '';
        const identity = await this.identity(repo);
        await this.git(
          repo,
          [...identity, 'stash', 'push', '--include-untracked', '-m', `PurpleFlow: перенос правок с ${from} на ${target}`],
          60_000,
        );
        const sha = (await this.git(repo, ['stash', 'list', '--format=%H'])).trim().split('\n')[0] ?? '';
        if (!sha || sha === before) throw new Error('Не удалось отложить правки — переключение отменено.');
        const drop = async () => {
          const ref = (await this.git(repo, ['stash', 'list', '--format=%gd %H']))
            .trim()
            .split('\n')
            .find((l) => l.endsWith(` ${sha}`))
            ?.split(' ')[0];
          if (ref) await this.git(repo, ['stash', 'drop', ref]);
        };
        try {
          await this.git(repo, args, 60_000);
        } catch (e) {
          // Не переключились — правки обратно, как были.
          await this.git(repo, ['stash', 'apply', '--index', sha], 60_000).then(drop, () => {});
          throw explain(e);
        }
        const r = await run(this.bin, ['stash', 'apply', sha], { cwd: repo, env: this.env, timeoutMs: 60_000 });
        if (r.code === 0) {
          await drop();
          return target;
        }
        // Правки спорят с новой веткой: конфликтные места помечены в файлах, копия правок остаётся в «Отложено».
        throw new Error(
          `Переключились на ${target}, но правки конфликтуют с ней: спорные места помечены в файлах. Копия правок сохранена в «Отложено».`,
        );
      });
    });
  }

  /** Заголовки последних коммитов — образец стиля для сообщения коммита. */
  async recentSubjects(repo: string, n: number): Promise<string[]> {
    const r = await run(this.bin, ['log', `-${n}`, '--no-merges', '--format=%s'], { cwd: repo, env: this.env, timeoutMs: 10_000 });
    return r.code === 0
      ? r.stdout
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
      : [];
  }

  /** Ветка и её связь с удалённой: на сколько коммитов впереди и позади upstream; upstream нет — null. */
  async syncInfo(
    repo: string,
  ): Promise<{ branch: string | null; upstream: string | null; ahead: number; behind: number; remote: boolean }> {
    const q = (args: string[]) => run(this.bin, args, { cwd: repo, env: this.env, timeoutMs: 15_000 });
    const [b, u, remotes] = await Promise.all([
      q(['symbolic-ref', '--short', '-q', 'HEAD']),
      q(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']),
      q(['remote']),
    ]);
    const branch = b.code === 0 ? b.stdout.trim() || null : null;
    const upstream = u.code === 0 ? u.stdout.trim() || null : null;
    let ahead = 0;
    let behind = 0;
    if (upstream) {
      const c = await q(['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
      if (c.code === 0)
        [ahead, behind] = c.stdout
          .trim()
          .split(/\s+/)
          .map((n) => Number(n) || 0);
    } else if (branch && (await this.hasHead(repo))) {
      // Ветки нет на удалённом — «впереди» все её коммиты, которых нет ни в одной удалённой ветке.
      const c = await q(['rev-list', '--count', 'HEAD', '--not', '--remotes']);
      if (c.code === 0) ahead = Number(c.stdout.trim()) || 0;
    }
    return { branch, upstream, ahead, behind, remote: remotes.stdout.split('\n').some((r) => r.trim()) };
  }

  /**
   * Коммит человека: то, что в индексе; в индексе пусто или all — все изменения (git add -A, .gitignore соблюдается).
   * Хуки репозитория работают как обычно. Вернуть короткий хеш.
   */
  commitWork(repo: string, message: string, all = false, amend = false): Promise<string> {
    return serialized(repo, async () => {
      message = message.trim();
      if (!message) throw new Error('Напишите сообщение коммита');
      const staged = async () => (await this.git(repo, ['diff', '--cached', '--name-only'])).trim();
      // Дополнить последний коммит можно и без новых правок — только сообщение.
      const dirty = (await this.git(repo, ['status', '--porcelain'])).trim();
      if (dirty && (all || !(await staged()))) await this.git(repo, ['add', '-A'], 60_000);
      if (amend) await this.mustRewrite(repo);
      else if (!(await staged())) throw new Error('Нечего коммитить — изменений нет');
      const identity = await this.identity(repo);
      const r = await run(this.bin, [...identity, 'commit', '-q', ...(amend ? ['--amend'] : []), '-F', '-'], {
        cwd: repo,
        env: { ...this.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' },
        timeoutMs: 180_000,
        input: message,
      });
      if (r.code !== 0) throw new FailureError('workspace', `Коммит не прошёл: ${tail(r.stderr || r.stdout)}`);
      return (await this.git(repo, ['rev-parse', '--short', 'HEAD'])).trim();
    });
  }

  /** Ветки origin без префикса (main, feature/x). */
  async remoteBranches(repo: string): Promise<string[]> {
    const out = await this.git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin']);
    return out
      .split('\n')
      .map((l) => l.trim().replace(/^origin\//, ''))
      .filter((b) => b && b !== 'origin' && b !== 'HEAD');
  }

  /** Основная ветка удалённого (origin/HEAD → main); null — не задана. */
  async originHead(repo: string): Promise<string | null> {
    const r = await run(this.bin, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'], {
      cwd: repo,
      env: this.env,
      timeoutMs: 10_000,
    });
    return r.code === 0 && r.stdout.trim() ? r.stdout.trim().replace(/^origin\//, '') : null;
  }

  /** Заголовки коммитов HEAD, которых нет в base (старые сверху); base нет — пусто. */
  async subjectsSince(repo: string, base: string): Promise<string[]> {
    const r = await run(this.bin, ['log', '--reverse', '--no-merges', '--format=%s', `${base}..HEAD`], {
      cwd: repo,
      env: this.env,
      timeoutMs: 15_000,
    });
    return r.code === 0
      ? r.stdout
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
      : [];
  }

  /** Последний коммит: хеш, заголовок, сообщение целиком; null — коммитов нет. */
  async lastCommit(repo: string): Promise<{ hash: string; subject: string; message: string } | null> {
    const r = await run(this.bin, ['log', '-1', '--format=%h%x00%s%x00%B'], { cwd: repo, env: this.env, timeoutMs: 10_000 });
    if (r.code !== 0 || !r.stdout.trim()) return null;
    const [hash, subject, message] = r.stdout.split('\0');
    return { hash, subject, message: (message ?? '').trim() };
  }

  /**
   * Можно ли переписать последний коммит (дополнить или отменить): он есть и ещё не на удалённом.
   * Отправленный переписывать нельзя — потом понадобился бы force push.
   */
  async canRewrite(repo: string): Promise<string | null> {
    if (!(await this.hasHead(repo))) return 'Коммитов ещё нет';
    const info = await this.syncInfo(repo);
    if (info.remote && info.ahead === 0) return 'Последний коммит уже отправлен — переписать его можно только с force push';
    return null;
  }

  private async mustRewrite(repo: string) {
    const why = await this.canRewrite(repo);
    if (why) throw new Error(why);
  }

  /** Отменить последний коммит, оставив его изменения в индексе (git reset --soft). Вернуть его сообщение. */
  undoLastCommit(repo: string): Promise<string> {
    return serialized(repo, async () => {
      await this.mustRewrite(repo);
      const last = await this.lastCommit(repo);
      const parent = await run(this.bin, ['rev-parse', '--verify', '-q', 'HEAD~1'], { cwd: repo, env: this.env, timeoutMs: 10_000 });
      if (parent.code !== 0) throw new Error('Это первый коммит репозитория — отменять не от чего');
      await this.git(repo, ['reset', '-q', '--soft', 'HEAD~1']);
      return last?.message ?? '';
    });
  }

  /** Отложенные изменения (git stash list): сверху новые. */
  async stashList(repo: string): Promise<{ hash: string; message: string; at: string }[]> {
    const r = await run(this.bin, ['stash', 'list', '--format=%H%x1f%gs%x1f%cI'], { cwd: repo, env: this.env, timeoutMs: 10_000 });
    if (r.code !== 0) return [];
    return r.stdout
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => {
        const [hash, subject, at] = l.split('\x1f');
        // «On main: сообщение» / «WIP on main: abc123 заголовок» — оставляем суть.
        const message = (subject ?? '').replace(/^(WIP )?[Oo]n [^:]+:\s*/, '');
        return { hash, message, at };
      });
  }

  /** Отложить все незакоммиченные изменения, включая новые файлы. */
  async stashSave(repo: string, message: string): Promise<void> {
    return serialized(await this.stashLock(repo), async () => {
      if (!(await this.dirtyFiles(repo)).length) throw new Error('Откладывать нечего — изменений нет');
      await this.git(repo, ['stash', 'push', '--include-untracked', '-m', message.trim() || 'Отложено в PurpleFlow'], 60_000);
    });
  }

  private async stashRef(repo: string, hash: string): Promise<string> {
    const list = (await this.git(repo, ['stash', 'list', '--format=%gd %H'])).trim().split('\n');
    const ref = list.find((l) => l.endsWith(` ${hash}`))?.split(' ')[0];
    if (!ref) throw new Error('Отложенных изменений с таким номером уже нет');
    return ref;
  }

  /** Вернуть отложенное и убрать из списка; конфликт с текущими правками — ошибка, запись остаётся. */
  async stashPop(repo: string, hash: string): Promise<void> {
    return serialized(await this.stashLock(repo), async () => {
      const ref = await this.stashRef(repo, hash);
      const r = await run(this.bin, ['stash', 'apply', ref], { cwd: repo, env: this.env, timeoutMs: 60_000 });
      if (r.code !== 0) {
        const msg = r.stderr || r.stdout;
        if (/would be overwritten|already exists|conflict/i.test(msg))
          throw new Error(
            'Отложенное пересекается с текущими правками: закоммитьте или отложите их, потом возвращайте. Запись осталась в списке.',
          );
        throw new Error(`Не получилось вернуть: ${tail(msg)}`);
      }
      await this.git(repo, ['stash', 'drop', await this.stashRef(repo, hash)]);
    });
  }

  async stashDrop(repo: string, hash: string): Promise<void> {
    return serialized(await this.stashLock(repo), async () => {
      await this.git(repo, ['stash', 'drop', await this.stashRef(repo, hash)]);
    });
  }

  /**
   * Куски файла в индексе и вне его, построчно: staged — по строкам последнего коммита (как «было» в диффе с HEAD),
   * unstaged — по строкам рабочей копии («стало»). Пустой диапазон [n, n] — вставка или удаление после строки n.
   */
  async hunkRanges(repo: string, file: string): Promise<{ staged: [number, number][]; unstaged: [number, number][] }> {
    const [spec] = this.safeSpec(repo, [file]);
    const [s, u] = await Promise.all([
      this.git(repo, ['diff', '--cached', '-U0', '--no-color', '--no-ext-diff', '--', spec]),
      this.git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', '--', spec]),
    ]);
    return { staged: parseHunks(s).hunks.map((h) => h.old), unstaged: parseHunks(u).hunks.map((h) => h.new) };
  }

  /**
   * Добавить в индекс или убрать из него кусок файла: тот, что пересекается со строками [from, to].
   * stage — строки рабочей копии (дифф индекс→рабочая копия); unstage — строки последнего коммита (дифф HEAD→индекс).
   */
  applyHunk(repo: string, file: string, action: 'stage' | 'unstage', range: [number, number]): Promise<number> {
    return serialized(repo, async () => {
      const [spec] = this.safeSpec(repo, [file]);
      const out = await this.git(repo, [
        'diff',
        ...(action === 'unstage' ? ['--cached'] : []),
        '-U0',
        '--no-color',
        '--no-ext-diff',
        '--',
        spec,
      ]);
      const { header, hunks } = parseHunks(out);
      const pick = hunks.filter((h) => overlaps(action === 'stage' ? h.new : h.old, range));
      if (!pick.length) throw new Error(action === 'stage' ? 'Этот кусок уже в индексе' : 'Этого куска нет в индексе');
      const patch = [...header, ...pick.flatMap((h) => h.lines)].join('\n') + '\n';
      const r = await run(
        this.bin,
        ['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn', ...(action === 'unstage' ? ['-R'] : []), '-'],
        {
          cwd: repo,
          env: this.env,
          timeoutMs: 30_000,
          input: patch,
        },
      );
      if (r.code !== 0) throw new Error(`git apply не прошёл: ${tail(r.stderr || r.stdout)}`);
      return pick.length;
    });
  }

  /** Отправить текущую ветку; у новой ветки — сразу с upstream на origin. */
  push(repo: string): Promise<void> {
    return serialized(repo, async () => {
      const info = await this.syncInfo(repo);
      if (!info.branch) throw new Error('Рабочая копия не на ветке (detached HEAD) — отправлять нечего');
      if (!info.remote) throw new Error('У репозитория нет удалённого (git remote) — отправить некуда');
      const args = info.upstream ? ['push'] : ['push', '-u', 'origin', `HEAD:refs/heads/${info.branch}`];
      const r = await run(this.bin, args, { cwd: repo, env: { ...this.env, GIT_TERMINAL_PROMPT: '0' }, timeoutMs: 180_000 });
      if (r.code !== 0) {
        const msg = r.stderr || r.stdout;
        if (/\[rejected\]|non-fast-forward|fetch first/.test(msg))
          throw new Error('На удалённом есть коммиты, которых нет у вас: сначала «Получить», потом отправляйте.');
        throw new Error(`git push не прошёл: ${tail(msg)}`);
      }
    });
  }

  /** Забрать коммиты upstream: только перемоткой, без слияний — разошедшиеся ветки человек сводит сам. */
  pull(repo: string): Promise<void> {
    return serialized(repo, async () => {
      const info = await this.syncInfo(repo);
      if (!info.upstream) throw new Error('У ветки нет удалённой пары — получать неоткуда. Сначала отправьте её.');
      const r = await run(this.bin, ['pull', '--ff-only', '-q'], {
        cwd: repo,
        env: { ...this.env, GIT_TERMINAL_PROMPT: '0' },
        timeoutMs: 180_000,
      });
      if (r.code !== 0) {
        const msg = r.stderr || r.stdout;
        if (/Not possible to fast-forward|diverg/i.test(msg))
          throw new Error(
            'Ветки разошлись: и у вас, и на удалённом есть свои коммиты. Сведите их в терминале (git pull --rebase или merge).',
          );
        if (/would be overwritten/.test(msg))
          throw new Error('Незакоммиченные правки мешают получить коммиты: закоммитьте или отмените их.');
        throw new Error(`git pull не прошёл: ${tail(msg)}`);
      }
    });
  }

  /** Обновить сведения об удалённых ветках (git fetch) — без изменений в рабочей копии. */
  async fetchRemote(repo: string): Promise<void> {
    const r = await run(this.bin, ['fetch', '-q', '--prune'], {
      cwd: repo,
      env: { ...this.env, GIT_TERMINAL_PROMPT: '0' },
      timeoutMs: 60_000,
    });
    if (r.code !== 0) throw new Error(`git fetch не прошёл: ${tail(r.stderr || r.stdout)}`);
  }

  /** Дифф того, что войдёт в коммит: индекс, а если он пуст — все изменения с новыми файлами. */
  async commitDiffText(repo: string): Promise<string> {
    const staged = (await this.git(repo, ['diff', '--cached', '--name-only'])).trim();
    if (staged) return this.git(repo, ['diff', '--cached', '--no-color', '--no-ext-diff']);
    return (await this.hasHead(repo)) ? this.diffText(repo, 'HEAD') : (await this.git(repo, ['status', '--porcelain'])).toString();
  }

  /** Убрать файлы из индекса — правки в рабочей копии остаются. */
  unstagePaths(repo: string, paths: string[]): Promise<void> {
    return serialized(repo, async () => {
      const spec = this.safeSpec(repo, paths);
      if (!spec.length) return;
      if (await this.hasHead(repo)) await this.git(repo, ['reset', '-q', 'HEAD', '--', ...spec], 60_000);
      else await this.git(repo, ['rm', '-q', '--cached', '-r', '--ignore-unmatch', '--', ...spec], 60_000);
    });
  }

  /**
   * Отменить изменения файлов: вернуть их к HEAD (в индексе и на диске); файлов, которых в HEAD нет (новые), — удалить.
   * Необратимо: правки не сохраняются.
   */
  discardPaths(repo: string, paths: string[]): Promise<void> {
    return serialized(repo, async () => {
      this.safeSpec(repo, paths);
      for (const p of paths) {
        const inHead = (await run(this.bin, ['cat-file', '-e', `HEAD:${p}`], { cwd: repo, env: this.env })).code === 0;
        if (inHead) {
          await this.git(repo, ['checkout', '-q', 'HEAD', '--', `:(literal)${p}`], 60_000);
          continue;
        }
        await run(this.bin, ['rm', '-q', '--cached', '--ignore-unmatch', '--', `:(literal)${p}`], { cwd: repo, env: this.env });
        const full = path.join(repo, p);
        // Новый файл — удаляем; папку (вложенный репозиторий, ссылка на папку) целиком не трогаем.
        const st = fs.lstatSync(full, { throwIfNoEntry: false });
        if (st && !st.isDirectory()) fs.rmSync(full, { force: true });
      }
    });
  }

  private async hasHead(repo: string): Promise<boolean> {
    return (await run(this.bin, ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: repo, env: this.env })).code === 0;
  }

  /** Только пути внутри репозитория — pathspec как есть (:(literal)), без глобов и выхода наружу. */
  private safeSpec(repo: string, paths: string[]): string[] {
    const root = path.resolve(repo);
    for (const p of paths) {
      const full = path.resolve(root, p);
      if (!p || path.isAbsolute(p) || !full.startsWith(root + path.sep)) throw new Error(`Путь вне проекта: ${p}`);
    }
    return paths.map((p) => `:(literal)${p}`);
  }

  /** Пути изменённых файлов против базового коммита, включая новые неотслеживаемые. Только читает, index не трогает. */
  changedFiles(worktree: string, base: string): Promise<string[]> {
    return serialized(worktree, async () => {
      const out = await this.git(worktree, ['--no-optional-locks', 'diff', '--name-only', '-z', base]);
      return [...new Set([...out.split('\0').filter(Boolean), ...(await this.untracked(worktree))])];
    });
  }

  /** Вернуть файлы к состоянию base: изменённые — из base, новые — удалить. */
  restoreFromBase(worktree: string, base: string, files: string[]): Promise<void> {
    return serialized(worktree, async () => {
      for (const f of files) {
        const inBase = (await run(this.bin, ['cat-file', '-e', `${base}:${f}`], { cwd: worktree, env: this.env })).code === 0;
        if (inBase) await this.git(worktree, ['checkout', base, '--', f]);
        else {
          await run(this.bin, ['reset', '-q', '--', f], { cwd: worktree, env: this.env });
          fs.rmSync(path.join(worktree, f), { force: true, recursive: true });
        }
      }
    });
  }

  /**
   * Снимок рабочей копии вместе с новыми файлами — коммитом в отдельный ref (refs/purpleflow/…).
   * Ветку, index и файлы не трогает: работу до отката можно достать потом через `git checkout <ref> -- .`.
   */
  snapshot(worktree: string, ref: string, message: string): Promise<string> {
    return serialized(worktree, async () => {
      const index = path.join(os.tmpdir(), `purpleflow-index-${process.pid}-${Date.now()}`);
      const env = { ...this.env, GIT_INDEX_FILE: index };
      try {
        await exec(this.bin, ['read-tree', 'HEAD'], worktree, env);
        await exec(this.bin, ['add', '-A'], worktree, env, 60_000);
        const tree = (await exec(this.bin, ['write-tree'], worktree, env)).trim();
        const identity = await this.identity(worktree);
        const commit = (await exec(this.bin, [...identity, 'commit-tree', tree, '-p', 'HEAD', '-m', message], worktree, env)).trim();
        await this.git(worktree, ['update-ref', ref, commit]);
        return commit;
      } finally {
        fs.rmSync(index, { force: true });
      }
    });
  }

  /** Имена файлов, изменённых между двумя коммитами. */
  async namesBetween(repo: string, base: string, head: string): Promise<string[]> {
    const out = await this.git(repo, ['diff', '--name-only', '-z', base, head]);
    return out.split('\0').filter(Boolean);
  }

  /** Сколько коммитов в head, которых нет в base (насколько head ушла вперёд). */
  async countAhead(repo: string, base: string, head: string): Promise<number> {
    return Number((await this.git(repo, ['rev-list', '--count', `${base}..${head}`])).trim()) || 0;
  }

  /**
   * Файлы, которые дали бы конфликт при слиянии ours и theirs, — без рабочей копии и без изменений (git merge-tree, git ≥ 2.38).
   * null — git старый или merge-tree не справился: тогда точного ответа нет.
   */
  async mergeConflicts(repo: string, ours: string, theirs: string): Promise<string[] | null> {
    const r = await run(this.bin, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ours, theirs], {
      cwd: repo,
      env: this.env,
      timeoutMs: 60_000,
    });
    if (r.code === 0) return [];
    if (r.code !== 1) return null;
    // Первая запись — дерево результата, дальше — пути с конфликтом.
    return [...new Set(r.stdout.split('\0').slice(1).filter(Boolean))];
  }

  /** Унифицированный дифф текстом — для промпта ревьюера. */
  diffText(worktree: string, base: string, excludeGlobs: string[] = [], prefix?: string): Promise<string> {
    return serialized(worktree, async () => {
      // Новые файлы попадают в дифф только из индекса — помечаем их (add -N) в копии индекса. В настоящем такие
      // пометки ломали бы git stash («not uptodate. Cannot merge») — проверку тестов на исходном коде.
      const real = path.resolve(worktree, (await this.git(worktree, ['rev-parse', '--git-path', 'index'])).trim());
      const index = path.join(os.tmpdir(), `purpleflow-index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
      const env = { ...this.env, GIT_INDEX_FILE: index };
      try {
        if (fs.existsSync(real)) fs.copyFileSync(real, index);
        else await exec(this.bin, ['read-tree', 'HEAD'], worktree, env);
        await exec(this.bin, ['add', '-A', '-N'], worktree, env, 60_000);
        // prefix — папка репозитория в проекте из нескольких: пути в диффе от общей рабочей папки.
        const pre = prefix ? [`--src-prefix=a/${prefix}/`, `--dst-prefix=b/${prefix}/`] : [];
        // quotepath: иначе кириллица в путях приходит восьмеричными кодами в кавычках, и splitDiff не узнаёт файл.
        const args = ['-c', 'core.quotepath=off', 'diff', '-M', ...pre, base, '--', '.', ...excludeGlobs.map((p) => `:(exclude,glob)${p}`)];
        return await exec(this.bin, args, worktree, env, 60_000);
      } finally {
        fs.rmSync(index, { force: true });
      }
    });
  }

  async show(cwd: string, rev: string, file: string): Promise<string> {
    const r = await run(this.bin, ['show', `${rev}:${file}`], { cwd, env: this.env, timeoutMs: 20_000 });
    return r.code === 0 ? r.stdout : '';
  }

  /** Файл в коммите как есть, байтами (картинки и видео для диффа); null — нет такого файла. */
  showBuffer(cwd: string, rev: string, file: string): Promise<Buffer | null> {
    return new Promise((resolve) =>
      execFile(
        this.bin,
        ['show', `${rev}:${file}`],
        { cwd, env: this.env, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 30_000 },
        (err, stdout) => resolve(err ? null : stdout),
      ),
    );
  }

  commitAll(worktree: string, message: string, exclude: string[] = []): Promise<string> {
    return serialized(worktree, () => this.commitUnsafe(worktree, message, exclude));
  }

  /** Всё, что войдёт в коммит, — в индекс; исключённое (run.json быстрой правки, файлы окружения) остаётся вне его. */
  private async stage(worktree: string, exclude: string[]) {
    // git ругается на :(exclude) для файлов из .gitignore — они и так не попадут в коммит, исключаем только остальные.
    const tracked: string[] = [];
    for (const e of exclude) {
      const ignored = await run(this.bin, ['check-ignore', '-q', '--', e], { cwd: worktree, env: this.env });
      if (ignored.code !== 0) tracked.push(e);
    }
    await this.git(worktree, ['add', '-A', '--', '.', ...tracked.map((e) => `:(exclude)${e}`)]);
    if (tracked.length) await run(this.bin, ['reset', '-q', '--', ...tracked], { cwd: worktree, env: this.env });
  }

  /**
   * Хук pre-commit проекта, если он есть: core.hooksPath (husky и т.п.) или hooks в общем каталоге git (у worktree он общий).
   * Неисполняемый файл git не запустит — его не считаем.
   */
  async preCommitHook(worktree: string): Promise<string | null> {
    const configured = (await run(this.bin, ['config', '--get', 'core.hooksPath'], { cwd: worktree, env: this.env })).stdout.trim();
    const dir = configured
      ? path.resolve(await this.topLevel(worktree), configured.replace(/^~(?=$|[\\/])/, os.homedir()))
      : path.resolve(worktree, (await this.git(worktree, ['rev-parse', '--git-common-dir'])).trim(), 'hooks');
    const hook = path.join(dir, 'pre-commit');
    try {
      const st = fs.statSync(hook);
      if (!st.isFile()) return null;
      if (process.platform !== 'win32' && !(st.mode & 0o111)) return null;
      return hook;
    } catch {
      return null;
    }
  }

  /**
   * Индекс будущего коммита во временном файле: хуки (lint-staged и т.п.) смотрят на «застейдженное», а настоящий индекс
   * worktree не трогаем. Возвращает окружение с GIT_INDEX_FILE и функцию уборки.
   */
  async stagedIndex(worktree: string, exclude: string[]): Promise<{ env: NodeJS.ProcessEnv; cleanup: () => void }> {
    const real = path.resolve(worktree, (await this.git(worktree, ['rev-parse', '--git-path', 'index'])).trim());
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-index-'));
    const file = path.join(dir, 'index');
    if (fs.existsSync(real)) fs.copyFileSync(real, file);
    const env = { ...this.env, GIT_INDEX_FILE: file };
    const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
    try {
      await new Git(this.bin, env).stage(worktree, exclude);
    } catch (e) {
      cleanup();
      throw e;
    }
    return { env, cleanup };
  }

  private async commitUnsafe(worktree: string, message: string, exclude: string[]): Promise<string> {
    await this.stage(worktree, exclude);
    // Смотрим на индекс, а не на status: исключённые файлы (run.json быстрой правки) остаются неотслеживаемыми.
    const staged = await this.git(worktree, ['diff', '--cached', '--name-only']);
    if (!staged.trim()) return this.head(worktree);
    // Своё имя автора только если в репозитории не настроено — глобальный конфиг не трогаем.
    const identity = await this.identity(worktree);
    await this.git(worktree, [...identity, 'commit', '-m', message, '--no-verify']);
    return this.head(worktree);
  }

  /** Локальные ветки репозитория и та, что открыта в основной рабочей копии. */
  async branches(repo: string): Promise<{ branches: string[]; current: string | null }> {
    const out = await this.git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
    const cur = (await run(this.bin, ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: repo, env: this.env })).stdout.trim();
    return {
      branches: out
        .split('\n')
        .map((x) => x.trim())
        .filter(Boolean),
      current: cur || null,
    };
  }

  /** Коммиты всех веток для графа: сверху новые, дети выше родителей. */
  async graphLog(repo: string, limit: number): Promise<{ hash: string; parents: string[]; author: string; at: string; subject: string }[]> {
    const r = await run(
      this.bin,
      [
        'log',
        '--branches',
        '--remotes=origin',
        '--tags',
        'HEAD',
        '--topo-order',
        `-n${limit}`,
        '--format=%H%x1f%P%x1f%an%x1f%aI%x1f%s%x1e',
      ],
      { cwd: repo, env: this.env, timeoutMs: 30_000 },
    );
    // Пустой репозиторий (без коммитов) — git log падает, графа просто нет.
    if (r.code !== 0) return [];
    return r.stdout
      .split('\x1e')
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => {
        const [hash, parents, author, at, subject] = x.split('\x1f');
        return { hash, parents: parents ? parents.split(' ') : [], author, at, subject: subject ?? '' };
      });
  }

  /** Ветки (локальные и origin) и теги: имя, коммит, дата. */
  async refList(repo: string): Promise<{ ref: string; hash: string; at: string }[]> {
    const out = await this.git(repo, [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname)%09%(objectname)%09%(*objectname)%09%(committerdate:iso-strict)',
      'refs/heads',
      'refs/remotes/origin',
      'refs/tags',
    ]);
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [ref, obj, peeled, at] = l.split('\t');
        // У аннотированного тега коммит — разыменованный объект.
        return { ref, hash: peeled || obj, at: at ?? '' };
      });
  }

  /** Сколько коммитов b впереди и позади a. */
  async aheadBehind(repo: string, a: string, b: string): Promise<{ ahead: number; behind: number } | null> {
    const r = await run(this.bin, ['rev-list', '--left-right', '--count', `${a}...${b}`], { cwd: repo, env: this.env, timeoutMs: 20_000 });
    if (r.code !== 0) return null;
    const [behind, ahead] = r.stdout.trim().split(/\s+/).map(Number);
    return { ahead, behind };
  }

  /** Почему ветку с таким именем не создать: недопустимое имя или она уже есть. null — можно. */
  async newBranchProblem(repo: string, name: string): Promise<string | null> {
    if (!name || name.startsWith('-')) return `Недопустимое имя ветки: ${name || '(пусто)'}`;
    const fmt = await run(this.bin, ['check-ref-format', '--branch', name], { cwd: repo, env: this.env, timeoutMs: 10_000 });
    if (fmt.code !== 0) return `Недопустимое имя ветки: ${name}`;
    const has = await run(this.bin, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], {
      cwd: repo,
      env: this.env,
      timeoutMs: 10_000,
    });
    return has.code === 0 ? `Ветка ${name} уже есть — выберите другое имя` : null;
  }

  /** Коммит ветки или другой ссылки. */
  async revParse(repo: string, ref: string): Promise<string> {
    return (await this.git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim();
  }

  /** Локальные ветки и ветки origin без локальной копии, свежие сверху. fetch — сначала обновить origin. */
  async allBranches(
    repo: string,
    fetch = false,
  ): Promise<{ branches: { name: string; remote: boolean; at: string }[]; current: string | null }> {
    if (fetch) await this.git(repo, ['fetch', '--prune', 'origin'], 120_000).catch(() => undefined);
    const out = await this.git(repo, [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname)%09%(committerdate:iso-strict)',
      'refs/heads',
      'refs/remotes/origin',
    ]);
    const local = new Set<string>();
    const rows = out
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [ref, at] = l.split('\t');
        return { ref, at: at ?? '' };
      });
    const branches: { name: string; remote: boolean; at: string }[] = [];
    for (const r of rows)
      if (r.ref.startsWith('refs/heads/')) {
        const n = r.ref.slice(11);
        local.add(n);
        branches.push({ name: n, remote: false, at: r.at });
      }
    for (const r of rows) {
      if (!r.ref.startsWith('refs/remotes/origin/')) continue;
      const n = r.ref.slice(20);
      if (n === 'HEAD' || local.has(n)) continue;
      branches.push({ name: `origin/${n}`, remote: true, at: r.at });
    }
    const cur = (await run(this.bin, ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: repo, env: this.env })).stdout.trim();
    return { branches, current: cur || null };
  }

  /** Где сейчас открыта ветка (основная копия или другая worktree), если открыта. */
  private async checkedOutAt(repo: string, branch: string): Promise<string | null> {
    const out = await this.git(repo, ['worktree', 'list', '--porcelain']);
    let wt: string | null = null;
    for (const line of out.split('\n')) {
      if (line.startsWith('worktree ')) wt = line.slice(9);
      else if (line === `branch refs/heads/${branch}` && wt) return wt;
    }
    return null;
  }

  /**
   * Влить source в target с merge-коммитом.
   * Если target открыта в рабочей копии — только при чистом дереве; иначе — во временной worktree,
   * не трогая файлы пользователя. При конфликте слияние отменяется и ничего не меняется.
   */
  async merge(repo: string, source: string, target: string, message: string, tmpDir: string): Promise<string> {
    const at = await this.checkedOutAt(repo, target);
    let dir = at;
    let temp = false;
    if (at) {
      const dirty = (await this.git(at, ['status', '--porcelain', '--untracked-files=no'])).trim();
      if (dirty) {
        throw new FailureError(
          'workspace',
          `В ${at} есть незакоммиченные изменения в ветке ${target}. Закоммитьте или спрячьте их (git stash) и повторите.`,
        );
      }
    } else {
      dir = path.join(tmpDir, `merge-${Date.now()}`);
      await this.git(repo, ['worktree', 'add', dir, target], 60_000);
      temp = true;
    }
    try {
      const identity = await this.identity(dir!);
      const r = await run(this.bin, [...identity, 'merge', '--no-ff', '-m', message, source], {
        cwd: dir!,
        env: this.env,
        timeoutMs: 120_000,
      });
      if (r.code !== 0) {
        const conflicts = (await run(this.bin, ['diff', '--name-only', '--diff-filter=U'], { cwd: dir!, env: this.env })).stdout.trim();
        await run(this.bin, ['merge', '--abort'], { cwd: dir!, env: this.env });
        throw new FailureError(
          'workspace',
          conflicts
            ? `Конфликт при слиянии в ${target}, слияние отменено — ничего не изменилось. «Разрешить конфликты» поручит их агенту. Файлы:\n${conflicts}`
            : `Слияние в ${target} не удалось: ${(r.stderr || r.stdout).trim().slice(-600)}`,
        );
      }
      return (await this.git(dir!, ['rev-parse', 'HEAD'])).trim();
    } finally {
      if (temp) await run(this.bin, ['worktree', 'remove', '--force', dir!], { cwd: repo, env: this.env, timeoutMs: 60_000 });
    }
  }
}

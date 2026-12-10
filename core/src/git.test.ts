import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Git, parseStatusZ } from './git.js';
import { splitDiff } from './reviewdiff.js';

test('дифф для окна и коммит не конфликтуют за index.lock', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-git-'));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  g('init', '-q');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  g('add', '-A');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const base = g('rev-parse', 'HEAD').toString().trim();
  for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), `${i}\n`);
  const git = new Git('git', process.env);
  const [d1, sha, d2] = await Promise.all([git.diff(dir, base), git.commitAll(dir, 'x'), git.diff(dir, base)]);
  assert.equal(d1.length, 40);
  assert.equal(d2.length, 40);
  assert.notEqual(sha, base);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('merge: чистая копия, грязная копия, ветка вне копии, конфликт', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-merge-'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-merge-wt-'));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir }).toString();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  g('add', '-A');
  g('commit', '-qm', 'init');
  g('branch', 'dev');
  g('checkout', '-q', '-b', 'purpleflow/x');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  g('add', '-A');
  g('commit', '-qm', 'feature');
  g('checkout', '-q', 'main');
  const git = new Git('git', process.env);

  // 1. main открыта и чистая — вливаем прямо в неё.
  const sha = await git.merge(dir, 'purpleflow/x', 'main', 'Merge purpleflow/x', tmp);
  assert.equal(g('rev-parse', 'main').trim(), sha);
  assert.ok(fs.existsSync(path.join(dir, 'b.txt')));

  // 2. dev нигде не открыта — вливаем во временной worktree, рабочая копия не меняется.
  const before = g('rev-parse', 'HEAD').trim();
  await git.merge(dir, 'purpleflow/x', 'dev', 'Merge purpleflow/x', tmp);
  assert.equal(g('rev-parse', 'HEAD').trim(), before);
  assert.match(g('log', '--format=%s', '-1', 'dev'), /Merge purpleflow\/x/);
  assert.equal(fs.readdirSync(tmp).length, 0);

  // 3. Незакоммиченные изменения в открытой ветке — отказ без изменений.
  fs.writeFileSync(path.join(dir, 'a.txt'), 'dirty\n');
  await assert.rejects(git.merge(dir, 'purpleflow/x', 'main', 'm', tmp), /незакоммиченные/);
  g('checkout', '--', 'a.txt');

  // 4. Конфликт — слияние отменено, дерево чистое.
  g('checkout', '-q', '-b', 'purpleflow/y', 'main~1');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'other\n');
  g('add', '-A');
  g('commit', '-qm', 'conflict');
  g('checkout', '-q', 'main');
  const headBefore = g('rev-parse', 'HEAD').trim();
  await assert.rejects(git.merge(dir, 'purpleflow/y', 'main', 'm', tmp), /Конфликт[\s\S]*b\.txt/);
  assert.equal(g('rev-parse', 'HEAD').trim(), headBefore);
  assert.equal(g('status', '--porcelain').trim(), '');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('commitAll: изменений нет, кроме исключённого файла — коммит не создаётся и не падает', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-noop-'));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir }).toString();
  g('init', '-q');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  g('add', '-A');
  g('commit', '-qm', 'init');
  const base = g('rev-parse', 'HEAD').trim();
  fs.mkdirSync(path.join(dir, 'openspec/changes/x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'openspec/changes/x/run.json'), '{}');
  const sha = await new Git('git', process.env).commitAll(dir, 'x', ['openspec/changes/x/run.json']);
  assert.equal(sha, base);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('commitAll: исключение файла из .gitignore не ломает коммит', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-ign-'));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir }).toString();
  g('init', '-q');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.env\n');
  g('add', '-A');
  g('commit', '-qm', 'init');
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  const before = g('rev-parse', 'HEAD').trim();
  const sha = await new Git('git', process.env).commitAll(dir, 'x', ['.env']);
  assert.notEqual(sha, before);
  assert.equal(g('show', '--name-only', '--format=', 'HEAD').trim(), 'a.txt');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('setLocalExclude: openspec/ из worktree не попадает в коммит, .gitignore не меняется, строка убирается', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-excl-'));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir }).toString();
  g('init', '-q');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  g('add', '-A');
  g('commit', '-qm', 'init');
  const wt = path.join(dir, '..', `${path.basename(dir)}-wt`);
  g('worktree', 'add', '-q', '-b', 'run', wt);
  const git = new Git('git', process.env);
  // Пишем из worktree — правило ложится в общий .git/info/exclude.
  assert.equal(await git.setLocalExclude(wt, '/openspec/', true), true);
  assert.equal(await git.setLocalExclude(wt, '/openspec/', true), false);
  fs.mkdirSync(path.join(wt, 'openspec/changes/x'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'openspec/changes/x/proposal.md'), '# x\n');
  fs.writeFileSync(path.join(wt, 'b.txt'), 'b\n');
  await git.commitAll(wt, 'x');
  const show = (...a: string[]) => execFileSync('git', a, { cwd: wt }).toString();
  assert.equal(show('show', '--name-only', '--format=', 'HEAD').trim(), 'b.txt');
  assert.equal(fs.existsSync(path.join(dir, '.gitignore')), false);
  assert.equal(await git.setLocalExclude(dir, '/openspec/', false), true);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, '.git/info/exclude'), 'utf8'), /openspec|PurpleFlow/);
  fs.rmSync(wt, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('newBranchProblem: недопустимое имя и существующая ветка', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-br-'));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir }).toString();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  g('add', '-A');
  g('commit', '-qm', 'init');
  const git = new Git('git', process.env);
  assert.equal(await git.newBranchProblem(dir, 'feature/JIRA-12'), null);
  assert.match((await git.newBranchProblem(dir, 'main'))!, /уже есть/);
  assert.match((await git.newBranchProblem(dir, 'bad..name'))!, /Недопустимое/);
  assert.match((await git.newBranchProblem(dir, '-x'))!, /Недопустимое/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('restoreFromBase: изменённый артефакт — из базы, новый — удалён, остальное не тронуто', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-git-'));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  g('init', '-q');
  g('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'tsconfig.tsbuildinfo'), 'old\n');
  fs.writeFileSync(path.join(dir, 'app.ts'), 'a\n');
  g('add', '-A');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const base = g('rev-parse', 'HEAD').toString().trim();
  fs.writeFileSync(path.join(dir, 'tsconfig.tsbuildinfo'), 'new\n');
  fs.writeFileSync(path.join(dir, 'next-env.d.ts'), 'x\n');
  fs.writeFileSync(path.join(dir, 'app.ts'), 'b\n');
  const git = new Git('git', process.env);
  const changed = await git.changedFiles(dir, base);
  await git.restoreFromBase(
    dir,
    base,
    changed.filter((f) => f !== 'app.ts'),
  );
  assert.equal(fs.readFileSync(path.join(dir, 'tsconfig.tsbuildinfo'), 'utf8'), 'old\n');
  assert.ok(!fs.existsSync(path.join(dir, 'next-env.d.ts')));
  assert.equal(fs.readFileSync(path.join(dir, 'app.ts'), 'utf8'), 'b\n');
  assert.deepEqual(await git.changedFiles(dir, base), ['app.ts']);
  fs.rmSync(dir, { recursive: true, force: true });
});

function repoWithCommit() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-git-'));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir }).toString();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  g('add', '-A');
  g('commit', '-qm', 'init');
  return { dir, g, base: g('rev-parse', 'HEAD').trim(), git: new Git('git', process.env) };
}

test('parseStatusZ: переименование, пробелы, кириллица', () => {
  assert.deepEqual(parseStatusZ('R  новое имя.ts\0старое имя.ts\0 M папка с пробелом/файл.ts\0?? ф.txt\0'), [
    'новое имя.ts',
    'папка с пробелом/файл.ts',
    'ф.txt',
  ]);
  assert.deepEqual(parseStatusZ(''), []);
});

test('dirtyFiles: кириллица без кавычек, файлы внутри новой папки, переименование', async () => {
  const { dir, g, git } = repoWithCommit();
  fs.writeFileSync(path.join(dir, 'файл с пробелом.txt'), 'x');
  fs.mkdirSync(path.join(dir, 'новая'));
  fs.writeFileSync(path.join(dir, 'новая', 'b.txt'), 'x');
  g('mv', 'a.txt', 'c.txt');
  assert.deepEqual((await git.dirtyFiles(dir)).sort(), ['c.txt', 'новая/b.txt', 'файл с пробелом.txt'].sort());
  fs.rmSync(dir, { recursive: true, force: true });
});

test('diff: папка-ссылка и вложенный репозиторий не роняют дифф', { skip: process.platform === 'win32' }, async () => {
  const { dir, base, git } = repoWithCommit();
  fs.mkdirSync(path.join(dir, 'real'));
  fs.writeFileSync(path.join(dir, 'real', 'x.txt'), 'x\n');
  fs.symlinkSync('real', path.join(dir, 'linkdir'));
  fs.mkdirSync(path.join(dir, 'sub'));
  execFileSync('git', ['init', '-q'], { cwd: path.join(dir, 'sub') });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x'], {
    cwd: path.join(dir, 'sub'),
  });
  const files = await git.diff(dir, base);
  const byPath = new Map(files.map((f) => [f.path.replace(/\/$/, ''), f]));
  assert.equal(byPath.get('real/x.txt')?.modified, 'x\n');
  assert.equal(byPath.get('linkdir')?.binary, true);
  assert.equal(byPath.get('sub')?.binary, true);

  // Откат к базе убирает и папку, а не падает на ней.
  await git.restoreFromBase(
    dir,
    base,
    files.map((f) => f.path),
  );
  assert.deepEqual(await git.dirtyFiles(dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ошибка git в очереди: получает вызвавший, необработанной не становится, очередь идёт дальше', async () => {
  const { dir, base, git } = repoWithCommit();
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    await assert.rejects(git.diff(dir, 'нет-такой-ревизии'));
    assert.deepEqual(await git.diff(dir, base), []);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('diffText и splitDiff: кириллица и пробелы в путях, удаление, переименование', async () => {
  const { dir, g, base, git } = repoWithCommit();
  fs.mkdirSync(path.join(dir, 'моя папка'));
  fs.writeFileSync(path.join(dir, 'моя папка', 'файл.ts'), 'x\n');
  fs.writeFileSync(path.join(dir, 'b b.ts'), 'y\n');
  fs.writeFileSync(path.join(dir, 'gone.ts'), 'z\n');
  g('add', 'gone.ts');
  g('commit', '-qm', 'gone');
  const after = g('rev-parse', 'HEAD').trim();
  fs.rmSync(path.join(dir, 'gone.ts'));
  g('mv', 'a.txt', 'renamed.txt');
  const paths = (ref: string) =>
    git.diffText(dir, ref).then((d) =>
      splitDiff(d)
        .map((f) => f.path)
        .sort(),
    );
  assert.deepEqual(await paths(after), ['b b.ts', 'gone.ts', 'renamed.txt', 'моя папка/файл.ts'].sort());
  assert.ok((await paths(base)).includes('моя папка/файл.ts'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stash: параллельные прогоны в двух worktree не забирают чужие записи', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-stash-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const main = path.join(dir, 'main');
  fs.mkdirSync(main);
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: main }).toString();
  g('init', '-q', '-b', 'main');
  g('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(main, 'a.txt'), 'a\n');
  g('add', '-A');
  g('commit', '-qm', 'init');
  const git = new Git('git', process.env);
  const copies = Array.from({ length: 4 }, (_, i) => path.join(dir, `w${i}`));
  copies.forEach((w, i) => g('worktree', 'add', '-q', '-b', `b${i}`, w));

  for (let round = 0; round < 3; round++) {
    await Promise.all(
      copies.map(async (w, i) => {
        fs.writeFileSync(path.join(w, 'a.txt'), `правка ${i}\n`);
        const sha = await git.stashExcept(w, `проба ${i}`, []);
        assert.ok(sha);
        assert.equal(fs.readFileSync(path.join(w, 'a.txt'), 'utf8'), 'a\n');
        await git.restoreStash(w, sha);
        assert.equal(fs.readFileSync(path.join(w, 'a.txt'), 'utf8'), `правка ${i}\n`);
        await git.discardAll(w);
      }),
    );
  }
  assert.equal(g('stash', 'list').trim(), '', 'все записи убраны');
});

test('дифф: картинки и видео — обе версии байтами вместо «бинарный файл»; прочие бинарные — без них', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-git-'));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  const png = (n: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, n]);
  g('init', '-q');
  fs.writeFileSync(path.join(dir, 'logo.png'), png(1));
  fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([0, 1, 2]));
  g('add', '-A');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const base = g('rev-parse', 'HEAD').toString().trim();
  fs.writeFileSync(path.join(dir, 'logo.png'), png(2));
  fs.writeFileSync(path.join(dir, 'clip.mp4'), Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]));
  fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([0, 9, 9]));
  const git = new Git('git', process.env);

  const check = (files: Awaited<ReturnType<Git['diff']>>) => {
    const logo = files.find((f) => f.path === 'logo.png')!;
    assert.equal(logo.binary, true);
    assert.equal(logo.media?.mime, 'image/png');
    assert.deepEqual([...logo.media!.original!], [...png(1)]);
    assert.deepEqual([...logo.media!.modified!], [...png(2)]);
    const clip = files.find((f) => f.path === 'clip.mp4')!;
    assert.equal(clip.media?.mime, 'video/mp4');
    assert.equal(clip.media?.original, undefined, 'новый файл — только «стало»');
    assert.ok(clip.media?.modified?.length);
    assert.equal(files.find((f) => f.path === 'blob.bin')!.media, undefined);
  };
  // Незакоммиченные изменения (чат, рабочая копия прогона).
  check(await git.diff(dir, base));
  // Между коммитами (завершённый прогон, вкладка «Git»).
  g('add', '-A');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'media');
  check(await git.diffCommits(dir, base, 'HEAD'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stash: игнорируемые файлы окружения в keep не валят push', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-stash-env-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const main = path.join(dir, 'main');
  fs.mkdirSync(main);
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: main }).toString();
  g('init', '-q', '-b', 'main');
  g('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(main, 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(main, '.gitignore'), '.env\n');
  g('add', '-A');
  g('commit', '-qm', 'init');
  const git = new Git('git', process.env);
  const w = path.join(dir, 'w');
  g('worktree', 'add', '-q', '-b', 'w', w);

  // Как у прогона: .env скопирован в worktree и игнорируется, run.json — рабочий файл стадии.
  fs.writeFileSync(path.join(w, '.env'), 'SECRET=1\n');
  fs.writeFileSync(path.join(w, 'run.json'), '{"state":"RUNNING"}\n');
  fs.writeFileSync(path.join(w, 'a.txt'), 'правка\n');

  const sha = await git.stashExcept(w, 'проба', ['.env', 'run.json']);
  assert.ok(sha, 'stash создан, а не упал на игнорируемом .env');
  assert.equal(fs.readFileSync(path.join(w, 'a.txt'), 'utf8'), 'a\n', 'правки задачи спрятаны');
  assert.equal(fs.readFileSync(path.join(w, '.env'), 'utf8'), 'SECRET=1\n', '.env остался на месте');
  assert.equal(fs.readFileSync(path.join(w, 'run.json'), 'utf8'), '{"state":"RUNNING"}\n', 'run.json остался на месте');

  await git.restoreStash(w, sha);
  assert.equal(fs.readFileSync(path.join(w, 'a.txt'), 'utf8'), 'правка\n', 'правки вернулись');
  assert.equal(g('stash', 'list').trim(), '', 'запись убрана из списка');
});

test('stash: push упал, а дерево не сброшено — ошибка, запись убрана, индекс как был', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-stash-fail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir }).toString();
  g('init', '-q', '-b', 'main');
  g('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.env\n');
  g('add', '-A');
  g('commit', '-qm', 'init');
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'правка\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'новый\n');

  // Прежнее поведение: игнорируемый .env попадает в exclude-pathspec — git записывает stash и падает на `git add`,
  // не сбросив дерево (правки только переезжают в индекс).
  const git = new Git('git', process.env);
  (git as unknown as { stashKeeps: (d: string, k: string[]) => Promise<string[]> }).stashKeeps = async (_d, k) => k;
  await assert.rejects(git.stashExcept(dir, 'проба', ['.env']));

  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'правка\n', 'правки на месте');
  assert.equal(g('stash', 'list').trim(), '', 'осиротевшей записи в списке нет');
  assert.deepEqual(g('status', '--porcelain', '--untracked-files=all').trimEnd().split('\n').sort(), [' M a.txt', '?? new.txt']);
});

test('stash после диффа для ревью: новый файл прячется и возвращается (без «not uptodate»)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-stash-ita-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir }).toString();
  g('init', '-q', '-b', 'main');
  g('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  g('add', '-A');
  g('commit', '-qm', 'init');
  const base = g('rev-parse', 'HEAD').trim();
  fs.mkdirSync(path.join(dir, 'openspec/changes/x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'openspec/changes/x/proposal.md'), 'план\n');
  fs.writeFileSync(path.join(dir, 'openspec/changes/x/run.json'), '{}\n');
  const git = new Git('git', process.env);

  // Дифф для ревьюера видит новый файл, но индекс рабочей копии не трогает.
  assert.match(await git.diffText(dir, base), /proposal\.md/);
  assert.doesNotMatch(g('status', '--porcelain'), /^ A /m, 'в индексе нет пометок add -N');

  // Пометку мог оставить и агент — stash всё равно проходит.
  g('add', '-N', 'openspec/changes/x/proposal.md');
  const sha = await git.stashExcept(dir, 'проба', ['openspec/changes/**/run.json']);
  assert.ok(sha);
  assert.ok(!fs.existsSync(path.join(dir, 'openspec/changes/x/proposal.md')), 'новый файл спрятан');
  assert.ok(fs.existsSync(path.join(dir, 'openspec/changes/x/run.json')), 'run.json на месте');
  await git.restoreStash(dir, sha);
  assert.equal(fs.readFileSync(path.join(dir, 'openspec/changes/x/proposal.md'), 'utf8'), 'план\n', 'файл вернулся');
});

test('изменения чата: в индекс, из индекса и отмена — правка, новый файл, переименование; путь наружу — ошибка', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-stage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir }).toString();
  g('init', '-q', '-b', 'main');
  g('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(dir, 'old name.txt'), 'старое\n');
  g('add', '-A');
  g('commit', '-qm', 'init');
  const git = new Git('git', process.env);

  fs.writeFileSync(path.join(dir, 'a.txt'), 'правка\n');
  fs.writeFileSync(path.join(dir, 'new [1].txt'), 'новый\n');
  await git.stagePaths(dir, ['a.txt', 'new [1].txt']);
  assert.deepEqual((await git.stagedPaths(dir)).sort(), ['a.txt', 'new [1].txt']);
  await git.unstagePaths(dir, ['a.txt']);
  assert.deepEqual(await git.stagedPaths(dir), ['new [1].txt']);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'правка\n', 'из индекса — правка на месте');

  // Переименование: в диффе — один файл с прежним путём, отмена возвращает старое имя.
  g('mv', 'old name.txt', 'renamed.txt');
  const r = (await git.diff(dir, 'HEAD')).find((f) => f.path === 'renamed.txt');
  assert.equal(r?.status, 'R');
  assert.equal(r?.from, 'old name.txt');
  await git.discardPaths(dir, ['a.txt', 'new [1].txt', 'renamed.txt', 'old name.txt']);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'a\n');
  assert.ok(!fs.existsSync(path.join(dir, 'new [1].txt')), 'новый файл удалён');
  assert.ok(!fs.existsSync(path.join(dir, 'renamed.txt')));
  assert.equal(fs.readFileSync(path.join(dir, 'old name.txt'), 'utf8'), 'старое\n');
  assert.equal(g('status', '--porcelain'), '', 'рабочая копия чистая');

  await assert.rejects(git.discardPaths(dir, ['../outside.txt']), /вне проекта/);
  await assert.rejects(git.stagePaths(dir, [path.join(dir, 'a.txt')]), /вне проекта/);
});

test('ветки: переключение, origin/x — на локальную x с отслеживанием, новая ветка; мешающие правки и плохое имя — ошибка', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-switch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const remote = path.join(root, 'remote');
  const dir = path.join(root, 'work');
  const g = (cwd: string, ...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd })
      .toString()
      .trim();
  fs.mkdirSync(remote);
  g(remote, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(remote, 'a.txt'), 'a\n');
  g(remote, 'add', '-A');
  g(remote, 'commit', '-qm', 'init');
  g(remote, 'checkout', '-qb', 'shared');
  fs.writeFileSync(path.join(remote, 'a.txt'), 'shared\n');
  g(remote, 'commit', '-qam', 'shared');
  g(remote, 'checkout', '-q', 'main');
  // На Windows git по умолчанию отдаёт файлы с CRLF — сравниваем содержимое как записали. Настройка — при клонировании:
  // выставленная после него, она делала уже выгруженные с CRLF файлы «изменёнными», и первое же переключение падало.
  g(root, 'clone', '-q', '-c', 'core.autocrlf=false', remote, dir);
  const git = new Git('git', process.env);

  // Удалённая ветка без локальной — создаётся локальная и отслеживает origin.
  assert.equal(await git.switchBranch(dir, 'origin/shared'), 'shared');
  assert.equal(g(dir, 'branch', '--show-current'), 'shared');
  assert.equal(g(dir, 'rev-parse', '--abbrev-ref', 'shared@{upstream}'), 'origin/shared');
  // origin/main при локальной main — просто на main.
  assert.equal(await git.switchBranch(dir, 'origin/main'), 'main');
  assert.equal(g(dir, 'branch', '--show-current'), 'main');

  // Новая ветка от текущего коммита; второй раз с тем же именем — ошибка.
  assert.equal(await git.switchBranch(dir, 'feature/new', true), 'feature/new');
  assert.equal(g(dir, 'branch', '--show-current'), 'feature/new');
  await assert.rejects(git.switchBranch(dir, 'feature/new', true), /уже есть/);
  await assert.rejects(git.switchBranch(dir, 'плохое имя..', true), /Недопустимое имя/);
  await assert.rejects(git.switchBranch(dir, '--orphan'), /Недопустимое имя/);
  await assert.rejects(git.switchBranch(dir, 'nope'), /не найдена/);

  // Правка, которую переключение затёрло бы, — понятная ошибка, ветка и правка на месте.
  fs.writeFileSync(path.join(dir, 'a.txt'), 'моя правка\n');
  await assert.rejects(git.switchBranch(dir, 'shared'), /Незакоммиченные правки/);
  assert.equal(g(dir, 'branch', '--show-current'), 'feature/new');
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'моя правка\n');

  // С переносом: правка уезжает в stash, ветка меняется, правка возвращается — stash пуст.
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(dir, 'b.txt'), '1\n2\n3\n4\n5\n6\n');
  g(dir, 'add', '-A');
  g(dir, 'commit', '-qm', 'b');
  g(dir, 'checkout', '-qb', 'side');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'один\n2\n3\n4\n5\n6\n');
  g(dir, 'commit', '-qam', 'side');
  g(dir, 'checkout', '-q', 'feature/new');
  fs.writeFileSync(path.join(dir, 'b.txt'), '1\n2\n3\n4\n5\nшесть\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'новый\n');
  await assert.rejects(git.switchBranch(dir, 'side'), /Незакоммиченные правки/);
  assert.equal(await git.switchBranch(dir, 'side', false, true), 'side');
  assert.equal(g(dir, 'branch', '--show-current'), 'side');
  assert.equal(fs.readFileSync(path.join(dir, 'b.txt'), 'utf8'), 'один\n2\n3\n4\n5\nшесть\n');
  assert.equal(fs.readFileSync(path.join(dir, 'new.txt'), 'utf8'), 'новый\n');
  assert.equal(g(dir, 'stash', 'list'), '');

  // Правка спорит с веткой: переключились, спорное место помечено, копия — в stash.
  g(dir, 'checkout', '-q', '--', 'b.txt');
  fs.rmSync(path.join(dir, 'new.txt'));
  g(dir, 'checkout', '-q', 'feature/new');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'спор\n2\n3\n4\n5\n6\n');
  await assert.rejects(git.switchBranch(dir, 'side', false, true), /правки конфликтуют/);
  assert.equal(g(dir, 'branch', '--show-current'), 'side');
  assert.match(fs.readFileSync(path.join(dir, 'b.txt'), 'utf8'), /<<<<<<<[\s\S]*спор/);
  assert.match(g(dir, 'stash', 'list'), /перенос правок с feature\/new на side/);
});

test('коммит из «Изменений»: индекс или всё, пустое сообщение; ветка без пары — push -u; отставание — pull только перемоткой', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-commit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bare = path.join(root, 'origin.git');
  const dir = path.join(root, 'work');
  const other = path.join(root, 'other');
  const g = (cwd: string, ...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd })
      .toString()
      .trim();
  fs.mkdirSync(bare);
  g(bare, 'init', '-q', '--bare', '-b', 'main');
  g(root, 'clone', '-q', bare, dir);
  g(dir, 'config', 'user.name', 't');
  g(dir, 'config', 'user.email', 't@t');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  g(dir, 'add', '-A');
  g(dir, 'commit', '-qm', 'init');
  g(dir, 'push', '-q', '-u', 'origin', 'main');
  const git = new Git('git', process.env);
  assert.deepEqual(await git.syncInfo(dir), { branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, remote: true });

  // В индексе один файл — в коммит только он; второй остаётся правкой.
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a2\n');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  await git.stagePaths(dir, ['b.txt']);
  await assert.rejects(git.commitWork(dir, '   '), /сообщение коммита/);
  const h1 = await git.commitWork(dir, 'Добавить b\n\n- подробности');
  assert.match(h1, /^[0-9a-f]{7,}$/);
  assert.equal(g(dir, 'log', '-1', '--format=%B'), 'Добавить b\n\n- подробности');
  assert.equal(g(dir, 'show', '--name-only', '--format=', 'HEAD'), 'b.txt');
  assert.equal(g(dir, 'status', '--porcelain'), 'M a.txt');
  // Индекс пуст — всё.
  await git.commitWork(dir, 'Правка a');
  assert.equal(g(dir, 'status', '--porcelain'), '');
  await assert.rejects(git.commitWork(dir, 'пусто'), /Нечего коммитить/);
  assert.equal((await git.syncInfo(dir)).ahead, 2);
  assert.deepEqual(await git.recentSubjects(dir, 2), ['Правка a', 'Добавить b']);

  await git.push(dir);
  assert.equal((await git.syncInfo(dir)).ahead, 0);
  assert.equal(g(bare, 'log', '-1', '--format=%s', 'main'), 'Правка a');

  // Новая ветка без пары: push создаёт её на origin и связывает.
  g(dir, 'switch', '-qc', 'feat');
  fs.writeFileSync(path.join(dir, 'c.txt'), 'c\n');
  await git.commitWork(dir, 'c', true);
  const before = await git.syncInfo(dir);
  assert.equal(before.upstream, null);
  assert.equal(before.ahead, 1);
  await assert.rejects(git.pull(dir), /неоткуда/);
  await git.push(dir);
  assert.equal((await git.syncInfo(dir)).upstream, 'origin/feat');

  // Кто-то отправил в main — у нас отставание, pull перематывает; разошедшиеся — понятная ошибка.
  g(dir, 'switch', '-q', 'main');
  g(root, 'clone', '-q', bare, other);
  fs.writeFileSync(path.join(other, 'd.txt'), 'd\n');
  g(other, 'add', '-A');
  g(other, 'commit', '-qm', 'd');
  g(other, 'push', '-q');
  await git.fetchRemote(dir);
  assert.equal((await git.syncInfo(dir)).behind, 1);
  await git.pull(dir);
  assert.equal(g(dir, 'log', '-1', '--format=%s'), 'd');
  fs.writeFileSync(path.join(other, 'e.txt'), 'e\n');
  g(other, 'add', '-A');
  g(other, 'commit', '-qm', 'e');
  g(other, 'push', '-q');
  fs.writeFileSync(path.join(dir, 'f.txt'), 'f\n');
  await git.commitWork(dir, 'f', true);
  await assert.rejects(git.push(dir), /сначала «Получить»/);
  await git.fetchRemote(dir);
  await assert.rejects(git.pull(dir), /разошлись/);
});

test('git из «Изменений»: дополнить и отменить коммит (не отправленный), отложить и вернуть, кусок файла в индекс и из него', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purpleflow-more-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bare = path.join(root, 'origin.git');
  const dir = path.join(root, 'work');
  const g = (...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir })
      .toString()
      .trim();
  fs.mkdirSync(bare);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  execFileSync('git', ['clone', '-q', bare, dir], { stdio: 'ignore' });
  g('config', 'user.name', 't');
  g('config', 'user.email', 't@t');
  const lines = Array.from({ length: 30 }, (_, i) => `строка ${i + 1}`);
  fs.writeFileSync(path.join(dir, 'a.txt'), lines.join('\n') + '\n');
  g('add', '-A');
  g('commit', '-qm', 'init');
  g('push', '-q', '-u', 'origin', 'main');
  const git = new Git('git', process.env);

  // Отправленный коммит переписывать нельзя.
  assert.match((await git.canRewrite(dir)) ?? '', /уже отправлен/);
  await assert.rejects(git.undoLastCommit(dir), /уже отправлен/);

  fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  await git.commitWork(dir, 'Добавить b');
  assert.equal(await git.canRewrite(dir), null);
  // Дополнить: новый файл в тот же коммит, другое сообщение.
  fs.writeFileSync(path.join(dir, 'c.txt'), 'c\n');
  await git.commitWork(dir, 'Добавить b и c', false, true);
  assert.equal(g('rev-list', '--count', 'HEAD'), '2');
  assert.equal(g('show', '--name-only', '--format=%s', 'HEAD').split('\n').filter(Boolean).join(','), 'Добавить b и c,b.txt,c.txt');
  // Отменить: изменения остаются в индексе, сообщение возвращается.
  assert.equal(await git.undoLastCommit(dir), 'Добавить b и c');
  assert.equal(g('rev-list', '--count', 'HEAD'), '1');
  assert.deepEqual((await git.stagedPaths(dir)).sort(), ['b.txt', 'c.txt']);

  // Отложить и вернуть.
  await git.stashSave(dir, 'на потом');
  assert.equal(g('status', '--porcelain'), '');
  const [st] = await git.stashList(dir);
  assert.equal(st.message, 'на потом');
  await assert.rejects(git.stashSave(dir, 'пусто'), /нечего/);
  await git.stashPop(dir, st.hash);
  assert.ok(fs.existsSync(path.join(dir, 'c.txt')));
  assert.deepEqual(await git.stashList(dir), []);
  await git.stashSave(dir, 'удалю');
  await git.stashDrop(dir, (await git.stashList(dir))[0].hash);
  assert.deepEqual(await git.stashList(dir), []);
  assert.ok(!fs.existsSync(path.join(dir, 'c.txt')));

  // Два куска в одном файле: в индекс — только второй.
  const next = [...lines];
  next[2] = 'строка 3 — правка';
  next[24] = 'строка 25 — правка';
  fs.writeFileSync(path.join(dir, 'a.txt'), next.join('\n') + '\n');
  let h = await git.hunkRanges(dir, 'a.txt');
  assert.deepEqual(h, {
    staged: [],
    unstaged: [
      [3, 3],
      [25, 25],
    ],
  });
  await git.applyHunk(dir, 'a.txt', 'stage', [25, 25]);
  h = await git.hunkRanges(dir, 'a.txt');
  assert.deepEqual(h, { staged: [[25, 25]], unstaged: [[3, 3]] });
  assert.match(g('diff', '--cached'), /строка 25 — правка/);
  assert.doesNotMatch(g('diff', '--cached'), /строка 3 — правка/);
  await assert.rejects(git.applyHunk(dir, 'a.txt', 'stage', [25, 25]), /уже в индексе/);
  // Вставка строк: в индекс по её месту; убрать из индекса — по строкам HEAD.
  next.splice(10, 0, 'новая 1', 'новая 2');
  fs.writeFileSync(path.join(dir, 'a.txt'), next.join('\n') + '\n');
  await git.applyHunk(dir, 'a.txt', 'stage', [11, 12]);
  assert.match(g('diff', '--cached'), /новая 2/);
  await git.applyHunk(dir, 'a.txt', 'unstage', [25, 25]);
  h = await git.hunkRanges(dir, 'a.txt');
  assert.deepEqual(h.staged, [[10, 10]]);
  assert.doesNotMatch(g('diff', '--cached'), /строка 25 — правка/);
  assert.match(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), /строка 25 — правка/, 'рабочая копия не тронута');
});

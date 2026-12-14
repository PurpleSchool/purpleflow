import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Kernel } from './kernel.js';
import type { CoreEvent, CoreSettings, RunFile } from './types.js';
import { failureOf } from './failure.js';
import { emptyUsage } from './agents/common.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-disk-'));
  const k = new Kernel({
    dataDir: dir,
    promptsDir: dir,
    env: process.env,
    getSettings: () => ({ toolPaths: {} }) as unknown as CoreSettings,
  });
  const events: CoreEvent[] = [];
  k.on((e) => events.push(e));
  k.store.save = () => {
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  };
  const run = {
    id: 'r1',
    status: 'running',
    next: 'implement',
    attempts: [{ stage: 'implement', attempt: 1, startedAt: new Date().toISOString(), status: 'running' }],
    totals: emptyUsage(),
  } as unknown as RunFile;
  return { dir, k, events, run };
}

const updated = (events: CoreEvent[]) => events.find((e) => e.type === 'run.updated');

test('диск заполнен: ошибка стадии всё равно доходит до окна', () => {
  const { dir, k, events, run } = setup();
  try {
    const full = new Error('ENOSPC: no space left on device, write');
    k.fail(run, full.message, failureOf(full));
    const u = updated(events);
    assert.ok(u?.type === 'run.updated');
    assert.equal(u.run.status, 'stopped');
    assert.match(u.run.message ?? '', /место на диске/);
    assert.equal(u.run.attempts[0].status, 'failed');
    assert.ok(events.some((e) => e.type === 'stage.failed' && e.kind === 'disk'));
    assert.ok(events.some((e) => e.type === 'run.finished' && e.status === 'stopped'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('диск заполнен: «Стоп» пользователя доходит до окна', () => {
  const { dir, k, events, run } = setup();
  try {
    k.markStopped(run, 'Остановлено пользователем');
    const u = updated(events);
    assert.ok(u?.type === 'run.updated' && u.run.status === 'stopped');
    assert.ok(events.some((e) => e.type === 'run.finished'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

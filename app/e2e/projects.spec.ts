// Страница проекта: удаление проекта из PurpleFlow — с подтверждением, вместе с его историей, без чужих записей.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeSandbox, quit, openRepoProject } from './harness';

test('проект: «Удалить проект…» спрашивает подтверждение и убирает проект с его чатами, чужие чаты остаются', async () => {
  const box = makeSandbox();
  const dir = path.join(box.profile, 'data', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  const chat = (id: string, title: string, projectPath?: string) =>
    fs.writeFileSync(
      path.join(dir, `${id}.json`),
      JSON.stringify({
        id,
        title,
        ...(projectPath ? { projectPath } : {}),
        agent: 'claude',
        model: '',
        edits: false,
        createdAt: at,
        updatedAt: at,
        messages: [],
      }),
    );
  chat('c-demo', 'Чат в проекте', box.repo);
  chat('c-free', 'Чат без проекта');
  const l = await launch(box);
  const { page } = l;
  try {
    const history = page.getByRole('navigation', { name: 'История' });
    await expect(history.getByText('Чат в проекте')).toBeVisible();
    await page.getByRole('button', { name: 'Проекты', exact: true }).click();
    await openRepoProject(page);
    await page.getByRole('tab', { name: 'Обзор' }).click();

    // Подтверждение говорит, что удалится, и что файлы проекта не трогаем; «Отмена» ничего не меняет.
    await page.getByRole('button', { name: 'Удалить проект…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Удалить проект' });
    await expect(dialog).toContainText('Удалить проект «demo»?');
    await expect(dialog).toContainText('1 чат');
    await expect(dialog).toContainText('Папку проекта, его файлы и ветки git не трогаем');
    await expect(dialog.getByRole('button', { name: 'Отмена' })).toBeFocused();
    if (process.env.PURPLEFLOW_SHOTS) {
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(box.root, '..', 'pf-delete-project.png') });
    }
    await dialog.getByRole('button', { name: 'Отмена' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(history.getByText('Чат в проекте')).toBeVisible();

    await page.getByRole('button', { name: 'Удалить проект…' }).click();
    await page.getByRole('dialog', { name: 'Удалить проект' }).getByRole('button', { name: 'Удалить проект' }).click();
    // Вернулись к списку проектов: проекта и его чата нет, чат без проекта остался, папка на месте.
    await expect(page.getByRole('dialog', { name: 'Удалить проект' })).toHaveCount(0);
    await expect(history.getByText('Чат в проекте')).toHaveCount(0);
    await expect(history.getByText('Чат без проекта')).toBeVisible();
    expect(fs.existsSync(path.join(box.profile, 'data', 'chats', 'c-demo.json'))).toBe(false);
    expect(fs.existsSync(box.repo)).toBe(true);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    box.cleanup();
  }
});

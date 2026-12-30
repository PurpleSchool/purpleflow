import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isEmptyBalance, TOKENS_URL } from '../src/shared/balance.js';

test('пустой баланс: ноль или всё израсходовано — да, есть остаток — нет, непонятный ответ — неизвестно', () => {
  assert.equal(isEmptyBalance({ balance: { remainingUnits: '0', usedPercentage: 0 } }), true);
  assert.equal(isEmptyBalance({ balance: { remainingUnits: '-5', usedPercentage: 100 } }), true);
  assert.equal(isEmptyBalance({ balance: { remainingUnits: '1000', usedPercentage: 100 } }), true);
  assert.equal(isEmptyBalance({ balance: { remainingUnits: '1000000', usedPercentage: 92 } }), false);
  for (const x of [null, {}, { balance: null }, { balance: {} }, { balance: { remainingUnits: 'x' } }])
    assert.equal(isEmptyBalance(x), null);
});

test('ссылка на токены открывается во внешнем браузере: окно пускает только purpleschool.ru', () => {
  const u = new URL(TOKENS_URL);
  assert.equal(u.origin + u.pathname + u.hash, 'https://purpleschool.ru/ai-for-code#ai-proxy-plans');
});

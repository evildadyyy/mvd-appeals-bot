import test from 'node:test';
import assert from 'node:assert/strict';
import { AppealStore, Sessions, RateLimit, normalizeAppeal, InputError } from '../src/appeals-core.mjs';

const ctx = {
  userId: '100000000000000001',
  guildId: '100000000000000002',
  channelId: '100000000000000003',
  request: '100000000000000004',
};
const data = {
  category: 'crime',
  organization: 'uvd',
  name: 'Иван Иванов',
  passport: '123',
  body: 'тест',
  evidence: 'https://example.org/a',
};
const staff = { ...ctx, userId: '100000000000000005', messageId: '100000000000000006', staff: true };
const other = { ...staff, userId: '100000000000000007' };

test('короткое описание, обязательные HTTPS-ссылки, строгие поля', () => {
  assert.equal(normalizeAppeal(data).body, 'тест');
  for (const evidence of [
    '',
    'текст',
    'http://example.org',
    'https://name:pass@example.org',
    'https://127.0.0.1',
    'https://example.org/<here>',
    Array(6).fill(data.evidence).join('\n'),
  ]) {
    assert.throws(() => normalizeAppeal({ ...data, evidence }), InputError);
  }
  for (const override of [
    { category: 'bad' },
    { organization: 'x' },
    { name: ' ' },
    { body: '\u202etest' },
    { body: 'x'.repeat(3501) },
    { passport: '' },
  ]) {
    assert.throws(() => normalizeAppeal({ ...data, ...override }), InputError);
  }
});
test('привязка к автору, каналу, шагу и сроку сеанса', () => {
  const s = new Sessions();
  const key = s.open(ctx, { kind: 'intake', stage: 'org' }, 0);
  for (const actor of [other, { ...ctx, channelId: 'other' }, { ...ctx, guildId: 'other' }]) {
    assert.throws(() => s.read(key, actor, 'org', 1), InputError);
  }
  assert.throws(() => s.read(key, ctx, 'submit', 1), InputError);
  assert.throws(() => s.read(key, ctx, 'org', 900000), InputError);
  s.drop(key);
  assert.throws(() => s.read(key, ctx, 'org', 1), InputError);
});
test('повтор события не создаёт дубль, лимиты переживают перезапуск', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const folder = mkdtempSync(join(tmpdir(), 'mvd-test-'));
  const path = join(folder, 'db.sqlite');
  let db = new AppealStore(path);
  t.after(() => {
    db.close();
    rmSync(folder, { recursive: true });
  });
  const a = db.create(ctx, data, 1);
  db.close();
  db = new AppealStore(path);
  assert.equal(db.create(ctx, data, 2).id, a.id);
  const create = (n, at) => db.create({ ...ctx, request: '20000000000000000' + n }, data, at);
  assert.throws(() => create(1, 5000), InputError);
  create(1, 120001);
  create(2, 240001);
  assert.throws(() => create(3, 360001), InputError);
  assert.equal(db.mine(ctx.guildId, ctx.userId).length, 3);
  assert.deepEqual(db.mine(ctx.guildId, other.userId), []);
});
test('право сотрудника, автор, привязка карточки, ответственный и закрытие', (t) => {
  const db = new AppealStore(':memory:');
  t.after(() => db.close());
  const a = db.create(ctx, data);
  a.messageId = staff.messageId;
  db.save(a, false);
  for (const override of [
    { staff: false },
    { userId: ctx.userId, admin: true },
    { messageId: null },
    { messageId: 'fake' },
    { channelId: 'x' },
    { guildId: 'x' },
  ]) {
    assert.throws(() => db.transition(a.id, { ...staff, ...override }, 'take'), InputError);
  }
  db.transition(a.id, staff, 'take');
  assert.throws(() => db.transition(a.id, other, 'answer', 'text'), InputError);
  db.transition(a.id, staff, 'answer', 'Текст');
  assert.throws(() => db.transition(a.id, staff, 'answer', 'Повтор'), InputError);
  db.transition(a.id, { ...other, admin: true }, 'close');
  assert.throws(() => db.transition(a.id, staff, 'answer', 'Поздний ответ'), InputError);
  assert.equal(db.get(a.id).replies.length, 1);
});
test('общий лимит заявок действует для разных участников', (t) => {
  const db = new AppealStore(':memory:');
  t.after(() => db.close());
  const create = (n, at) =>
    db.create(
      { ...ctx, userId: String(300000000000000000n + n), request: String(400000000000000000n + n) },
      data,
      at,
    );
  for (let n = 0n; n < 20n; n++) create(n, 1);
  assert.throws(() => create(20n, 2), InputError);
  assert.ok(create(20n, 60001).id);
});
test('частые нажатия ограничиваются отдельно для каждого аккаунта', () => {
  const limit = new RateLimit();
  for (let n = 0; n < 15; n++) assert.ok(limit.allow('a', 0));
  assert.equal(limit.allow('a', 20), false);
  assert.ok(limit.allow('b', 20));
  assert.ok(limit.allow('a', 30000));
});

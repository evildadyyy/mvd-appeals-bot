import test from 'node:test';
import assert from 'node:assert/strict';
import { access } from '../src/appeals-runtime.mjs';
import { syncPanel } from '../src/panel.mjs';
import { panelContent, panelButton, startMenu } from '../src/appeals-card.mjs';
import { AppealStore } from '../src/appeals-core.mjs';

test('одна публичная кнопка, служебный переход только в меню руководства', () => {
  const cfg = { ministerRoleId: 'minister', deputyRoleId: 'deputy' };
  const roles = (id) =>
    access({ memberPermissions: { has: () => true }, member: { roles: { cache: new Set([id]) } } }, cfg);
  assert.deepEqual(roles('other'), { admin: false, staff: false });
  assert.deepEqual(roles('minister'), { admin: true, staff: true });
  assert.deepEqual(roles('deputy'), { admin: false, staff: true });
  assert.equal(startMenu('test').components[1].components.length, 1);
  assert.equal(
    startMenu('test', 'https://discord.com/channels/1/2').components[1].components[1].label,
    'Рассмотреть обращения',
  );
  assert.deepEqual(
    panelContent()
      .components[0].components.at(-1)
      .components.map((b) => b.custom_id),
    [panelButton],
  );
});
test('панель остаётся последней без дублей и удаляет только свои предыдущие копии', async (t) => {
  const store = new AppealStore(':memory:');
  t.after(() => store.close());
  const records = new Map();
  let seq = 0;
  function post(user, customId) {
    const id = String(++seq);
    const m = {
      id,
      author: { id: user },
      components: [{ components: [{ components: [{ customId }] }] }],
      delete: async () => records.delete(id),
    };
    records.set(id, m);
    return m;
  }
  const ch = {
    id: 'public',
    guildId: 'guild',
    send: async () => post('bot', panelButton),
    messages: {
      fetch: async ({ message }) => (message ? records.get(message) : new Map([...records].reverse())),
    },
  };
  const sync = () => syncPanel(ch, store, 'bot');
  const first = await sync();
  assert.equal(first, await sync());
  const other = post('other', panelButton);
  const note = post('bot', 'unrelated');
  const oldSend = ch.send;
  ch.send = async () => {
    throw Error('offline');
  };
  await assert.rejects(sync());
  assert.ok(records.has(first));
  ch.send = oldSend;
  const second = await sync();
  assert.deepEqual([...records.keys()], [other.id, note.id, second]);
  assert.equal(store.panel('guild').message, second);
  records.delete(second);
  assert.notEqual(await sync(), second);
});

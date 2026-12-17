import test from 'node:test';
import assert from 'node:assert/strict';
import { access } from '../src/appeals-runtime.mjs';
import { ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { intakeChannel, syncPanel, watchPanel } from '../src/panel.mjs';
import { panelContent, panelButton, startMenu, organizationMenu } from '../src/appeals-card.mjs';
import { AppealStore } from '../src/appeals-core.mjs';

test('две публичные кнопки, служебный переход только в меню руководства', () => {
  assert.doesNotMatch(
    JSON.stringify(panelContent()),
    /Перед подачей|игрового паспорта|HTTPS|доказательства|Ответ и статус|Электронная приёмная/iu,
  );
  const cfg = { ministerRoleId: 'minister', deputyRoleId: 'deputy' };
  const roles = (id) =>
    access({ memberPermissions: { has: () => true }, member: { roles: { cache: new Set([id]) } } }, cfg);
  assert.deepEqual(roles('other'), { admin: false, staff: false });
  assert.deepEqual(roles('minister'), { admin: true, staff: true });
  assert.deepEqual(roles('deputy'), { admin: false, staff: true });
  assert.equal(startMenu('test').components[0].components.at(-1).components.length, 1);
  assert.equal(
    startMenu('test', true).components[0].components.at(-1).components[1].label,
    'Рассмотреть обращения',
  );
  assert.deepEqual(
    panelContent()
      .components[0].components.find((part) => part.type === 1)
      .components.map((b) => b.custom_id),
    [panelButton, 'mine:0'],
  );
});
test('в меню подачи нет счётчика шагов и подписи о времени сеанса', () => {
  for (const menu of [startMenu('test'), organizationMenu('test', 'crime')]) {
    assert.equal(menu.flags, 32768);
    assert.equal(menu.components[0].type, 17);
    assert.deepEqual(
      menu.components[0].components.map((c) => c.type),
      [10, 1, 14, 1],
    );
    assert.equal(menu.embeds, undefined);
    assert.doesNotMatch(JSON.stringify(menu), /Личное меню|15 минут|\d из 3/);
  }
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

test('при запуске старая панель обновляется на месте только один раз', async (t) => {
  const store = new AppealStore(':memory:');
  t.after(() => store.close());
  let edits = 0;
  const old = {
    id: 'original',
    author: { id: 'bot' },
    components: [{ components: [{ components: [{ customId: panelButton }] }] }],
    edit: async (data) => {
      edits++;
      assert.equal(data.files.length, 1);
      old.components = JSON.parse(JSON.stringify(data.components).replaceAll('custom_id', 'customId'));
      return old;
    },
  };
  const channel = {
    id: 'public',
    guildId: 'guild',
    messages: { fetch: async () => new Map([[old.id, old]]) },
  };
  assert.equal(await syncPanel(channel, store, 'bot'), old.id);
  assert.equal(await syncPanel(channel, store, 'bot'), old.id);
  assert.equal(edits, 1);
});
test('первая ошибка загрузки панели передаётся процедуре запуска', async (t) => {
  const store = new AppealStore(':memory:');
  t.after(() => store.close());
  const channel = {
    guildId: 'guild',
    messages: {
      fetch: async () => {
        throw Error('offline');
      },
    },
  };
  const panel = watchPanel(channel, store, 'bot', assert.fail);
  t.after(() => panel.stop());
  await assert.rejects(panel.refresh(true), /offline/);
  assert.ok(!store.panel('guild'));
});

test('бот запрашивает только указанный канал по ID, без поиска по имени и создания', async () => {
  const cfg = { guildId: '100000000000000001', panelChannelId: '100000000000000002' };
  const channel = {
    id: cfg.panelChannelId,
    name: 'любое-название',
    guildId: cfg.guildId,
    type: ChannelType.GuildText,
    permissionsFor: () => ({ has: (permissions) => !permissions.includes(P.ManageChannels) }),
  };
  const calls = [];
  const guild = {
    id: cfg.guildId,
    members: { me: {} },
    channels: {
      fetch: async (id) => {
        calls.push(id);
        return channel;
      },
      create: assert.fail,
    },
  };
  await assert.rejects(intakeChannel(guild, { ...cfg, panelChannelId: null }), /panelChannelId/);
  assert.deepEqual(calls, []);
  assert.equal(await intakeChannel(guild, cfg), channel);
  assert.deepEqual(calls, [cfg.panelChannelId]);
  guild.channels.fetch = async () => null;
  await assert.rejects(intakeChannel(guild, cfg), /не найден/);
  guild.channels.fetch = async () => ({ ...channel, guildId: '100000000000000005' });
  await assert.rejects(intakeChannel(guild, cfg), /текстовый канал/);
  guild.channels.fetch = async () => ({ ...channel, type: ChannelType.GuildVoice });
  await assert.rejects(intakeChannel(guild, cfg), /текстовый канал/);
});

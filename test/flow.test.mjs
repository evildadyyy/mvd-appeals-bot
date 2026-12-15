import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, PermissionFlagsBits as P, MessageFlags } from 'discord.js';
import { AppealStore } from '../src/appeals-core.mjs';
import { createService } from '../src/appeals-runtime.mjs';

const guildId = '100000000000000001',
  channelId = '100000000000000002',
  bot = '100000000000000003';
const applicant = '100000000000000004',
  reviewer = '100000000000000005',
  role = '100000000000000006';
const msg = '100000000000000007';
const form = {
  name: 'Тест Анкеты',
  passport: '123',
  body: 'Тест',
  evidence: 'https://example.org/test',
  contact: '',
};
function fixture(t) {
  const db = new AppealStore(':memory:');
  t.after(() => db.close());
  const records = { sent: [], dm: [], edits: [] };
  const cache = new Map([[guildId, { id: guildId, deny: new Set([P.ViewChannel]), allow: new Set() }]]);
  const channel = {
    guildId,
    id: channelId,
    type: ChannelType.GuildText,
    permissionOverwrites: { cache },
    permissionsFor: () => ({ has: () => true }),
    send: async (body) => {
      records.sent.push(body);
      return { id: msg };
    },
    messages: { edit: async (id, body) => records.edits.push({ id, body }) },
  };
  const client = {
    user: { id: bot },
    channels: { fetch: async () => channel },
    users: {
      send: async (id, body) => {
        records.dm.push({ id, body });
        throw { code: 50007 };
      },
    },
  };
  const service = createService(client, db, {
    guildId,
    notificationChannelId: channelId,
    reviewerRoleId: role,
  });
  let request = 200000000000000000n;
  async function act(
    action,
    { user = applicant, number, value, fields, staff = false, messageId, channelOverride } = {},
  ) {
    const i = {
      user: { id: user },
      guildId,
      channelId: channelOverride ?? channelId,
      applicationId: bot,
      id: String(request++),
      message: messageId ? { id: messageId } : null,
      memberPermissions: { has: () => false },
      member: { roles: { cache: new Set(staff ? [role] : []) } },
      customId: action,
      commandName: action.slice(1),
      options: { getString: () => number },
      values: [value],
      fields: { getTextInputValue: (k) => fields[k] },
      isChatInputCommand: () => action.startsWith('/'),
      isButton: () => /^(retry|take|reply|close):/.test(action),
      isModalSubmit: () => !!fields,
      isStringSelectMenu: () => !!value,
      reply: async (x) => {
        assert.equal(x.flags, MessageFlags.Ephemeral);
        i.out = x;
      },
      deferReply: async (x) => {
        assert.equal(x.flags, MessageFlags.Ephemeral);
        i.deferred = true;
      },
      editReply: async (x) => {
        i.out = x;
      },
      update: async (x) => {
        i.out = x;
      },
      showModal: async (builder) => {
        i.out = builder.toJSON();
      },
    };
    await service.handle(i);
    return i.out;
  }
  async function open() {
    const start = await act('/обращение');
    const org = await act(start.components[0].components[0].custom_id, { value: 'crime' });
    return (await act(org.components[0].components[0].custom_id, { value: 'uvd' })).custom_id;
  }
  return { db, act, open, records, service, cache };
}

test('анкета → исправление → карточка → сотрудник → закрытые ЛС → ответ в личной истории', async (t) => {
  const { db, act, open, records } = fixture(t);
  const modal = await open();
  const bad = await act(modal, { fields: { ...form, evidence: 'тест' } });
  const retry = await act(bad.components[0].components[0].custom_id);
  assert.equal(retry.components[0].component.value, form.name);
  const result = await act(retry.custom_id, { fields: form });
  const [a] = db.mine(guildId, applicant);
  assert.ok(result.content.includes(a.id));
  await act(modal, { fields: form });
  assert.equal(records.sent.length, 1);
  assert.equal(a.userId, applicant);
  const staff = { user: reviewer, staff: true, messageId: msg };
  await act('take:' + a.id, staff);
  const answer = await act('reply:' + a.id, staff);
  await act(answer.custom_id, { ...staff, staff: false, fields: { answer: 'Нельзя' } });
  assert.equal(records.dm.length, 0);
  await act(answer.custom_id, { ...staff, fields: { answer: 'Ваш ответ' } });
  assert.equal(records.dm.length, 1);
  assert.equal(records.dm[0].id, applicant);
  assert.equal(db.get(a.id).replies[0].delivery, 'failed');
  assert.ok((await act('/мои', { number: a.id })).files[0].attachment.toString().includes('Ваш ответ'));
  assert.equal((await act('/мои', { number: a.id, user: reviewer })).files, undefined);
  assert.equal((await act('/дело', { number: a.id })).files, undefined);
  assert.ok((await act('/дело', { ...staff, number: a.id })).files);
  await act('close:' + a.id, staff);
  assert.equal(db.get(a.id).status, 'closed');
});
test('очередь сохраняет заявку при открытом канале и доставляет один раз после исправления', async (t) => {
  const { db, act, open, records, service, cache } = fixture(t);
  const rule = cache.get(guildId);
  cache.clear();
  const result = await act(await open(), { fields: form });
  assert.match(result.content, /задерживается/u);
  assert.equal(records.sent.length, 0);
  assert.equal(db.pending(guildId).length, 1);
  cache.set(guildId, rule);
  await service.flush();
  await service.flush();
  assert.equal(records.sent.length, 1);
  assert.equal(db.pending(guildId).length, 0);
});

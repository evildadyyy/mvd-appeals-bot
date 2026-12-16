import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, PermissionFlagsBits as P, MessageFlags } from 'discord.js';
import { AppealStore } from '../src/appeals-core.mjs';
import { createService } from '../src/appeals-runtime.mjs';

const guildId = '100000000000000001',
  channelId = '100000000000000011',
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
  db.savePanel(guildId, '100000000000000011', '100000000000000012');
  const records = { sent: [], dm: [], edits: [] };
  const cache = new Map([[guildId, { id: guildId, deny: new Set([P.ViewChannel]), allow: new Set() }]]);
  const channel = {
    guildId,
    id: channelId,
    type: ChannelType.GuildText,

    permissionsFor: () => ({ has: () => true }),
    send: async (body) => {
      records.sent.push(body);
      return { id: msg };
    },
    messages: { edit: async (id, body) => records.edits.push({ id, body }) },
  };
  const client = {
    user: { id: bot },
    channels: { fetch: async () => (cache.size ? channel : null) },
    users: {
      send: async (id, body) => {
        records.dm.push({ id, body });
        throw { code: 50007 };
      },
    },
  };
  const service = createService(client, db, {
    guildId,
    panelChannelId: channelId,
    reviewerRoleId: role,
  });
  let request = 200000000000000000n;
  async function act(
    action,
    { user = applicant, value, fields, staff = false, messageId, channelOverride } = {},
  ) {
    const i = {
      user: { id: user },
      guildId,
      channelId: channelOverride ?? (staff || messageId === msg ? channelId : '100000000000000011'),
      applicationId: bot,
      id: String(request++),
      message: messageId
        ? { id: messageId, flags: new Set(messageId === msg ? [] : [MessageFlags.Ephemeral]) }
        : null,
      memberPermissions: { has: () => false },
      member: { roles: { cache: new Set(staff ? [role] : []) } },
      customId: action,
      values: [value],
      fields: { getTextInputValue: (k) => fields[k] },
      isButton: () => /^(intake|review|inbox|mine|retry|take|reply|close):/.test(action),
      isModalSubmit: () => !!fields,
      isStringSelectMenu: () => !!value,
      reply: async (x) => {
        assert.equal(x.flags, MessageFlags.Ephemeral);
        i.out = x;
      },
      deferUpdate: async () => {
        i.deferred = true;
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
    const start = await act('intake:start', {
      channelOverride: '100000000000000011',
      messageId: '100000000000000012',
    });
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
  const publicClick = { user: reviewer, staff: true, messageId: msg };
  const staff = { ...publicClick, messageId: '100000000000000009' };
  const review = 'review:' + a.id;
  assert.equal((await act(review, { messageId: msg })).embeds, undefined);
  assert.equal((await act(review, staff)).embeds, undefined);
  const view = await act(review, publicClick);
  const [take, reply, close] = view.components.at(-1).components;
  await act(take.custom_id, staff);
  assert.equal(db.get(a.id).assignee, reviewer);
  const answer = await act(reply.custom_id, staff);
  await act(answer.custom_id, { ...staff, staff: false, fields: { answer: 'Нельзя' } });
  assert.equal(records.dm.length, 0);
  await act(answer.custom_id, { ...staff, fields: { answer: 'Ваш ответ' } });
  assert.equal(records.dm.length, 1);
  assert.equal(records.dm[0].id, applicant);
  assert.equal(db.get(a.id).replies[0].delivery, 'failed');
  const list = await act('mine:0');
  assert.equal(list.components[0].components[0].options[0].value, a.id);
  const myCase = await act('record:mine', { value: a.id });
  assert.ok(myCase.embeds[0].description.includes(form.body));
  assert.equal((await act('record:mine', { value: a.id, user: reviewer })).embeds, undefined);
  assert.ok(
    (await act('personal:' + a.id, { value: '1', messageId: 'private' })).embeds[0].description.includes(
      'Ваш ответ',
    ),
  );
  assert.equal((await act('inbox:0')).embeds, undefined);
  assert.equal((await act('inbox:0', staff)).components[0].components[0].options[0].value, a.id);
  assert.deepEqual(records.sent[0].allowedMentions.roles, [role]);
  for (const payload of [records.sent[0], ...records.edits.map((x) => x.body)]) {
    assert.ok(!payload.files && !JSON.stringify(payload).includes(form.name));
  }
  assert.ok(records.edits.every((x) => !x.body.allowedMentions.roles));
  await act(close.custom_id, staff);
  assert.equal(db.get(a.id).status, 'closed');
});
test('очередь сохраняет заявку при недоступном канале и доставляет один раз после исправления', async (t) => {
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

test('перенос старой заявки не повторяет упоминания и не переносит персональные данные', async (t) => {
  const { db, records, service } = fixture(t);
  const a = db.create(
    { guildId, userId: applicant, channelId: '100000000000000017', request: '100000000000000018' },
    { ...form, category: 'crime', organization: 'uvd' },
  );
  a.messageId = '100000000000000019';
  db.save(a, false);
  db.moveToPanel(guildId, channelId);
  await service.flush();
  db.moveToPanel(guildId, channelId);
  await service.flush();
  assert.equal(records.sent.length, 1);
  assert.equal(records.sent[0].allowedMentions.roles, undefined);
  assert.ok(!JSON.stringify(records.sent).includes(form.name));
  assert.equal(db.get(a.id).messageId, msg);
  assert.equal(db.get(a.id).body, form.body);
});

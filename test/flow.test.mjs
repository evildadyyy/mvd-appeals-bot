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
const rows = (menu) =>
  menu.components[0].components.filter((c) => c.type === 1).map((c) => c.components);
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
    { user = applicant, value, fields, staff = false, messageId, channelOverride, fail } = {},
  ) {
    const i = {
      user: { id: user },
      guildId,
      channelId: channelOverride ?? (staff || messageId === msg ? channelId : '100000000000000011'),
      applicationId: bot,
      id: String(request++),
      message: messageId
        ? {
            id: messageId,
            flags: new Set(
              [msg, '100000000000000012'].includes(messageId) ? [] : [MessageFlags.Ephemeral],
            ),
          }
        : null,
      memberPermissions: { has: () => false },
      member: { roles: { cache: new Set(staff ? [role] : []) } },
      customId: action,
      values: [value],
      fields: { getTextInputValue: (k) => fields[k] },
      isButton: () =>
        /^(intake|review|inbox|mine|retry|reuse|ticket|back|org|take|reply|close):/.test(action),
      isModalSubmit: () => !!fields,
      isStringSelectMenu: () => !!value,
      reply: async (x) => {
        assert.ok(x.flags & MessageFlags.Ephemeral);
        if (fail) throw Error('Unexpected retry');
        i.out = x;
      },
      deferUpdate: async () => {
        if (fail === 'defer') throw { code: 10062 };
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
        if (fail === 'modal') throw { code: 10062 };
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
    const org = await act(rows(start)[0][0].custom_id, { value: 'crime' });
    return (await act(rows(org)[0][0].custom_id)).custom_id;
  }
  return { db, act, open, records, service, cache };
}

test('анкета → исправление → карточка → сотрудник → закрытые ЛС → ответ в личной истории', async (t) => {
  const { db, act, open, records } = fixture(t);
  const modal = await open();
  const bad = await act(modal, { fields: { ...form, evidence: 'тест' } });
  const retry = await act(bad.components[0].components[0].custom_id);
  assert.equal(retry.components[2].component.value, form.name);
  const result = await act(retry.custom_id, { fields: form });
  const [a] = db.mine(guildId, applicant);
  assert.equal(result.embeds[0].fields[0].value, a.id);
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
  assert.ok(myCase.embeds[0].description.includes('Ваш ответ'));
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
  assert.match(result.embeds[0].description, /задерживается/u);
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

test('закрытие формы, смена категории и ведомства, защита старой анкеты и личного статуса', async (t) => {
  const { db, act, open } = fixture(t);
  const first = await open();
  const key = first.split(':')[1];
  const again = await act('org:' + key + ':uvd');
  assert.notEqual(again.custom_id, first);
  assert.match((await act(first, { fields: form })).content, /устарела/);
  const menu = await act('back:' + key);
  const org = await act(rows(menu)[0][0].custom_id, { value: 'thanks' });
  assert.deepEqual(
    rows(org)[0].map((b) => b.label),
    ['УВД по ЦАО', 'УГИБДД', 'ФСВНГ'],
  );
  const modal = await act(rows(org)[0][1].custom_id);
  assert.match(modal.components[0].component.placeholder, /поблагодарить/);
  assert.equal(db.mine(guildId, applicant).length, 0);
  const receipt = await act(modal.custom_id, { fields: form });
  const [a] = db.mine(guildId, applicant);
  assert.equal(a.category, 'thanks');
  assert.equal(a.organization, 'gibdd');
  const status = receipt.components[0].components[0].custom_id;
  assert.equal((await act(status, { user: reviewer })).embeds, undefined);
  assert.ok((await act(status)).embeds[0].footer.text.includes(a.id));
});
test('по запросу подставляются только собственные игровые данные, без описания и ссылок', async (t) => {
  const { db, act } = fixture(t);
  db.create(
    { guildId, channelId, userId: applicant, request: '100000000000000111' },
    { ...form, category: 'crime', organization: 'uvd', contact: 'example' },
    Date.now() - 180000,
  );
  const choose = async (user) => {
    const start = await act('intake:start', { messageId: '100000000000000012', user });
    return act(rows(start)[0][0].custom_id, { value: 'crime', user });
  };
  const other = await choose(reviewer);
  assert.ok(!JSON.stringify(other).includes('reuse:'));
  const org = await choose(applicant);
  const toggle = rows(org)[1].find((b) => b.custom_id.startsWith('reuse:')).custom_id;
  const action = rows(org)[0][0].custom_id;
  assert.ok(!(await act(action)).components.some((x) => x.component.value));
  assert.equal((await act(toggle, { user: reviewer })).embeds, undefined);
  await act(toggle);
  const filled = await act(action);
  assert.deepEqual(
    filled.components.map((x) => x.component.value),
    [undefined, undefined, form.name, form.passport, 'example'],
  );
  await act(toggle);
  assert.ok(!(await act(action)).components.some((x) => x.component.value));
});
test('фильтр личной очереди сотрудника проверяет роль и исключает закрытые дела', async (t) => {
  const { act, open, db } = fixture(t);
  await act(await open(), { fields: form });
  const [a] = db.mine(guildId, applicant);
  const staff = { user: reviewer, staff: true, messageId: 'private' };
  const review = await act('review:' + a.id, { ...staff, messageId: msg });
  const [take, , close] = review.components.at(-1).components;
  await act(take.custom_id, staff);
  assert.equal((await act('filter:inbox', { value: 'assigned' })).embeds, undefined);
  const list = await act('filter:inbox', { ...staff, value: 'assigned' });
  assert.equal(list.components[0].components[0].options[0].value, a.id);
  const refresh = list.components.at(-1).components[0].custom_id;
  assert.equal(refresh, 'inbox:0:assigned');
  await act(close.custom_id, staff);
  assert.equal((await act(refresh, staff)).embeds[0].fields.length, 0);
  assert.equal((await act('filter:inbox', { ...staff, value: 'closed' })).embeds[0].fields.length, 1);
});

test('фильтр новых дел сохраняет порядок и возвращает к первой странице при сокращении очереди', async (t) => {
  const { db, act } = fixture(t);
  const staff = { user: reviewer, staff: true, messageId: 'private' };
  const cases = [];
  for (let j = 0; j < 6; j++) {
    const userId = '10000000000000003' + j;
    const a = db.create(
      { guildId, channelId, userId, request: '10000000000000006' + j },
      { ...form, category: 'crime', organization: 'uvd' },
      Date.now() - 60000 + 1000 * j,
    );
    a.messageId = '10000000000000007' + j;
    db.save(a, false);
    cases.push(a);
  }
  const first = await act('filter:inbox', { ...staff, value: 'new' });
  assert.equal(first.components[0].components[0].options[0].value, cases[0].id);
  const next = first.components.at(-1).components.at(-1).custom_id;
  assert.equal(next, 'inbox:5:new');
  const last = await act(next, staff);
  assert.equal(last.components[0].components[0].options[0].value, cases[5].id);
  cases[0].status = 'working';
  db.save(cases[0], false);
  const refreshed = await act(last.components.at(-1).components.at(-1).custom_id, staff);
  assert.equal(refreshed.embeds[0].fields.length, 5);
  assert.equal(refreshed.components[0].components[0].options[0].value, cases[1].id);
});

test('история с общей панели видна только автору и не отменяет уже открытую форму', async (t) => {
  const { act, open, records } = fixture(t);
  const panel = { messageId: '100000000000000012' };
  const modal = await open();
  const empty = await act('mine:0', panel);
  assert.equal(empty.flags, MessageFlags.Ephemeral);
  assert.equal(empty.embeds[0].title, 'У вас пока нет обращений');
  assert.equal((await act(empty.components[0].components[0].custom_id, panel)).embeds, undefined);
  const receipt = await act(modal, { fields: form });
  const own = await act('mine:0', panel);
  assert.equal(own.flags, MessageFlags.Ephemeral);
  assert.ok(own.embeds[0].fields[0].name.includes(receipt.embeds[0].fields[0].value));
  const other = await act('mine:0', { ...panel, user: reviewer });
  assert.equal(other.embeds[0].title, empty.embeds[0].title);
  const menu = await act(other.components[0].components[0].custom_id, {
    messageId: 'private',
    user: reviewer,
  });
  assert.equal(rows(menu)[0][0].options.length, 8);
  assert.equal(records.sent.length, 1);
});

test('истёкшее нажатие не меняет экран, подстановку или последнюю открытую анкету', async (t) => {
  const { act, db } = fixture(t);
  db.create(
    { guildId, channelId, userId: applicant, request: '100000000000000111' },
    { ...form, category: 'crime', organization: 'uvd' },
    Date.now() - 180000,
  );
  const start = await act('intake:start', { messageId: '100000000000000012' });
  const category = rows(start)[0][0].custom_id;
  assert.equal(await act(category, { value: 'crime', fail: 'defer' }), undefined);
  const org = await act(category, { value: 'crime' });
  const [[first, second], [, toggle]] = rows(org);
  assert.equal(await act(toggle.custom_id, { fail: 'defer' }), undefined);
  const modal = await act(first.custom_id);
  assert.ok(!modal.components.some((c) => c.component.value));
  assert.equal(await act(second.custom_id, { fail: 'modal' }), undefined);
  const receipt = await act(modal.custom_id, { fields: form });
  assert.ok(receipt.embeds[0].author.name.includes('УВД по ЦАО'));
});

test('старая привязка в базе не подменяет канал из конфигурации', async (t) => {
  const { db, service, act, records } = fixture(t);
  const stale = '100000000000000099';
  db.savePanel(guildId, stale, msg);
  await assert.rejects(service.channel(), /не настроена/);
  const attempt = await act('intake:start', { messageId: msg, channelOverride: stale });
  assert.match(attempt.content, /действующий канал/);
  assert.equal(records.sent.length, 0);
});

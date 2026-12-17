import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAppealCard, privateRecord, intakeModal } from '../src/appeals-card.mjs';
import { CATEGORIES, ORGANIZATIONS } from '../src/appeals-core.mjs';
import { validateConfig } from '../src/appeals-runtime.mjs';

test('публичное уведомление не раскрывает личные сведения, полные тексты читаются без вложений', () => {
  const a = {
    id: 'MVD-1234567890AB',
    organization: 'fsvng',
    category: 'complaint',
    status: 'answered',
    userId: '100000000000000000',
    assignee: '200000000000000000',
    name: '*'.repeat(100),
    passport: '_'.repeat(40),
    body: '@everyone ' + '⚡'.repeat(3490),
    evidence: 'https://example.org/' + 'a'.repeat(980),
    contact: '*'.repeat(150),
    createdAt: 1,
    replies: [{ text: '~'.repeat(3500), at: 2, delivery: 'failed' }],
  };
  const roles = ['100000000000000001', '100000000000000002'];
  const card = renderAppealCard(a, roles, true);
  assert.equal(card.components[0].content, '<@&' + roles[0] + '>  <@&' + roles[1] + '>');
  assert.deepEqual(card.allowedMentions.roles, roles);
  assert.equal(renderAppealCard(a, roles).allowedMentions.roles, undefined);
  for (const field of [
    a.name,
    a.passport,
    a.evidence,
    a.body,
    a.userId,
    a.replies[0].text,
    '@everyone',
    '.txt',
  ])
    assert.ok(!JSON.stringify(card).includes(field));
  const view = privateRecord(a, 'secret');
  assert.equal(view.embeds[0].description, a.body.replace('@', '＠'));
  assert.ok(privateRecord(a, null, 1).embeds[0].description.includes(a.replies[0].text));
  assert.ok(!view.files && !card.files);
  assert.deepEqual(
    view.components.at(-1).components.map((b) => b.label),
    ['Взять на рассмотрение', 'Ответить', 'Закрыть'],
  );
  assert.equal(privateRecord(a).components.length, 1);
});
test('в форме пять полей, ID ввести нельзя, доказательства обязательны', () => {
  const fields = intakeModal('key', { organization: 'uvd' })
    .toJSON()
    .components.map((x) => x.component);
  assert.deepEqual(
    fields.map((f) => f.custom_id),
    ['body', 'evidence', 'name', 'passport', 'contact'],
  );
  assert.equal(fields[1].required, true);
  assert.equal(fields[4].required, false);
});
test('роль everyone и неверные ID каналов не допускаются', () => {
  const cfg = { guildId: '100000000000000001', panelChannelId: '100000000000000002' };
  const bot = '100000000000000003';
  assert.throws(() => validateConfig({ ...cfg, ministerRoleId: cfg.guildId }, bot));
  assert.doesNotThrow(() => validateConfig(cfg, bot));
  for (const panelChannelId of [null, undefined, '', 'fake', 123]) {
    assert.throws(() => validateConfig({ ...cfg, panelChannelId }, bot), /panelChannelId/);
  }
});

test('в каждой категории своя подсказка для всех трёх ведомств', () => {
  const hints = new Set();
  for (const category of CATEGORIES.keys()) {
    for (const [organization, name] of ORGANIZATIONS) {
      const modal = intakeModal('key', { category, organization }).toJSON();
      assert.equal(modal.title, 'Обращение в ' + name);
      assert.equal(modal.components[0].label, CATEGORIES.get(category));
      const hint = modal.components[0].component.placeholder;
      assert.ok(hint.length > 0 && hint.length <= 100);
      hints.add(hint);
    }
  }
  assert.equal(hints.size, CATEGORIES.size);
});

test('публичная карточка показывает статус, номер, время и широкую кнопку снизу без данных анкеты', () => {
  for (const status of ['new', 'working', 'answered', 'closed']) {
    const a = { status, id: 'MVD-1234567890AB', createdAt: 200000, name: 'Тест', contact: 'скрыто' };
    const msg = renderAppealCard(a);
    const section = msg.components[1];
    assert.deepEqual(
      section.components.map((c) => c.type),
      [10, 10, 14, 1],
    );
    assert.ok(section.components[0].content.startsWith('### '));
    assert.ok(section.components[1].content.includes(a.id));
    assert.ok(section.components[1].content.includes('<t:200:f>'));
    assert.doesNotMatch(section.components[1].content, /[\r\n]/);
    const [review] = section.components.at(-1).components;
    assert.equal(review.custom_id, 'review:' + a.id);
    assert.match(review.label, /Рассмотреть обращение/);
    assert.ok(review.label.length <= 80);
    assert.doesNotMatch(JSON.stringify(msg), /Тест|скрыто/);
  }
});
test('личная карточка сохраняет абзацы, выводит реквизиты списком и подписывает ссылки', () => {
  const a = {
    id: 'MVD-1234567890AB',
    category: 'crime',
    organization: 'uvd',
    status: 'new',
    createdAt: 1,
    userId: '100000000000000004',
    name: 'Тест Анкеты',
    passport: '123-456',
    contact: '98765',
    body: 'Первая строка.\nВторая строка.',
    evidence: 'https://example.org/folder/video\nhttps://media.example.org/file',
    replies: [],
  };
  const [view] = privateRecord(a, 'secret').embeds;
  assert.equal(view.title, CATEGORIES.get(a.category));
  assert.equal(view.description, a.body);
  assert.equal(view.footer.text, '№ ' + a.id);
  assert.equal(JSON.stringify(view).split('Зарегистрировано').length, 2);
  assert.ok(view.fields.every((f) => !f.inline));
  for (const field of [a.name, a.passport, a.userId, a.contact])
    assert.ok(view.fields[0].value.includes(field));
  assert.equal(
    view.fields[1].value,
    '[1 · example.org](https://example.org/folder/video)\n[2 · media.example.org](https://media.example.org/file)',
  );
  a.body = '[подмена](https://example.org) @everyone';
  assert.equal(privateRecord(a).embeds[0].description, '\\[подмена\\](https://example.org) ＠everyone');
});

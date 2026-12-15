import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAppealCard, fullRecord, intakeModal } from '../src/appeals-card.mjs';
import { commands, validateConfig, checkChannel } from '../src/appeals-runtime.mjs';
import { PermissionFlagsBits as P, ChannelType } from 'discord.js';

test('длинное обращение укладывается в лимит карточки, полностью доступно в файле', () => {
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
  const card = renderAppealCard(a),
    items = card.components[0].components;
  const content = items
    .filter((c) => c.type === 10)
    .map((c) => c.content)
    .join('');
  assert.ok(content.length <= 4000);
  assert.ok(items.length <= 10);
  assert.ok(!content.includes('@everyone'));
  assert.deepEqual(card.allowedMentions.parse, []);
  assert.deepEqual(
    items.at(-1).components.map((b) => b.label),
    ['Принять в работу', 'Ответить', 'Закрыть'],
  );
  assert.ok(fullRecord(a).files[0].attachment.toString().includes(a.body));
});
test('в форме пять полей, ID ввести нельзя, доказательства обязательны', () => {
  const fields = intakeModal('key', { organization: 'uvd' })
    .toJSON()
    .components.map((x) => x.component);
  assert.deepEqual(
    fields.map((f) => f.custom_id),
    ['name', 'passport', 'body', 'evidence', 'contact'],
  );
  assert.equal(fields[3].required, true);
  assert.equal(fields[4].required, false);
  assert.equal(commands.length, 3);
});
test('публичный канал, лишнее разрешение и роль everyone блокируются', () => {
  const cfg = {
    guildId: '100000000000000001',
    notificationChannelId: '100000000000000002',
    reviewerRoleId: null,
  };
  const bot = '100000000000000003';
  assert.throws(() => validateConfig({ ...cfg, reviewerRoleId: cfg.guildId }, bot));
  const cache = new Map();
  const c = {
    type: ChannelType.GuildText,
    guildId: cfg.guildId,
    id: cfg.notificationChannelId,
    permissionsFor: () => ({ has: () => true }),
    permissionOverwrites: { cache },
  };
  assert.throws(() => checkChannel(c, cfg, bot));
  cache.set(cfg.guildId, { id: cfg.guildId, deny: new Set([P.ViewChannel]), allow: new Set() });
  assert.equal(checkChannel(c, cfg, bot), c);
  cache.set('outsider', { id: 'outsider', allow: new Set([P.ViewChannel]) });
  assert.throws(() => checkChannel(c, cfg, bot));
});

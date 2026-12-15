import { fileURLToPath } from 'node:url';
import { ChannelType, MessageFlags, PermissionFlagsBits as P } from 'discord.js';
import {
  CATEGORIES,
  ORGANIZATIONS,
  Sessions,
  RateLimit,
  InputError,
  ensure,
  authorize,
  snowflake,
} from './appeals-core.mjs';
import {
  panelButton,
  startMenu,
  organizationMenu,
  intakeModal,
  retryRow,
  answerModal,
  renderAppealCard,
  responseEmbed,
  fullRecord,
  history,
  noMentions,
} from './appeals-card.mjs';

const eph = { flags: MessageFlags.Ephemeral, allowedMentions: noMentions };

const reviewRoles = (cfg) =>
  [cfg.ministerRoleId, cfg.deputyRoleId, cfg.reviewerRoleId].filter((id) => id != null);
export function access(i, cfg) {
  const has = (id) => !!(id && i.member?.roles?.cache?.has(id));
  const minister = has(cfg.ministerRoleId);
  const fallback = !reviewRoles(cfg).length && !!i.memberPermissions?.has(P.Administrator);
  return { admin: minister || fallback, staff: fallback || reviewRoles(cfg).some(has) };
}
export function validateConfig(cfg, appId) {
  ensure(
    [cfg.guildId, cfg.notificationChannelId, appId].every(snowflake) &&
      (cfg.panelChannelId == null ||
        (snowflake(cfg.panelChannelId) && cfg.panelChannelId !== cfg.notificationChannelId)) &&
      reviewRoles(cfg).every((id) => snowflake(id) && id !== cfg.guildId) &&
      new Set(reviewRoles(cfg)).size === reviewRoles(cfg).length,
    'Проверьте ID приложения, сервера, канала и роли.',
  );
}

export function checkChannel(channel, cfg, botId) {
  ensure(
    channel?.guildId === cfg.guildId &&
      channel.id === cfg.notificationChannelId &&
      channel.type === ChannelType.GuildText,
    'Проверьте канал сотрудников.',
  );
  const rules = channel.permissionOverwrites.cache;
  ensure(
    rules.get(cfg.guildId)?.deny.has(P.ViewChannel) &&
      ![...rules.values()].some(
        (r) => r.allow.has(P.ViewChannel) && !reviewRoles(cfg).includes(r.id) && r.id !== botId,
      ),
    'Канал должен быть закрыт для всех, кроме бота, администраторов и ролей руководства.',
  );
  ensure(
    channel
      .permissionsFor(botId)
      ?.has([P.ViewChannel, P.SendMessages, P.AttachFiles, P.ReadMessageHistory]),
    'Боту не хватает прав в канале сотрудников.',
  );
  return channel;
}

export function logError(scope, err) {
  const reason =
    err instanceof InputError ? err.message : typeof err?.code === 'number' ? err.code : 'сбой операции';
  const source = err?.stack
    ?.split('\n')
    .slice(1)
    .join('\n')
    .match(/(?:panel|bot|appeals-[a-z]+)\.m?js:\d+:\d+/)?.[0];
  console.error(new Date().toISOString(), scope, reason, err?.name, source ?? '');
}

export function createService(client, store, cfg) {
  const sessions = new Sessions();
  const limiter = new RateLimit();
  const locks = new Map();
  const channel = async () =>
    checkChannel(
      await client.channels.fetch(cfg.notificationChannelId, { force: true }),
      cfg,
      client.user.id,
    );

  async function serial(id, work) {
    const task = (locks.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    locks.set(id, task);
    try {
      return await task;
    } finally {
      if (locks.get(id) === task) locks.delete(id);
    }
  }

  async function publish(a) {
    ensure(
      a.guildId === cfg.guildId && a.channelId === cfg.notificationChannelId,
      'Канал обращения изменился.',
    );
    const target = await channel();
    const payload = {
      ...renderAppealCard(a),
      attachments: [],
      files: [
        ...fullRecord(a).files,
        {
          attachment: fileURLToPath(new URL('../assets/mvd-banner-official.png', import.meta.url)),
          name: 'mvd-header.png',
        },
      ],
    };
    if (a.messageId) await target.messages.edit(a.messageId, payload);
    else {
      const message = await target.send({ ...payload, nonce: a.id, enforceNonce: true });
      a.messageId = message.id;
    }
    store.save(a, false);
  }
  async function updateCard(a) {
    try {
      await publish(a);
      return true;
    } catch (err) {
      store.reschedule(a.id);
      logError('Карточка ' + a.id, err);
      return false;
    }
  }
  let retrying = false;
  async function flush() {
    sessions.purge();
    if (retrying) return;
    retrying = true;
    try {
      for (const id of store.pending(cfg.guildId)) {
        if (!locks.has(id)) await serial(id, () => updateCard(store.get(id)));
      }
    } finally {
      retrying = false;
    }
  }

  function staffContext(i) {
    const { admin, staff } = access(i, cfg);
    ensure(
      staff && i.channelId === cfg.notificationChannelId,
      'Действие доступно только сотрудникам в канале приёмной.',
    );
    return {
      admin,
      staff,
      userId: i.user.id,
      channelId: i.channelId,
      guildId: i.guildId,
      messageId: i.message?.id,
      request: i.id,
    };
  }

  async function process(i) {
    ensure(
      i.guildId === cfg.guildId && !i.user.bot && i.applicationId === client.user.id,
      'Приёмная недоступна на этом сервере.',
    );
    ensure(limiter.allow(i.user.id), 'Слишком много действий. Подождите 30 секунд.');
    const actor = { userId: i.user.id, guildId: i.guildId, channelId: i.channelId };

    const [action, key] = i.customId.split(':');
    if (i.isButton() && i.customId === panelButton) {
      const panel = store.panel(cfg.guildId);
      ensure(
        panel && panel.channel === i.channelId && panel.message === i.message?.id,
        'Откройте последнюю панель приёмной.',
      );
      const token = sessions.open(actor, { kind: 'intake', stage: 'category' });
      return i.reply({
        ...eph,
        ...startMenu(
          token,
          access(i, cfg).staff
            ? 'https://discord.com/channels/' + cfg.guildId + '/' + cfg.notificationChannelId
            : null,
        ),
      });
    }
    if (i.isButton() && action === 'mine') {
      ensure(/^\d{1,7}$/.test(key) && Number(key) % 5 === 0, 'Неверная страница.');
      const offset = Number(key);
      const page = history(store.mine(i.guildId, i.user.id, offset), offset);
      if (i.message?.components?.[0]?.components?.[0]?.customId === 'record:mine') return i.update(page);
      return i.reply({ ...eph, ...page });
    }
    if (i.isStringSelectMenu() && i.customId === 'record:mine') {
      const a = store.get(i.values[0]);
      ensure(a && a.guildId === i.guildId && a.userId === i.user.id, 'Обращение не найдено.');
      return i.reply({ ...eph, ...fullRecord(a) });
    }
    if (i.isStringSelectMenu() && action === 'category') {
      const s = sessions.read(key, actor, 'category');
      ensure(i.values.length === 1 && CATEGORIES.has(i.values[0]), 'Выберите категорию.');
      s.category = i.values[0];
      s.stage = 'org';
      return i.update(organizationMenu(key, s.category));
    }
    if (i.isStringSelectMenu() && action === 'org') {
      const s = sessions.read(key, actor, 'org');
      ensure(i.values.length === 1 && ORGANIZATIONS.has(i.values[0]), 'Выберите организацию.');
      s.organization = i.values[0];
      s.stage = 'submit';
      return i.showModal(intakeModal(key, s));
    }
    if (i.isButton() && action === 'retry') {
      const s = sessions.read(key, actor, 'submit');
      return i.showModal(intakeModal(key, s));
    }
    if (i.isModalSubmit() && action === 'submit') {
      const s = sessions.read(key, actor, 'submit');
      // Валидация и запись синхронны. Сеанс закрывается до первого сетевого запроса.
      const draft = Object.fromEntries(
        ['name', 'passport', 'body', 'evidence', 'contact'].map((k) => [
          k,
          i.fields.getTextInputValue(k),
        ]),
      );
      let a;
      try {
        a = store.create(
          { ...actor, channelId: cfg.notificationChannelId, request: i.id },
          { ...draft, category: s.category, organization: s.organization },
        );
      } catch (err) {
        if (!(err instanceof InputError)) throw err;
        s.draft = draft;
        return i.reply({ ...eph, content: err.message, components: [retryRow(key)] });
      }
      sessions.drop(key);
      await i.deferReply(eph);
      const posted = await serial(a.id, () => updateCard(a));
      return i.editReply({
        content:
          '**Обращение № ' +
          a.id +
          '**\n' +
          (posted
            ? 'Передано сотрудникам.'
            : 'Сохранено. Отправка в канал задерживается, бот повторит попытку.') +
          '\nСтатус и ответы доступны в разделе «Мои обращения».',
      });
    }
    if (i.isButton() && ['take', 'reply', 'close'].includes(action)) {
      const ctx = staffContext(i);
      authorize(store.get(key), ctx);
      if (action === 'reply') {
        const token = sessions.open(actor, {
          stage: 'answer',
          kind: 'reply',
          id: key,
          messageId: ctx.messageId,
        });
        return i.showModal(answerModal(token, key));
      }
      await i.deferReply(eph);
      return serial(key, async () => {
        const a = store.transition(key, ctx, action);
        const ok = await updateCard(a);
        return i.editReply(
          (action === 'take' ? 'Обращение закреплено за вами.' : 'Обращение закрыто.') +
            (ok ? '' : ' Карточка обновится позже.'),
        );
      });
    }
    if (i.isModalSubmit() && action === 'answer') {
      const s = sessions.read(key, actor, 'answer');
      const ctx = staffContext(i);
      ensure(s.messageId === ctx.messageId, 'Откройте ответ из актуальной карточки.');
      sessions.drop(key);
      await i.deferReply(eph);
      return serial(s.id, async () => {
        const a = store.transition(s.id, ctx, 'answer', i.fields.getTextInputValue('answer'));
        const reply = a.replies.at(-1);
        try {
          await client.users.send(a.userId, { embeds: [responseEmbed(a)], allowedMentions: noMentions });
          reply.delivery = 'sent';
        } catch (err) {
          reply.delivery = 'failed';
          logError('ЛС ' + a.id, err);
        }
        store.save(a);
        const ok = await updateCard(a);
        return i.editReply(
          (reply.delivery === 'sent'
            ? 'Ответ отправлен заявителю.'
            : 'Личное сообщение не доставлено. Ответ сохранён в разделе «Мои обращения».') +
            (ok ? '' : ' Карточка обновится позже.'),
        );
      });
    }
    throw new InputError('Действие устарело. Откройте панель приёмной.');
  }

  async function handle(i) {
    if (!i.isButton() && !i.isStringSelectMenu() && !i.isModalSubmit()) return;
    try {
      await process(i);
    } catch (err) {
      if (!(err instanceof InputError)) logError('Действие', err);
      const content =
        err instanceof InputError
          ? err.message
          : 'Не удалось завершить действие. Проверьте статус в разделе «Мои обращения».';
      try {
        if (i.deferred) await i.editReply({ content });
        else if (!i.replied) await i.reply({ ...eph, content });
      } catch (e) {
        logError('Ответ Discord', e);
      }
    }
  }
  return { handle, flush, channel };
}

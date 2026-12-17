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
  receipt,
  answerModal,
  renderAppealCard,
  responseEmbed,
  privateRecord,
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
  ensure(snowflake(cfg.panelChannelId), 'Укажите ID существующего канала строкой в panelChannelId.');
  ensure(
    [cfg.guildId, appId].every(snowflake) &&
      reviewRoles(cfg).every((id) => snowflake(id) && id !== cfg.guildId) &&
      new Set(reviewRoles(cfg)).size === reviewRoles(cfg).length,
    'Проверьте ID приложения, сервера, канала и роли.',
  );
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
  const channel = async () => {
    const panel = store.panel(cfg.guildId);
    ensure(panel && panel.channel === cfg.panelChannelId, 'Приёмная ещё не настроена.');
    const target = await client.channels.fetch(cfg.panelChannelId);
    ensure(
      target?.guildId === cfg.guildId &&
        target.id === cfg.panelChannelId &&
        target.type === ChannelType.GuildText,
      'Проверьте канал приёмной.',
    );
    return target;
  };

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
    const target = await channel();
    ensure(a.guildId === cfg.guildId && a.channelId === target.id, 'Канал обращения изменился.');
    const payload = renderAppealCard(a, reviewRoles(cfg), !a.messageId && !a.migrated);
    if (a.migrated && !a.messageId) payload.flags |= MessageFlags.SuppressNotifications;
    if (a.messageId) await target.messages.edit(a.messageId, payload);
    else {
      const message = await target.send({
        ...payload,
        nonce: a.migrated ? 'move-' + a.id : a.id,
        enforceNonce: true,
      });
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
      staff && i.channelId === store.panel(cfg.guildId)?.channel,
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

  // Подтверждаем нажатие до чтения базы. Не переводим сеанс на другой
  // экран, если Discord не принял обновление предыдущего.
  async function updateIntake(i, session, build) {
    ensure(!session.updating, 'Дождитесь обновления меню.');
    session.updating = true;
    try {
      await i.deferUpdate();
      const next = { ...session };
      const menu = build(next);
      await i.editReply(menu);
      Object.assign(session, next);
    } finally {
      session.updating = false;
    }
  }

  async function process(i) {
    ensure(
      i.guildId === cfg.guildId && !i.user.bot && i.applicationId === client.user.id,
      'Приёмная недоступна на этом сервере.',
    );
    ensure(limiter.allow(i.user.id), 'Слишком много действий. Подождите 30 секунд.');
    const actor = { userId: i.user.id, guildId: i.guildId, channelId: i.channelId };

    const panel = store.panel(cfg.guildId);
    ensure(
      panel && panel.channel === cfg.panelChannelId && i.channelId === cfg.panelChannelId,
      'Откройте действующий канал приёмной.',
    );
    const [action, key, option] = i.customId.split(':');
    if (i.isButton() && [panelButton, 'intake:personal'].includes(i.customId)) {
      const personal = i.customId === 'intake:personal';
      ensure(
        personal ? i.message?.flags?.has(MessageFlags.Ephemeral) : panel.message === i.message?.id,
        'Откройте последнюю панель приёмной.',
      );
      const token = sessions.open(actor, { kind: 'intake', stage: 'category' });
      const menu = startMenu(token, access(i, cfg).staff, store.stats(i.guildId, i.user.id, false));
      return i.reply({ ...menu, flags: menu.flags | MessageFlags.Ephemeral });
    }

    const filtering = i.isStringSelectMenu() && i.customId === 'filter:inbox';
    if (filtering || (i.isButton() && ['mine', 'inbox'].includes(action))) {
      const staff = filtering || action === 'inbox';
      if (staff) staffContext(i);
      const filter = filtering ? i.values[0] : (option ?? 'all');
      ensure(filtering || (/^\d{1,7}$/.test(key) && Number(key) % 5 === 0), 'Неверная страница.');
      ensure(
        (staff || filter === 'all') &&
          ['all', 'new', 'working', 'assigned', 'answered', 'closed'].includes(filter),
        'Недоступный фильтр.',
      );
      const counts = store.stats(i.guildId, i.user.id, staff);
      const last = Math.max(0, Math.floor((counts[filter] - 1) / 5) * 5);
      const offset = filtering ? 0 : Math.min(last, Number(key));
      const tickets = staff
        ? store.inbox(i.guildId, offset, filter, i.user.id)
        : store.mine(i.guildId, i.user.id, offset);
      const page = history(tickets, offset, staff, counts, filter);
      if ((filtering || option) && i.message?.flags?.has(MessageFlags.Ephemeral)) return i.update(page);
      return i.reply({ ...eph, ...page });
    }
    if (
      (i.isButton() && action === 'review') ||
      (i.isStringSelectMenu() && i.customId === 'record:inbox')
    ) {
      staffContext(i);
      const a = store.get(action === 'review' ? key : i.values[0]);
      ensure(
        a &&
          a.guildId === i.guildId &&
          a.channelId === i.channelId &&
          a.messageId &&
          (action !== 'review' || a.messageId === i.message?.id),
        'Откройте актуальную карточку.',
      );
      const token = sessions.open(actor, {
        stage: 'review',
        kind: 'review:' + a.id,
        id: a.id,
        messageId: a.messageId,
      });
      return i.reply({ ...eph, ...privateRecord(a, token) });
    }
    if (
      (i.isStringSelectMenu() && i.customId === 'record:mine') ||
      (i.isButton() && action === 'ticket')
    ) {
      const a = store.get(action === 'ticket' ? key : i.values[0]);
      ensure(a && a.guildId === i.guildId && a.userId === i.user.id, 'Обращение не найдено.');
      return i.reply({ ...eph, ...privateRecord(a, null, a.replies.length) });
    }
    if (i.isStringSelectMenu() && ['pages', 'personal'].includes(action)) {
      ensure(i.message?.flags?.has(MessageFlags.Ephemeral), 'Откройте личную карточку.');
      const staff = action === 'pages';
      if (staff) staffContext(i);
      const session = staff ? sessions.read(key, actor, 'review') : null;
      const a = store.get(staff ? session.id : key);
      const n = Number(i.values[0]);
      ensure(
        a &&
          a.guildId === i.guildId &&
          (staff
            ? a.channelId === i.channelId && a.messageId === session.messageId
            : a.userId === i.user.id) &&
          Number.isInteger(n) &&
          n >= 0 &&
          n <= a.replies.length,
        'Обращение не найдено.',
      );
      return i.update(privateRecord(a, staff ? key : null, n));
    }
    if (i.isStringSelectMenu() && action === 'category') {
      const session = sessions.read(key, actor, 'category');
      ensure(i.values.length === 1 && CATEGORIES.has(i.values[0]), 'Выберите категорию.');
      return updateIntake(i, session, (s) => {
        s.category = i.values[0];
        s.stage = 'org';
        s.previous = store.previousDetails(i.guildId, i.user.id);
        return organizationMenu(key, s.category, !!s.previous, !!s.prefill);
      });
    }
    if (i.isButton() && action === 'reuse') {
      const session = sessions.read(key, actor, ['org', 'submit']);
      ensure(session.previous, 'Нет предыдущего обращения.');
      if (session.draft)
        throw new InputError('Используйте «Исправить анкету», чтобы сохранить уже введённые данные.');
      return updateIntake(i, session, (s) => {
        s.prefill = s.prefill ? null : s.previous;
        s.revision = (s.revision ?? 0) + 1;
        return organizationMenu(key, s.category, true, !!s.prefill);
      });
    }
    if (i.isButton() && action === 'back') {
      const session = sessions.read(key, actor, ['org', 'submit']);
      return updateIntake(i, session, (s) => {
        s.stage = 'category';
        s.organization = null;
        return startMenu(key, access(i, cfg).staff, store.stats(i.guildId, i.user.id, false));
      });
    }
    if (i.isButton() && (action === 'org' || action === 'retry')) {
      const s = sessions.read(key, actor, ['org', 'submit']);
      ensure(!s.updating, 'Дождитесь обновления меню.');
      if (action === 'org') ensure(ORGANIZATIONS.has(option), 'Выберите ведомство.');
      else ensure(s.organization && s.draft, 'Откройте анкету через кнопку ведомства.');
      const next = {
        organization: action === 'org' ? option : s.organization,
        stage: 'submit',
        revision: (s.revision ?? 0) + 1,
      };
      s.updating = true;
      try {
        // Модальное окно должно быть первым ответом на нажатие.
        await i.showModal(intakeModal(key, { ...s, ...next }));
        Object.assign(s, next);
      } finally {
        s.updating = false;
      }
      return;
    }
    if (i.isModalSubmit() && action === 'submit') {
      const s = sessions.read(key, actor, 'submit');
      ensure(
        !s.updating && option === String(s.revision),
        'Эта анкета устарела. Используйте последнюю открытую форму.',
      );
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
          { ...actor, request: i.id },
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
      return i.editReply(receipt(a, posted));
    }
    if (i.isButton() && ['take', 'reply', 'close'].includes(action)) {
      const ctx = staffContext(i);
      const s = sessions.read(key, actor, 'review');
      ensure(i.message?.flags?.has(MessageFlags.Ephemeral), 'Откройте личную карточку.');
      ctx.messageId = s.messageId;
      authorize(store.get(s.id), ctx);
      if (action === 'reply') {
        const token = sessions.open(actor, {
          stage: 'answer',
          kind: 'reply',
          id: s.id,
          viewId: i.message.id,
          messageId: s.messageId,
          review: key,
        });
        return i.showModal(answerModal(token, s.id));
      }
      await i.deferUpdate();
      return serial(s.id, async () => {
        const a = store.transition(s.id, ctx, action);
        const ok = await updateCard(a);
        return i.editReply({
          ...privateRecord(a, key),
          content:
            (action === 'take' ? 'Обращение закреплено за вами.' : 'Обращение закрыто.') +
            (ok ? '' : ' Статус в канале обновится позже.'),
        });
      });
    }
    if (i.isModalSubmit() && action === 'answer') {
      const ctx = staffContext(i);
      const s = sessions.read(key, actor, 'answer');
      ensure(
        i.message?.flags?.has(MessageFlags.Ephemeral) && s.viewId === i.message.id,
        'Откройте ответ из личной карточки.',
      );
      ctx.messageId = s.messageId;
      const review = sessions.read(s.review, actor, 'review');
      ensure(review.id === s.id && review.messageId === s.messageId, 'Карточка устарела.');
      sessions.drop(key);
      await i.deferUpdate();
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
        return i.editReply({
          ...privateRecord(a, s.review, a.replies.length),
          content:
            (reply.delivery === 'sent'
              ? 'Ответ отправлен заявителю.'
              : 'ЛС не доставлено. Ответ доступен заявителю в разделе «Мои обращения».') +
            (ok ? '' : ' Статус в канале обновится позже.'),
        });
      });
    }
    throw new InputError('Действие устарело. Откройте панель приёмной.');
  }

  async function handle(i) {
    if (!i.isButton() && !i.isStringSelectMenu() && !i.isModalSubmit()) return;
    try {
      await process(i);
    } catch (err) {
      if (err.code === 10062 || err.code === 40060) {
        // Истёкшее или уже подтверждённое взаимодействие не принимают повторно.
        logError('Discord • ' + i.customId.split(':')[0], err);
        return;
      }
      if (!(err instanceof InputError)) logError('Действие', err);
      const content =
        err instanceof InputError
          ? err.message
          : 'Не удалось завершить действие. Проверьте статус в разделе «Мои обращения».';
      try {
        if (i.deferred && i.message?.flags?.has(MessageFlags.IsComponentsV2))
          await i.followUp({ ...eph, content });
        else if (i.deferred) await i.editReply({ content });
        else if (!i.replied) await i.reply({ ...eph, content });
      } catch (e) {
        logError('Ответ Discord', e);
      }
    }
  }
  return { handle, flush, channel };
}

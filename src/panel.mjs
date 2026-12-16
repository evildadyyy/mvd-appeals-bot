import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ChannelType, PermissionFlagsBits as P, ApplicationCommandType } from 'discord.js';
import { ensure } from './appeals-core.mjs';
import { panelButton, panelContent } from './appeals-card.mjs';

const name = 'обращения-в-мвд';
const oldCommands = new Set(['обращение', 'мои', 'дело']);
export async function removeOldCommands(guild) {
  for (const command of (await guild.commands.fetch()).values()) {
    if (command.type === ApplicationCommandType.ChatInput && oldCommands.has(command.name))
      await command.delete();
  }
}

function isPanel(m, botId) {
  return (
    m?.author?.id === botId &&
    !m.webhookId &&
    m.components?.some((container) =>
      container.components?.some((row) => row.components?.some((b) => b.customId === panelButton)),
    )
  );
}

export async function intakeChannel(guild, store, cfg) {
  const known = cfg.panelChannelId ?? store.panel(guild.id)?.channel;
  const channels = await guild.channels.fetch();
  let ch = known && channels.get(known);
  if (cfg.panelChannelId) ensure(ch, 'Выбранный канал приёмной не найден.');
  if (!ch) {
    const matches = channels.filter((c) => c?.type === ChannelType.GuildText && c.name === name);
    ensure(matches.size < 2, 'Уточните ID канала приёмной в panelChannelId.');
    ch =
      matches.first() ??
      (await guild.channels.create({
        name,
        type: ChannelType.GuildText,
        topic:
          'Электронная приёмная МВД • Нажмите «Подать обращение». Не публикуйте личные данные в чате.',
      }));
  }
  ensure(
    ch.guildId === cfg.guildId && ch.type === ChannelType.GuildText,
    'Для приёмной нужен текстовый канал.',
  );
  ensure(
    ch
      .permissionsFor(guild.members.me)
      ?.has([P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.AttachFiles, P.EmbedLinks]),
    'Проверьте права бота в открытой приёмной.',
  );
  return ch;
}

// Сначала публикуем новую панель, затем удаляем только наши старые копии.
// При сбое отправки кнопка на прежнем сообщении продолжает работать.
export async function syncPanel(channel, store, botId) {
  const saved = store.panel(channel.guildId);
  const recent = await channel.messages.fetch({ limit: 25, cache: false });
  const last = recent.values().next().value;
  const copies = [...recent.values()].filter((m) => isPanel(m, botId));
  if (saved?.channel === channel.id && !recent.has(saved.message)) {
    const previous = await channel.messages
      .fetch({ message: saved.message, cache: false, force: true })
      .catch((e) => {
        if (e.code !== 10008) throw e;
      });
    if (isPanel(previous, botId)) copies.push(previous);
  }
  function payload() {
    return {
      ...panelContent(),
      files: [
        {
          attachment: fileURLToPath(new URL('../assets/mvd-banner-official.png', import.meta.url)),
          name: 'mvd-header.png',
        },
      ],
    };
  }
  const signature = (message) =>
    JSON.stringify(
      message.components.flatMap(
        (container) =>
          container.components?.map(
            (part) =>
              part.content ??
              part.components?.map((b) => [b.customId ?? b.custom_id, b.label, b.style]) ??
              part.type,
          ) ?? [],
      ),
    );
  let active = last;
  if (!isPanel(last, botId))
    active = await channel.send({
      ...payload(),
      nonce: randomBytes(12).toString('hex'),
      enforceNonce: true,
    });
  else if (last.edit && signature(last) !== signature(panelContent())) {
    // Обновляем уже показанное сообщение один раз, сохраняя ссылку на панель.
    const next = payload();
    next.flags = 32768;
    active = await last.edit({ ...next, attachments: [] });
  }
  if (saved?.message !== active.id || saved?.channel !== channel.id)
    store.savePanel(channel.guildId, channel.id, active.id);
  for (const stale of copies)
    if (stale.id !== active.id) {
      try {
        await stale.delete();
      } catch (e) {
        if (e.code !== 10008) throw e;
      }
    }
  return active.id;
}

export function watchPanel(channel, store, botId, onError) {
  let timer,
    running,
    again = false,
    next = 0,
    stopped = false;
  function schedule() {
    if (stopped || timer) return;
    if (running) {
      again = true;
      return;
    }
    timer = setTimeout(
      () => {
        timer = undefined;
        void refresh();
      },
      Math.max(2000, next - Date.now()),
    );
    timer.unref();
  }
  async function refresh(initial = false) {
    if (stopped || running) return running;
    running = syncPanel(channel, store, botId);
    try {
      await running;
    } catch (e) {
      if (initial) throw e;
      onError(e);
    } finally {
      running = undefined;
      next = Date.now() + 8000;
      if (again) {
        again = false;
        schedule();
      }
    }
  }
  const check = setInterval(schedule, 120000).unref();
  return {
    refresh,
    created(m) {
      if (m.channelId === channel.id && !isPanel(m, botId)) schedule();
    },
    deleted(m) {
      if (m.channelId === channel.id && m.id === store.panel(channel.guildId)?.message) schedule();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearInterval(check);
    },
  };
}

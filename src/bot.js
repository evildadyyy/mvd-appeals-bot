import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { Client, Events, GatewayIntentBits, Partials } from 'discord.js';
import { AppealStore, ensure } from './appeals-core.mjs';
import { validateConfig, createService, logError } from './appeals-runtime.mjs';
import { intakeChannel, removeOldCommands, watchPanel } from './panel.mjs';

async function main() {
  const cfg = JSON.parse(
    readFileSync(existsSync('config.local.json') ? 'config.local.json' : 'config.json', 'utf8').replace(
      /^\uFEFF/,
      '',
    ),
  );
  const { DISCORD_TOKEN, APPLICATION_ID } = process.env;
  ensure(DISCORD_TOKEN, 'Задайте DISCORD_TOKEN в .env или окружении.');
  const servers = [cfg, ...(cfg.additionalServers ?? [])];
  for (const server of servers) validateConfig(server, APPLICATION_ID);
  ensure(new Set(servers.map((s) => s.guildId)).size === servers.length, 'Сервер указан дважды.');
  mkdirSync('data', { recursive: true, mode: 0o700 });
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
    partials: [Partials.Message],
    // При медленной загрузке баннера не отправляем панель заново через 15 секунд.
    rest: { timeout: 60_000 },
    allowedMentions: { parse: [] },
  });
  const states = new Map();

  async function setup(guild) {
    const server = servers.find((s) => s.guildId === guild.id);
    if (!server || client.user.id !== APPLICATION_ID) return;
    let state = states.get(guild.id);
    if (!state) {
      const db = new AppealStore('data/native-' + guild.id + '.sqlite');
      const service = createService(client, db, server);
      state = { db, service };
      states.set(guild.id, state);
      const flush = () => service.flush().catch((err) => logError('Очередь', err));
      state.flush = flush;
    }
    if (state.loading) return;
    state.loading = true;
    try {
      await removeOldCommands(guild).catch((err) => logError('Удаление старых команд', err));
      const ch = await intakeChannel(guild, state.db, server);
      clearInterval(state.timer);
      state.panel?.stop();
      state.panel = watchPanel(ch, state.db, client.user.id, (e) => logError('Панель', e));
      await state.panel.refresh(true);
      console.log('Канал приёмной', guild.id, ch.id, state.db.panel(guild.id)?.message);
      await state.service.channel();
      state.db.moveToPanel(guild.id, ch.id);
      state.timer = setInterval(state.flush, 30000).unref();
      state.flush();
      console.log('Единая приёмная готова.');
    } catch (err) {
      state.panel?.stop();
      state.panel = undefined;
      clearInterval(state.timer);
      throw err;
    } finally {
      state.loading = false;
    }
  }
  const activate = (guild) =>
    setup(guild).catch((err) => {
      logError('Запуск приёмной', err);
      const state = states.get(guild.id);
      if (state && !state.panel && !state.retry) {
        state.retry = setTimeout(() => {
          state.retry = undefined;
          if (client.guilds.cache.has(guild.id)) void activate(guild);
        }, 60000).unref();
      }
    });
  client.once(Events.ClientReady, async () => {
    if (client.user.id !== APPLICATION_ID) {
      console.error('APPLICATION_ID не соответствует токену.');
      await client.destroy();
      process.exitCode = 1;
      return;
    }
    for (const server of servers) {
      const guild = client.guilds.cache.get(server.guildId);
      if (guild) void activate(guild);
      else console.log('Ожидание подключения к серверу', server.guildId);
    }
  });
  client.on(Events.GuildCreate, (g) => void activate(g));
  client.on(Events.MessageCreate, (m) => states.get(m.guildId)?.panel?.created(m));
  client.on(Events.MessageDelete, (m) => states.get(m.guildId)?.panel?.deleted(m));
  client.on(Events.MessageBulkDelete, (ms) => {
    for (const m of ms.values()) states.get(m.guildId)?.panel?.deleted(m);
  });
  client.on(Events.InteractionCreate, (i) => void states.get(i.guildId)?.service.handle(i));
  client.on(Events.Error, (err) => logError('Discord', err));
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, async () => {
      for (const state of states.values()) {
        state.panel?.stop();
        clearTimeout(state.retry);
        clearInterval(state.timer);
      }
      await client.destroy();
      for (const state of states.values()) state.db.close();
    });
  await client.login(DISCORD_TOKEN);
}
main().catch((err) => {
  logError('Запуск', err);
  process.exitCode = 1;
});

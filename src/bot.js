import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { AppealStore, ensure } from './appeals-core.mjs';
import { validateConfig, createService, commands, logError } from './appeals-runtime.mjs';

async function main() {
  const cfg = JSON.parse(
    readFileSync(existsSync('config.local.json') ? 'config.local.json' : 'config.json', 'utf8').replace(
      /^\uFEFF/,
      '',
    ),
  );
  const { DISCORD_TOKEN, APPLICATION_ID } = process.env;
  ensure(DISCORD_TOKEN, 'Задайте DISCORD_TOKEN в .env или окружении.');
  validateConfig(cfg, APPLICATION_ID);
  mkdirSync('data', { recursive: true, mode: 0o700 });
  const db = new AppealStore('data/native-' + cfg.guildId + '.sqlite');
  const client = new Client({ intents: [GatewayIntentBits.Guilds], allowedMentions: { parse: [] } });
  const service = createService(client, db, cfg);
  let timer;
  const flush = () => service.flush().catch((err) => logError('Очередь', err));
  async function setup(guild) {
    if (guild.id !== cfg.guildId) return;
    if (client.user.id !== APPLICATION_ID) {
      console.error('APPLICATION_ID не соответствует токену.');
      await client.destroy();
      process.exitCode = 1;
      return;
    }
    for (const command of commands) await guild.commands.create(command);
    console.log('Команды зарегистрированы на сервере ' + guild.id);
    if (!timer) timer = setInterval(flush, 30_000).unref();
    await service.channel();
    console.log('Закрытый канал проверен. Приёмная готова.');
    flush();
  }
  const activate = (guild) => setup(guild).catch((err) => logError('Настройка', err));
  client.once(Events.ClientReady, () => {
    const guild = client.guilds.cache.get(cfg.guildId);
    if (guild) void activate(guild);
    else console.error('Пригласите приложение на сервер ' + cfg.guildId);
  });
  client.on(Events.GuildCreate, (guild) => void activate(guild));
  client.on(Events.InteractionCreate, (i) => {
    if (client.user?.id === APPLICATION_ID) void service.handle(i);
  });
  client.on(Events.Error, (err) => logError('Discord', err));
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, async () => {
      clearInterval(timer);
      await client.destroy();
      db.close();
    });
  await client.login(DISCORD_TOKEN);
}
main().catch((err) => {
  logError('Запуск', err);
  process.exitCode = 1;
});

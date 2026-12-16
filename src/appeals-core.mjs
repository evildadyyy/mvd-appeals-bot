import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';

export const CATEGORIES = new Map([
  ['complaint', 'Жалоба на сотрудника'],
  ['crime', 'Заявление о правонарушении'],
  ['review', 'Обжалование действий или решения'],
  ['corruption', 'Сообщение о коррупции'],
  ['thanks', 'Благодарность сотруднику'],
  ['question', 'Вопрос к руководству'],
  ['suggestion', 'Предложение по работе ведомства'],
  ['other', 'Другое обращение'],
]);
export const ORGANIZATIONS = new Map([
  ['uvd', 'УВД по ЦАО'],
  ['gibdd', 'УГИБДД'],
  ['fsvng', 'ФСВНГ'],
]);
export const STATUSES = {
  new: 'Зарегистрировано',
  working: 'На рассмотрении',
  answered: 'Ответ подготовлен',
  closed: 'Закрыто',
};
export const LIMITS = {
  name: 100,
  passport: 40,
  body: 3500,
  evidence: 1000,
  contact: 150,
  answer: 3500,
};
export const snowflake = (value) => typeof value === 'string' && /^[1-9]\d{16,19}$/.test(value);
export class InputError extends Error {}
export function ensure(condition, message) {
  if (!condition) throw new InputError(message);
}

export function clean(value, key, min = 1) {
  const text = typeof value === 'string' ? value.trim().normalize('NFC') : '';
  ensure(
    text.length >= min &&
      text.length <= LIMITS[key] &&
      !/[\u0000-\u0009\u000b-\u001f\u007f\u200b\u202a-\u202e\u2066-\u2069\ufeff]/u.test(text),
    'Проверьте длину и символы в поле «' +
      {
        name: 'Имя и фамилия',
        passport: 'Номер паспорта',
        body: 'Описание',
        evidence: 'Доказательства',
        contact: 'Контакт',
        answer: 'Ответ',
      }[key] +
      '».',
  );
  ensure(
    ['body', 'evidence', 'answer'].includes(key) || !text.includes('\n'),
    'Уберите перенос строки в коротком поле.',
  );
  return text;
}

export function normalizeAppeal(input) {
  const { category, organization } = input;
  ensure(
    CATEGORIES.has(category) && ORGANIZATIONS.has(organization),
    'Выберите тип обращения и организацию.',
  );
  const evidence = clean(input.evidence, 'evidence').split(/\s+/u);
  ensure(
    evidence.length <= 5 &&
      evidence.every((link) => {
        if (!/^https:\/\/[^\s<>\\]+$/iu.test(link)) return false;
        try {
          const url = new URL(link);
          return (
            url.hostname.includes('.') &&
            !url.username &&
            !url.password &&
            !url.port &&
            !/^[0-9.]+$/.test(url.hostname) &&
            !url.hostname.endsWith('.local')
          );
        } catch {
          return false;
        }
      }),
    'Добавьте от 1 до 5 ссылок https:// без логина и пароля. Разделите их пробелами или переносами строк.',
  );
  return {
    category,
    organization,
    evidence: evidence.join('\n'),
    name: clean(input.name, 'name', 2),
    passport: clean(input.passport, 'passport'),
    body: clean(input.body, 'body'),
    contact: clean(input.contact ?? '', 'contact', 0),
  };
}

// Сеанс живёт на сервере. В custom_id передаётся только случайный одноразовый ключ.
export class Sessions {
  items = new Map();
  purge(now = Date.now()) {
    for (const [key, s] of this.items) if (s.expires <= now) this.items.delete(key);
  }
  open(actor, data, now = Date.now()) {
    for (const [key, s] of this.items) {
      if (s.expires <= now || (s.userId === actor.userId && s.kind === data.kind))
        this.items.delete(key);
    }
    ensure(this.items.size < 1000, 'Приёмная перегружена. Попробуйте позже.');
    const key = randomBytes(16).toString('hex');
    this.items.set(key, { ...data, ...actor, expires: now + 900_000 });
    return key;
  }
  read(key, actor, stage, now = Date.now()) {
    const s = this.items.get(key);
    ensure(
      s &&
        s.expires > now &&
        (Array.isArray(stage) ? stage.includes(s.stage) : s.stage === stage) &&
        ['userId', 'guildId', 'channelId'].every((k) => s[k] === actor[k]),
      'Эта форма устарела или открыта другим участником. Начните заново.',
    );
    return s;
  }
  drop(key) {
    this.items.delete(key);
  }
}

export class RateLimit {
  buckets = new Map();
  allow(userId, now = Date.now()) {
    let entry = this.buckets.get(userId);
    if (!entry || entry.until <= now) {
      if (this.buckets.size >= 5000) {
        for (const [id, item] of this.buckets) if (item.until <= now) this.buckets.delete(id);
        if (this.buckets.size >= 5000) return false;
      }
      this.buckets.set(userId, (entry = { until: now + 30_000, count: 0 }));
    }
    return ++entry.count <= 15;
  }
}

export function authorize(a, ctx) {
  ensure(
    ctx.staff &&
      a &&
      a.guildId === ctx.guildId &&
      a.channelId === ctx.channelId &&
      a.messageId &&
      a.messageId === ctx.messageId,
    'Нет доступа к этой карточке.',
  );
  ensure(a.status !== 'closed', 'Обращение уже закрыто.');
  ensure(
    ctx.admin || !a.assignee || a.assignee === ctx.userId,
    'Обращение закреплено за другим сотрудником.',
  );
  ensure(a.userId !== ctx.userId, 'Нельзя рассматривать собственное обращение.');
}

export class AppealStore {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(
      'PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; ' +
        'CREATE TABLE IF NOT EXISTS tickets(id TEXT PRIMARY KEY, request TEXT UNIQUE NOT NULL, ' +
        'guild TEXT NOT NULL, author TEXT NOT NULL, created INTEGER NOT NULL, status TEXT NOT NULL, ' +
        'dirty INTEGER NOT NULL, data TEXT NOT NULL);' +
        'CREATE INDEX IF NOT EXISTS by_user ON tickets(guild,author,created);' +
        'CREATE INDEX IF NOT EXISTS queue ON tickets(guild,dirty,created);' +
        'CREATE INDEX IF NOT EXISTS volume ON tickets(guild,created);' +
        'CREATE TABLE IF NOT EXISTS intake_panel(guild TEXT PRIMARY KEY, channel TEXT NOT NULL, message TEXT NOT NULL);',
    );
    // После сбоя неизвестно, принял ли Discord ЛС. Не дублируем отправку.
    for (const row of this.db
      .prepare("SELECT data FROM tickets WHERE json_extract(data,'$.replies[#-1].delivery')='pending'")
      .all()) {
      const a = JSON.parse(row.data);
      a.replies.at(-1).delivery = 'unknown';
      this.save(a);
    }
  }
  get(id) {
    const row = this.db.prepare('SELECT data FROM tickets WHERE id=?').get(id);
    return row && JSON.parse(row.data);
  }
  panel(guild) {
    return this.db.prepare('SELECT channel, message FROM intake_panel WHERE guild=?').get(guild);
  }
  savePanel(guild, channel, message) {
    this.db.prepare('INSERT OR REPLACE INTO intake_panel VALUES (?,?,?)').run(guild, channel, message);
  }

  previousDetails(guild, user) {
    const row = this.db
      .prepare(
        "SELECT json_extract(data,'$.name') AS name, json_extract(data,'$.passport') AS passport, json_extract(data,'$.contact') AS contact FROM tickets WHERE guild=? AND author=? ORDER BY created DESC LIMIT 1",
      )
      .get(guild, user);
    return row && { ...row };
  }
  mine(guild, user, offset = 0) {
    return this.db
      .prepare(
        'SELECT data FROM tickets WHERE guild=? AND author=? ORDER BY created DESC LIMIT 6 OFFSET ?',
      )
      .all(guild, user, offset)
      .map((row) => JSON.parse(row.data));
  }

  inbox(guild, offset = 0, filter = 'all', user = '') {
    ensure(['all', 'assigned', ...Object.keys(STATUSES)].includes(filter), 'Выберите фильтр из списка.');
    return this.db
      .prepare(
        "SELECT data FROM tickets WHERE guild=? AND json_extract(data,'$.messageId') IS NOT NULL " +
          "AND (?='all' OR status=? OR (?='assigned' AND status!='closed' AND json_extract(data,'$.assignee')=?)) " +
          "ORDER BY (status='new') DESC,(status='closed'),CASE WHEN status='new' THEN created ELSE -created END, id LIMIT 6 OFFSET ?",
      )
      .all(guild, filter, filter, filter, user, offset)
      .map((row) => JSON.parse(row.data));
  }

  stats(guild, user, staff) {
    const counts = { all: 0, assigned: 0, new: 0, working: 0, answered: 0, closed: 0 };
    const rows = this.db
      .prepare(
        "SELECT status, count(*) AS total, count(*) FILTER (WHERE status!='closed' AND json_extract(data,'$.assignee')=?) AS assigned " +
          "FROM tickets WHERE guild=? AND ((?=1 AND json_extract(data,'$.messageId') IS NOT NULL) OR (?=0 AND author=?)) GROUP BY status",
      )
      .all(user, guild, Number(staff), Number(staff), user);
    for (const r of rows) {
      counts.all += r.total;
      counts.assigned += r.assigned;
      counts[r.status] = r.total;
    }
    return counts;
  }
  moveToPanel(guild, channel) {
    // Повторный запуск не меняет уже перенесённые дела.
    this.db
      .prepare(
        "UPDATE tickets SET data=json_set(data,'$.channelId',?,'$.messageId',NULL,'$.migrated',1),dirty=1 WHERE guild=? AND json_extract(data,'$.channelId')!=?",
      )
      .run(channel, guild, channel);
  }
  pending(guild) {
    return this.db
      .prepare('SELECT id FROM tickets WHERE guild=? AND dirty>0 ORDER BY dirty,created LIMIT 20')
      .all(guild)
      .map((row) => row.id);
  }
  reschedule(id) {
    // Не даём старым ошибкам занять все места в следующей пачке.
    this.db.prepare('UPDATE tickets SET dirty=? WHERE id=? AND dirty>0').run(Date.now(), id);
  }
  save(a, dirty = true) {
    this.db
      .prepare('UPDATE tickets SET status=?,dirty=?,data=? WHERE id=?')
      .run(a.status, Number(dirty), JSON.stringify(a), a.id);
  }
  create(ctx, input, now = Date.now()) {
    const { guildId, userId, channelId, request } = ctx;
    ensure([guildId, userId, channelId, request].every(snowflake), 'Недействительный запрос.');
    const fields = normalizeAppeal(input);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db
        .prepare('SELECT id,author,guild FROM tickets WHERE request=?')
        .get(request);
      if (existing) {
        ensure(existing.author === userId && existing.guild === guildId, 'Недействительный запрос.');
        this.db.exec('COMMIT');
        return this.get(existing.id);
      }
      const counts = this.db
        .prepare(
          "SELECT max(created) AS latest, count(*) FILTER (WHERE status!='closed') AS active " +
            'FROM tickets WHERE guild=? AND author=?',
        )
        .get(guildId, userId);
      ensure(
        counts.latest === null || now - counts.latest >= 120_000,
        'Следующее обращение можно подать <t:' +
          Math.ceil((counts.latest + 120000) / 1000) +
          ':R>. Заполненные поля сохранены на время сеанса.',
      );
      ensure(counts.active < 3, 'У вас уже три незакрытых обращения. Проверьте раздел «Мои обращения».');
      ensure(
        this.db
          .prepare('SELECT count(*) AS n FROM tickets WHERE guild=? AND created>?')
          .get(guildId, now - 60_000).n < 20,
        'Слишком много заявок за минуту. Попробуйте позже.',
      );
      const id = 'MVD-' + randomBytes(6).toString('hex').toUpperCase();
      const a = {
        id,
        guildId,
        userId,
        channelId,
        ...fields,
        createdAt: now,
        status: 'new',
        messageId: null,
        assignee: null,
        replies: [],
      };
      this.db
        .prepare('INSERT INTO tickets VALUES (?,?,?,?,?,?,1,?)')
        .run(id, request, guildId, userId, now, a.status, JSON.stringify(a));
      this.db.exec('COMMIT');
      return a;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
  transition(id, ctx, action, text, now = Date.now()) {
    const a = this.get(id);
    authorize(a, ctx);
    if (action === 'take') {
      ensure(!a.assignee, 'Обращение уже принято в работу.');
      a.assignee = ctx.userId;
      a.status = 'working';
    } else if (action === 'close') {
      a.status = 'closed';
      a.closedBy = ctx.userId;
      a.closedAt = now;
    } else {
      ensure(
        action === 'answer' && ctx.request && !a.replies.some((r) => r.request === ctx.request),
        'Повторное действие.',
      );
      ensure(a.replies.length < 20, 'В обращении уже 20 ответов.');
      a.assignee ||= ctx.userId;
      a.status = 'answered';
      a.replies.push({
        text: clean(text, 'answer'),
        by: ctx.userId,
        request: ctx.request,
        at: now,
        delivery: 'pending',
      });
    }
    this.save(a);
    return a;
  }
  close() {
    this.db.close();
  }
}

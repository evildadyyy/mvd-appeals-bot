import { ModalBuilder, TextInputBuilder, LabelBuilder, TextInputStyle } from 'discord.js';
import { CATEGORIES, ORGANIZATIONS, STATUSES, LIMITS } from './appeals-core.mjs';

export const noMentions = { parse: [], repliedUser: false };
const text = (content) => ({ type: 10, content });
const divider = () => ({ type: 14, divider: true, spacing: 2 });
const button = (custom_id, label, style = 2, disabled = false) => ({
  type: 2,
  custom_id,
  label,
  style,
  disabled,
});
const row = (...components) => ({ type: 1, components });
const colors = { new: 0xc4a35a, working: 0x6c95c4, answered: 0x5c9b83, closed: 0x737c88 };
const icons = { new: '🟡', working: '🔵', answered: '🟢', closed: '⚪' };
const delivery = {
  sent: 'Доставлен заявителю',
  failed: 'ЛС не доставлено • ответ доступен в разделе «Мои обращения»',
  pending: 'Отправляется',
  unknown: 'Доставка не подтверждена',
};
const clip = (s, n) => (s.length <= n ? s : s.slice(0, n - 1).toWellFormed() + '…');
const safe = (value, max) =>
  clip(value.replaceAll('@', '＠').replace(/([\\\x60*_{}\[\]<>~|#])/gu, '\\$1'), max);
const select = (custom_id, placeholder, options) =>
  row({
    type: 3,
    custom_id,
    placeholder,
    min_values: 1,
    max_values: 1,
    options: [...options].map(([value, label]) => ({ value, label })),
  });

export const panelButton = 'intake:start';
export function panelContent() {
  return {
    flags: 32768 | 4096,
    allowedMentions: noMentions,
    components: [
      {
        type: 17,
        accent_color: colors.new,
        components: [
          {
            type: 12,
            items: [
              {
                media: { url: 'attachment://mvd-header.png' },
                description: 'Обращения в МВД • Кутузовский федеральный округ',
              },
            ],
          },
          text(
            '## Электронная приёмная\nВыберите ведомство и заполните анкету. Подготовьте номер игрового паспорта и ссылки на доказательства.',
          ),
          text(
            'Ответ придёт в личные сообщения Discord. Чтобы проверить статус, нажмите «Подать обращение», затем «Мои обращения».',
          ),
          divider(),
          row(button(panelButton, 'Подать обращение', 1)),
        ],
      },
    ],
  };
}
export function startMenu(key, staff) {
  return {
    embeds: [
      {
        color: colors.new,
        title: 'МВД  •  Электронная приёмная',
        description:
          '**1 из 3  ·  Тип обращения**\nВыберите подходящую категорию.\n\nПодготовьте номер игрового паспорта и ссылки на доказательства. Указывайте только игровые данные. Анкета видна только вам.',
      },
    ],
    components: [
      select('category:' + key, 'Выберите тип обращения', CATEGORIES),
      row(
        button('mine:0', 'Мои обращения'),
        ...(staff ? [button('inbox:0', 'Рассмотреть обращения')] : []),
      ),
    ],
  };
}
export function organizationMenu(key, category) {
  return {
    embeds: [
      {
        color: colors.new,
        title: CATEGORIES.get(category),
        description:
          '**2 из 3  ·  Организация**\nВыберите ведомство, к которому относится обращение. Затем заполните анкету.',
      },
    ],
    components: [select('org:' + key, 'Выберите организацию', ORGANIZATIONS)],
  };
}
function field(id, label, placeholder, value) {
  const element = new TextInputBuilder()
    .setCustomId(id)
    .setPlaceholder(placeholder)
    .setStyle(
      ['body', 'evidence', 'answer'].includes(id) ? TextInputStyle.Paragraph : TextInputStyle.Short,
    )
    .setRequired(id !== 'contact')
    .setMaxLength(LIMITS[id]);
  if (id === 'name') element.setMinLength(2);
  if (value) element.setValue(value);
  return new LabelBuilder().setLabel(label).setTextInputComponent(element);
}
export function intakeModal(key, session) {
  const v = session.draft ?? {};
  return new ModalBuilder()
    .setCustomId('submit:' + key)
    .setTitle('3 из 3  ·  ' + ORGANIZATIONS.get(session.organization))
    .addLabelComponents(
      field('name', 'Имя и фамилия', 'Игровое имя и фамилия', v.name),
      field('passport', 'Номер паспорта', 'Только игровой номер', v.passport),
      field('body', 'Описание обращения', 'Укажите обстоятельства, место и время', v.body),
      field(
        'evidence',
        'Ссылки на доказательства',
        'От 1 до 5 ссылок https://, по одной на строку',
        v.evidence,
      ),
      field('contact', 'Контакт для связи (необязательно)', 'Ответ поступит в Discord', v.contact),
    );
}
export const retryRow = (key) => row(button('retry:' + key, 'Исправить анкету', 1));
export const answerModal = (key, id) =>
  new ModalBuilder()
    .setTitle('Ответ • ' + id)
    .setCustomId('answer:' + key)
    .addLabelComponents(
      field('answer', 'Ответ заявителю', 'Ответ сохранится в истории и будет отправлен в ЛС'),
    );

// Публичное сообщение формируется только из служебных данных.
export function renderAppealCard(a, roles = [], notify = false) {
  const recipients = roles.length
    ? roles.map((id) => '<@&' + id + '>').join('  ')
    : 'Министр МВД  •  Заместители министра';
  return {
    flags: 32768,
    allowedMentions: notify ? { ...noMentions, roles } : noMentions,
    components: [
      text(recipients),
      {
        type: 17,
        accent_color: colors[a.status],
        components: [
          text(
            '### Обращение № ' +
              a.id +
              '\n' +
              icons[a.status] +
              ' **' +
              STATUSES[a.status] +
              '**  ·  <t:' +
              Math.floor(a.createdAt / 1000) +
              ':f>',
          ),
          row(button('review:' + a.id, 'Рассмотреть', a.status === 'closed' ? 2 : 1)),
        ],
      },
    ],
  };
}

// Участник видит анкету и ответы в личном сообщении интерфейса Discord.
// Цитирование сохраняет длинный текст без активных упоминаний и маскированных ссылок.
const quoted = (value) => '\x60\x60\x60\n' + value.replaceAll('\x60', 'ˋ') + '\n\x60\x60\x60';
export function privateRecord(a, token = null, page = 0) {
  const reply = page ? a.replies[page - 1] : null;
  const embed = {
    color: colors[a.status],
    title: ORGANIZATIONS.get(a.organization) + '  •  ' + a.id,
    author: { name: icons[a.status] + ' ' + STATUSES[a.status] },
    description: reply
      ? '**Ответ ' + page + ' из ' + a.replies.length + '**\n' + quoted(reply.text)
      : '**' + CATEGORIES.get(a.category) + '**\n' + quoted(a.body),
    fields: reply
      ? []
      : [
          { name: 'Заявитель', value: safe(a.name, 200) + '\n<@' + a.userId + '>', inline: true },
          { name: 'Игровой паспорт', value: safe(a.passport, 80), inline: true },
          { name: 'Контакт', value: safe(a.contact || '—', 300), inline: true },
          {
            name: 'Доказательства',
            value: a.evidence
              .split('\n')
              .map((link) => '<' + link + '>')
              .join('\n'),
          },
        ],
    timestamp: new Date(reply?.at ?? a.createdAt).toISOString(),
    footer: { text: reply ? 'Ответ сотрудника' : 'Зарегистрировано' },
  };
  if (token && a.assignee) embed.fields.push({ name: 'Ответственный', value: '<@' + a.assignee + '>' });
  if (token && reply) embed.fields.push({ name: 'Доставка', value: delivery[reply.delivery] });
  const components = [];
  if (a.replies.length) {
    components.push(
      select(token ? 'pages:' + token : 'personal:' + a.id, 'Анкета и ответы', [
        ['0', 'Исходная анкета'],
        ...a.replies.map((r, j) => [String(j + 1), 'Ответ № ' + (j + 1)]),
      ]),
    );
  }
  if (token) {
    const closed = a.status === 'closed';
    components.push(
      row(
        button('take:' + token, 'Взять на рассмотрение', a.status === 'new' ? 1 : 2, a.status !== 'new'),
        button(
          'reply:' + token,
          'Ответить',
          a.status === 'working' ? 1 : 2,
          closed || a.replies.length >= 20,
        ),
        button('close:' + token, 'Закрыть', 2, closed),
      ),
    );
  }
  return { embeds: [embed], components, allowedMentions: noMentions };
}

export function responseEmbed(a) {
  return {
    color: colors.answered,
    title: 'Ответ МВД  •  ' + a.id,
    description: a.replies.at(-1).text,
    footer: { text: ORGANIZATIONS.get(a.organization) },
  };
}

export function history(tickets, offset = 0, staff = false) {
  const section = staff ? 'inbox' : 'mine';
  if (!tickets.length && staff) return { content: 'Обращений пока нет.' };
  if (!tickets.length)
    return { content: 'У вас пока нет обращений. Выберите категорию в меню приёмной.' };
  const page = tickets.slice(0, 5);
  const nav = [];
  if (offset > 0) nav.push(button(section + ':' + (offset - 5), 'Назад'));
  if (tickets.length > 5) nav.push(button(section + ':' + (offset + 5), 'Далее'));
  return {
    components: [
      select(
        'record:' + section,
        'Открыть полное обращение',
        page.map((a) => [a.id, a.id + ' · ' + ORGANIZATIONS.get(a.organization)]),
      ),
      ...(nav.length ? [row(...nav)] : []),
    ],
    embeds: [
      {
        color: colors.new,
        title: staff ? 'Обращения в МВД' : 'Мои обращения',
        description: 'Выберите номер обращения, чтобы получить анкету и все ответы.',
        fields: page.map((a) => ({
          name: a.id + '  ·  ' + ORGANIZATIONS.get(a.organization),
          value:
            icons[a.status] +
            ' ' +
            STATUSES[a.status] +
            '  ·  <t:' +
            Math.floor(a.createdAt / 1000) +
            ':d>' +
            (a.replies.length ? '\n' + safe(a.replies.at(-1).text, 250) : ''),
        })),
      },
    ],
  };
}

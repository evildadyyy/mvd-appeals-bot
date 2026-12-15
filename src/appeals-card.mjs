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
export function startMenu(key, staffLink) {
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
        ...(staffLink ? [{ type: 2, style: 5, label: 'Рассмотреть обращения', url: staffLink }] : []),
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

export function renderAppealCard(a) {
  const reply = a.replies.at(-1);
  const closed = a.status === 'closed';
  const evidence = a.evidence
    .split('\n')
    .map((url) => '<' + url + '>')
    .join('\n');
  const parts = [
    {
      type: 12,
      items: [
        {
          media: { url: 'attachment://mvd-header.png' },
          description: 'МВД • Кутузовский федеральный округ',
        },
      ],
    },
    text(
      '## ' +
        ORGANIZATIONS.get(a.organization) +
        '\n' +
        icons[a.status] +
        ' **' +
        STATUSES[a.status] +
        '**',
    ),
    divider(),
    text('### Заявитель\n**' + safe(a.name, 180) + '**\nНомер паспорта: ' + safe(a.passport, 80)),
    text('### Содержание обращения\n' + safe(a.body, 1250) + '\n\n**Доказательства**\n' + evidence),
    text(
      '### Обратная связь\nDiscord: <@' +
        a.userId +
        '>' +
        (a.contact ? '\n' + safe(a.contact, 150) : ''),
    ),
  ];
  if (reply)
    parts.push(
      text('### Ответ сотрудника\n' + safe(reply.text, 450) + '\n-# ' + delivery[reply.delivery]),
    );
  parts.push(
    { type: 13, file: { url: 'attachment://' + a.id + '.txt' } },
    text(
      (a.assignee ? '-# Ответственный: <@' + a.assignee + '>\n' : '') +
        '-# № ' +
        a.id +
        '  •  <t:' +
        Math.floor(a.createdAt / 1000) +
        ':f>',
    ),
    row(
      button('take:' + a.id, 'Взять на рассмотрение', a.status === 'new' ? 1 : 2, a.status !== 'new'),
      button(
        'reply:' + a.id,
        'Ответить',
        a.status === 'working' ? 1 : 2,
        closed || a.replies.length >= 20,
      ),
      button('close:' + a.id, 'Закрыть', 2, closed),
    ),
  );
  return {
    flags: 32768,
    components: [{ type: 17, accent_color: colors[a.status], components: parts }],
    allowedMentions: noMentions,
  };
}

export function responseEmbed(a) {
  return {
    color: colors.answered,
    title: 'Ответ МВД  •  ' + a.id,
    description: a.replies.at(-1).text,
    footer: { text: ORGANIZATIONS.get(a.organization) },
  };
}

export function history(tickets, offset = 0) {
  if (!tickets.length)
    return { content: 'У вас пока нет обращений. Выберите категорию в меню приёмной.' };
  const page = tickets.slice(0, 5);
  const nav = [];
  if (offset > 0) nav.push(button('mine:' + (offset - 5), 'Назад'));
  if (tickets.length > 5) nav.push(button('mine:' + (offset + 5), 'Далее'));
  return {
    components: [
      select(
        'record:mine',
        'Открыть полное обращение',
        page.map((a) => [a.id, a.id + ' · ' + ORGANIZATIONS.get(a.organization)]),
      ),
      ...(nav.length ? [row(...nav)] : []),
    ],
    embeds: [
      {
        color: colors.new,
        title: 'Мои обращения',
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

export function fullRecord(a) {
  const lines = [
    a.id,
    STATUSES[a.status],
    CATEGORIES.get(a.category),
    ORGANIZATIONS.get(a.organization),
    new Date(a.createdAt).toISOString(),
    a.name,
    'Игровой паспорт: ' + a.passport,
    'Discord ID: ' + a.userId,
    'Контакт: ' + (a.contact || '—'),
    '',
    a.body,
    '',
    a.evidence,
  ];
  for (const r of a.replies) lines.push('', 'Ответ • ' + new Date(r.at).toISOString(), r.text);
  return {
    content: a.id + ' • ' + STATUSES[a.status],
    files: [{ attachment: Buffer.from(lines.join('\n')), name: a.id + '.txt' }],
  };
}

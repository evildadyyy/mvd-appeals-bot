import { ModalBuilder, TextInputBuilder, LabelBuilder, TextInputStyle } from 'discord.js';
import { CATEGORIES, ORGANIZATIONS, STATUSES, LIMITS } from './appeals-core.mjs';

export const noMentions = { parse: [], repliedUser: false };
const text = (content) => ({ type: 10, content });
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
          row(button(panelButton, 'Подать обращение', 1), button('mine:0', 'Мои обращения')),
          text('-# Анкету и ответы видите только вы и руководство МВД.'),
        ],
      },
    ],
  };
}
const hints = {
  complaint: 'Укажите сотрудника, дату и место. Опишите, что произошло.',
  crime: 'Что произошло, где и когда? Кто участвовал и были ли свидетели?',
  review: 'Какое решение вы оспариваете и почему? Укажите дату или номер дела.',
  corruption: 'Когда и при каких обстоятельствах это произошло? Укажите участников.',
  thanks: 'Кого вы хотите поблагодарить и за какую помощь?',
  question: 'Опишите ситуацию и сформулируйте вопрос руководству.',
  suggestion: 'Что предлагаете изменить? Как это поможет?',
  other: 'Опишите ситуацию и укажите, какого результата вы ожидаете.',
};
export function startMenu(key, staff, counts) {
  const open = counts ? counts.all - counts.closed : 0;
  return {
    embeds: [
      {
        color: colors.new,
        author: { name: 'Электронная приёмная    /    1 из 3' },
        title: 'С чем вы обращаетесь?',
        description:
          'Выберите категорию, затем ведомство.' +
          (open ? '\nОткрытых обращений у вас сейчас — **' + open + '**.' : ''),
        footer: { text: 'Личное меню  •  Сеанс действует 15 минут' },
      },
    ],
    components: [
      select('category:' + key, 'Выбрать категорию', CATEGORIES),
      row(
        button('mine:0', open ? 'Мои обращения (' + open + ')' : 'Мои обращения'),
        ...(staff ? [button('inbox:0', 'Рассмотреть обращения')] : []),
      ),
    ],
  };
}
export function organizationMenu(key, category, canReuse = false, reuse = false) {
  const departments = [...ORGANIZATIONS].map(([id, label]) => button('org:' + key + ':' + id, label, 1));
  const controls = [button('back:' + key, 'Назад')];
  if (canReuse)
    controls.push(
      button('reuse:' + key, reuse ? 'Убрать мои данные' : 'Подставить мои данные', reuse ? 3 : 2),
    );
  return {
    embeds: [
      {
        color: colors.new,
        author: { name: 'Электронная приёмная    /    2 из 3' },
        title: 'В какое ведомство направить обращение?',
        description:
          '**' +
          CATEGORIES.get(category) +
          '**\n' +
          hints[category] +
          '\n\nНажмите на название ведомства, чтобы открыть анкету.',
        ...(canReuse
          ? {
              fields: [
                {
                  name: reuse ? 'Автозаполнение включено' : 'Повторная подача',
                  value: reuse
                    ? 'В анкете появятся имя, игровой паспорт и контакт из последнего обращения. Их можно изменить.'
                    : 'Чтобы скопировать имя, игровой паспорт и контакт из последнего обращения, нажмите «Подставить мои данные» перед выбором ведомства.',
                },
              ],
            }
          : {}),
        footer: {
          text: 'Закрыли анкету? Нажмите на ведомство ещё раз. Неотправленный текст не сохраняется.',
        },
      },
    ],
    components: [row(...departments), row(...controls)],
  };
}
export function receipt(a, posted) {
  return {
    embeds: [
      {
        color: posted ? colors.answered : colors.new,
        author: { name: 'Электронная приёмная  •  ' + ORGANIZATIONS.get(a.organization) },
        title: posted ? 'Обращение зарегистрировано' : 'Обращение сохранено',
        description: posted
          ? 'Руководство получило обращение. Ответ появится в разделе «Мои обращения», даже если у вас закрыты личные сообщения.'
          : 'Отправка в канал задерживается. Бот повторит попытку автоматически. Повторно подавать обращение не нужно.',
        fields: [
          { name: 'Номер', value: a.id, inline: true },
          { name: 'Подано', value: '<t:' + Math.floor(a.createdAt / 1000) + ':f>', inline: true },
        ],
        footer: { text: 'Вашу анкету видите только вы и руководство' },
      },
    ],
    components: [
      row(button('ticket:' + a.id, 'Проверить статус', 1), button('mine:0', 'Мои обращения')),
    ],
    allowedMentions: noMentions,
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
  const v = session.draft ?? session.prefill ?? {};
  return new ModalBuilder()
    .setCustomId('submit:' + key + ':' + (session.revision ?? 1))
    .setTitle('3 из 3  ·  ' + ORGANIZATIONS.get(session.organization))
    .addLabelComponents(
      field('name', 'Имя и фамилия', 'Игровое имя и фамилия', v.name),
      field('passport', 'Номер игрового паспорта', 'Например, 123-456', v.passport),
      field('body', 'Описание обращения', hints[session.category] ?? hints.other, v.body),
      field(
        'evidence',
        'Ссылки на доказательства',
        'https://…  •  До 5 ссылок, каждая с новой строки',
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
          {
            type: 9,
            components: [
              text('### ' + (a.status === 'new' ? 'Новое обращение' : STATUSES[a.status])),
              text('**№ ' + a.id + '**\n-# Подано <t:' + Math.floor(a.createdAt / 1000) + ':f>'),
            ],
            accessory: button('review:' + a.id, 'Рассмотреть', a.status === 'closed' ? 2 : 1),
          },
        ],
      },
    ],
  };
}

// Показываем обычные абзацы. Для предельно длинного текста с разметкой
// блок кода позволяет уложиться в лимит Discord без обрезки.
function paragraph(value) {
  const body = safe(value, Infinity).replace(/^(\s*)([-+] |\d+\. )/gm, '$1\\$2');
  if (body.length <= 3560) return body;
  return '\x60\x60\x60\n' + value.replaceAll('\x60', 'ˋ') + '\n\x60\x60\x60';
}

function evidenceLinks(value) {
  const links = value.split('\n');
  const compact = links
    .map((url, i) => {
      const host = new URL(url).hostname;
      // Не позволяем адресу выйти за границы ссылки или подменить подпись.
      if (!/^[a-z0-9.-]+$/i.test(host) || /[()\[\]\x60|]/.test(url)) return '<' + url + '>';
      return '[' + (i + 1) + ' · ' + host + '](' + url + ')';
    })
    .join('\n');
  if (compact.length <= 1024) return compact;
  return links.map((url) => '<' + url + '>').join('\n');
}

export function privateRecord(a, token = null, page = 0) {
  const reply = page ? a.replies[page - 1] : null;
  const embed = {
    color: colors[a.status],
    author: { name: ORGANIZATIONS.get(a.organization) + '   •   ' + STATUSES[a.status] },
    title: reply ? 'Ответ ' + page + ' из ' + a.replies.length : CATEGORIES.get(a.category),
    description: paragraph(reply ? reply.text : a.body),
    fields: reply
      ? []
      : [
          {
            name: 'Заявитель',
            value: [
              safe(a.name, 200) + '  ·  <@' + a.userId + '>',
              '**Игровой паспорт**  ' + safe(a.passport, 80),
              '**Контакт**  ' + safe(a.contact || 'Не указан', 300),
            ].join('\n'),
          },
          { name: 'Доказательства', value: evidenceLinks(a.evidence) },
        ],
    timestamp: new Date(reply?.at ?? a.createdAt).toISOString(),
    footer: { text: '№ ' + a.id },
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

export function history(tickets, offset, staff, counts, filter = 'all') {
  if (!staff && !counts.all) {
    return {
      embeds: [
        {
          color: colors.new,
          title: 'У вас пока нет обращений',
          description: 'После подачи здесь появятся номер, статус и ответы руководства.',
        },
      ],
      components: [row(button('intake:personal', 'Подать обращение', 1))],
      allowedMentions: noMentions,
    };
  }
  const section = staff ? 'inbox' : 'mine';
  const page = tickets.slice(0, 5);
  const fields = page.map((a) => ({
    name: icons[a.status] + '  ' + ORGANIZATIONS.get(a.organization) + '  ·  ' + a.id,
    value:
      '**' +
      STATUSES[a.status] +
      '**  ·  <t:' +
      Math.floor(a.createdAt / 1000) +
      ':R>' +
      (staff && a.assignee ? '  ·  <@' + a.assignee + '>' : '') +
      (a.replies.length ? '\n' + safe(a.replies.at(-1).text, 150) : ''),
  }));
  const embed = {
    color: colors.new,
    title: staff ? 'Обращения в МВД' : 'Мои обращения',
    description: staff
      ? 'Новые **' +
        counts.new +
        '**  ·  На рассмотрении **' +
        counts.working +
        '**  ·  С ответом **' +
        counts.answered +
        '**'
      : 'Открытые **' + (counts.all - counts.closed) + '**  ·  Закрытые **' + counts.closed + '**',
    fields,
    footer: {
      text: page.length
        ? 'Показаны ' + (offset + 1) + '–' + (offset + page.length) + ' из ' + counts[filter]
        : 'Здесь пока нет обращений',
    },
  };
  const components = [];
  if (page.length)
    components.push(
      select(
        'record:' + section,
        'Открыть обращение',
        page.map((a) => [a.id, ORGANIZATIONS.get(a.organization) + ' · ' + a.id]),
      ),
    );
  if (staff) {
    const options = [
      ['all', 'Все'],
      ['new', 'Новые'],
      ['assigned', 'Закреплены за мной'],
      ['working', 'На рассмотрении'],
      ['answered', 'С ответом'],
      ['closed', 'Закрытые'],
    ];
    const statuses = select(
      'filter:inbox',
      'Выбрать статус',
      options.map(([id, label]) => [id, label + ' · ' + counts[id]]),
    );
    for (const o of statuses.components[0].options) o.default = o.value === filter;
    components.push(statuses);
  }
  const nav = [];
  if (offset > 0) nav.push(button(section + ':' + (offset - 5) + ':' + filter, 'Назад'));
  nav.push(button(section + ':' + offset + ':' + filter, 'Обновить'));
  if (tickets.length > 5) nav.push(button(section + ':' + (offset + 5) + ':' + filter, 'Далее'));
  components.push(row(...nav));
  return { embeds: [embed], components, allowedMentions: noMentions };
}

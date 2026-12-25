'use strict';

/* ==========================================================================
   CampusDesk — ServiceDesk колледжа
   Клиентская логика (SPA на vanilla JS + localStorage + Web Crypto API)
   ========================================================================== */

/* --------------------------------------------------------------------------
   1. Константы и состояние приложения
   -------------------------------------------------------------------------- */

const STORAGE_KEY = 'sd';
const MS_PER_HOUR = 36e5;
const MS_PER_DAY = 864e5;
const LOCK_DURATION_MS = 15 * 60 * 1000; // 15 минут блокировки после 5 ошибок
const MAX_FAILED_ATTEMPTS = 5;
const MAX_AUDIT_RECORDS = 1000;

/** Роли пользователей и их отображаемые названия */
const ROLES = {
  teacher: 'Пользователь',
  support: 'Специалист поддержки',
  manager: 'Руководитель',
  admin: 'Администратор'
};

/** Доступные категории заявок */
const CATEGORIES = ['Оборудование', 'ПО', 'Сеть', 'Учётная запись'];

/** Нормативы SLA (в часах) по приоритетам */
const SLA_HOURS = {
  'Высокий': 8,
  'Средний': 24,
  'Низкий': 72
};

/** Допустимые переходы между статусами заявок */
const STATUS_TRANSITIONS = {
  'Новая': ['В работе'],
  'В работе': ['Ожидает', 'Решена'],
  'Ожидает': ['В работе'],
  'Решена': ['Закрыта', 'В работе'],
  'Закрыта': []
};

/** Таблицы, хранящиеся в localStorage и резервных копиях */
const DB_TABLES = [
  'users',
  'rooms',
  'workstations',
  'software',
  'installations',
  'tickets',
  'events',
  'audit'
];

/** Слайды на левой панели экрана входа */
const LOGIN_SLIDES = [
  'Технологии должны работать,\nподдержка — помогать.',
  'Управляйте заявками и SLA\nв одном пространстве.',
  'Контроль оборудования, ПО\nи лицензий колледжа.'
];

/** Схема справочников: [заголовок, список полей [имя, подпись, тип, обязательное]] */
const REGISTRIES = {
  rooms: [
    'Кабинеты',
    [
      ['name', 'Название', 'text', 1],
      ['note', 'Примечание', 'text']
    ]
  ],
  workstations: [
    'Места',
    [
      ['room_id', 'Кабинет', 'rooms', 1],
      ['name', 'Название', 'text', 1],
      ['inventory', 'Инв. номер', 'text']
    ]
  ],
  software: [
    'ПО',
    [
      ['name', 'Название', 'text', 1],
      ['vendor', 'Производитель', 'text'],
      ['version', 'Версия', 'text'],
      ['license', 'Лицензия', 'text'],
      ['license_until', 'Лицензия до', 'date'],
      ['eol', 'EOL', 'date'],
      ['lifecycle', 'Ссылка lifecycle', 'url'],
      ['vulnerable', 'Уязвимость', 'checkbox']
    ]
  ],
  installations: [
    'Установки',
    [
      ['software_id', 'ПО', 'software', 1],
      ['workstation_id', 'Рабочее место', 'workstations', 1],
      ['installed', 'Дата установки', 'date']
    ]
  ],
  users: [
    'Учётные записи',
    [
      ['login', 'Логин', 'text', 1],
      ['full_name', 'ФИО', 'text', 1],
      ['role', 'Роль', 'roles', 1],
      ['password', 'Новый пароль', 'password'],
      ['expires', 'Действует до', 'date'],
      ['active', 'Активна', 'checkbox']
    ]
  ]
};

/** Текущая база данных, авторизованный пользователь, уведомление и слайд входа */
let db = null;
let currentUser = null;
let flashMessage = '';
let loginSlide = 0;

/* --------------------------------------------------------------------------
   2. Базовые утилиты (DOM, форматирование, экранирование, даты)
   -------------------------------------------------------------------------- */

/** Быстрый поиск первого элемента по CSS-селектору */
const $ = selector => document.querySelector(selector);

/** Экранирует спецсимволы HTML для защиты от XSS */
const escapeHtml = value =>
  String(value ?? '').replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);

/** Дополняет число ведущим нулём до 2 знаков */
const pad2 = num => String(num).padStart(2, '0');

/** Форматирует дату в вид YYYY-MM-DD HH:MM */
const formatDateTime = date =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ` +
  `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;

/** Текущие дата и время */
const now = () => formatDateTime(new Date());

/** Возвращает дату (YYYY-MM-DD), сдвинутую на offsetDays от сегодня */
const dayOffset = offsetDays =>
  formatDateTime(new Date(Date.now() + offsetDays * MS_PER_DAY)).slice(0, 10);

/** Возвращает CSS-класс для бейджа приоритета */
const priorityClass = priority =>
  priority === 'Высокий' ? 'priority-high'
    : priority === 'Средний' ? 'priority-medium'
    : 'priority-low';

/** Возвращает CSS-класс для бейджа статуса */
const statusClass = status => ({
  'Новая': 'status-new',
  'В работе': 'status-work',
  'Ожидает': 'status-wait',
  'Решена': 'status-done',
  'Закрыта': 'status-closed'
}[status] || '');

//Работа с базой данных//
/** Сохраняет текущее состояние БД в localStorage */
function saveDb() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch {
    alert('Не удалось сохранить данные в браузере.');
  }
}

/** Находит запись по id в указанной таблице */
const findById = (tableName, id) =>
  db[tableName].find(item => item.id === Number(id));

/** Добавляет запись в таблицу с автоинкрементом id */
function insertRecord(tableName, record) {
  const maxId = db[tableName].reduce((max, item) => Math.max(max, item.id), 0);
  record.id = maxId + 1;
  db[tableName].push(record);
  return record;
}

/** Записывает событие в журнал аудита (хранятся последние 1000 записей) */
function recordAudit(action, info = '', who = currentUser?.login || '-') {
  insertRecord('audit', { at: now(), who, action, info });
  db.audit = db.audit.slice(-MAX_AUDIT_RECORDS);
  saveDb();
}

/** Добавляет запись в историю конкретной заявки */
const logTicketEvent = (ticketId, text) =>
  insertRecord('events', {
    ticket: ticketId,
    who: currentUser.full_name,
    at: now(),
    text
  });

/* --------------------------------------------------------------------------
   4. Криптография и проверка учётных записей
   -------------------------------------------------------------------------- */

/** Проверяет сложность пароля: не менее 8 символов, буквы и цифры */
const isStrongPassword = password =>
  password.length >= 8 && /\p{L}/u.test(password) && /\d/.test(password);

/** Преобразует ArrayBuffer / Uint8Array в шестнадцатеричную строку */
const toHex = buffer =>
  [...new Uint8Array(buffer)]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');

/** Хэширует пароль через PBKDF2-SHA256 с солью (100 000 итераций) */
async function hashPassword(password, salt = toHex(crypto.getRandomValues(new Uint8Array(16)))) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: encoder.encode(salt),
      iterations: 100000
    },
    key,
    256
  );
  return `${salt}:${toHex(bits)}`;
}

/** Проверяет, что учётная запись активна и срок её действия не истёк */
const isUserUsable = user =>
  Boolean(user && user.active && (!user.expires || user.expires >= dayOffset(0)));

/* --------------------------------------------------------------------------
   5. Начальное заполнение демо-данных (seed)
   -------------------------------------------------------------------------- */

/** Создаёт демонстрационную базу данных при первом запуске */
async function seedDatabase() {
  db = Object.fromEntries(DB_TABLES.map(key => [key, []]));

  // Создаём 4 демо-аккаунта с паролем <логин>123
  for (const role in ROLES) {
    insertRecord('users', {
      login: role,
      full_name: ROLES[role],
      role,
      hash: await hashPassword(role + '123'),
      active: true,
      expires: '',
      failed: 0,
      locked: 0
    });
  }

  // Создаём 3 кабинета по 5 рабочих мест в каждом
  for (let roomNum = 1; roomNum <= 3; roomNum++) {
    insertRecord('rooms', { name: String(100 + roomNum), note: '' });
    for (let wsNum = 1; wsNum <= 5; wsNum++) {
      insertRecord('workstations', {
        room_id: roomNum,
        name: `РМ-${wsNum}`,
        inventory: `INV-${roomNum}0${wsNum}`
      });
    }
  }

  // Создаём список ПО и его установок (часть ПО с истёкшим сроком/уязвимостью)
  const demoSoftware = [
    'Windows 10', 'Ubuntu', 'LibreOffice', 'MS Office', 'КОМПАС-3D',
    '1С:Предприятие', 'VS Code', 'Python', '7-Zip', 'Учебный антивирус'
  ];
  demoSoftware.forEach((name, idx) => {
    insertRecord('software', {
      name,
      vendor: 'Демо',
      version: '1.0',
      license: 'учебная',
      license_until: dayOffset(idx === 3 ? 30 : 400),
      eol: dayOffset(idx === 0 ? -10 : 700),
      lifecycle: '',
      vulnerable: idx === 8
    });
    insertRecord('installations', {
      software_id: idx + 1,
      workstation_id: idx + 1,
      installed: dayOffset(-100)
    });
  });

  // Создаём 30 тестовых заявок с разными статусами и приоритетами
  const statuses = Object.keys(STATUS_TRANSITIONS);
  const priorities = Object.keys(SLA_HOURS);

  for (let i = 0; i < 30; i++) {
    const createdAt = Date.now() - (i * 7 + 1) * MS_PER_HOUR;
    const priority = priorities[i % 3];
    const status = statuses[i % 5];

    const ticket = insertRecord('tickets', {
      author: 1,
      assignee: i % 5 ? 2 : 0,
      workstation_id: (i * 7) % 15 + 1,
      category: CATEGORIES[i % 4],
      priority,
      subject: `Тестовая заявка №${i + 1}`,
      body: 'Описание проблемы (тестовые данные).',
      status,
      created: formatDateTime(new Date(createdAt)),
      due: formatDateTime(new Date(createdAt + SLA_HOURS[priority] * MS_PER_HOUR)),
      resolved: i % 5 > 2
        ? formatDateTime(new Date(Math.min(createdAt + (5 + (i % 20)) * MS_PER_HOUR, Date.now())))
        : ''
    });

    insertRecord('events', {
      ticket: ticket.id,
      who: 'Пользователь',
      at: ticket.created,
      text: 'Создана (тестовые данные)'
    });
  }

  saveDb();
}

/* --------------------------------------------------------------------------
   6. Вспомогательные функции доменной области и генерации HTML
   -------------------------------------------------------------------------- */

/** Возвращает строку вида "101 / РМ-1" для рабочего места */
function formatPlace(workstationId) {
  const ws = findById('workstations', workstationId);
  if (!ws) return '';
  const room = findById('rooms', ws.room_id);
  return `${room?.name} / ${ws.name}`;
}

/** Проверяет, просрочена ли заявка относительно её SLA */
const isOverdue = ticket => (ticket.resolved || now()) > ticket.due;

/** Возвращает список проблем ПО (истекающая лицензия, EOL, уязвимость) */
const getSoftwareProblems = software => [
  software.license_until && software.license_until <= dayOffset(90) && 'лицензия',
  software.eol && software.eol <= dayOffset(90) && 'EOL',
  software.vulnerable && 'уязвимость'
].filter(Boolean);

/** Формирует список пар [значение, подпись] для выпадающего списка */
const getSelectOptions = kind =>
  kind === 'roles'
    ? Object.entries(ROLES)
    : db[kind].map(item => [
        item.id,
        kind === 'workstations' ? formatPlace(item.id) : `${item.name} ${item.version || ''}`
      ]);

/** Генерирует HTML-разметку поля формы по его описанию */
function renderField([name, label, type, required], value = '') {
  const reqAttr = required ? 'required' : '';
  let inputHtml;

  if (['rooms', 'software', 'workstations', 'roles'].includes(type)) {
    const opts = getSelectOptions(type)
      .map(([key, text]) => {
        const selected = String(key) === String(value) ? 'selected' : '';
        return `<option value="${escapeHtml(key)}" ${selected}>${escapeHtml(text)}</option>`;
      })
      .join('');
    inputHtml = `<select class="form-select" name="${name}">${opts}</select>`;
  } else if (type === 'checkbox') {
    inputHtml = `<input class="form-check-input ms-2" type="checkbox" name="${name}" ${value ? 'checked' : ''}>`;
  } else if (type === 'area') {
    inputHtml = `<textarea class="form-control" name="${name}" ${reqAttr}></textarea>`;
  } else {
    inputHtml = `<input class="form-control" type="${type}" name="${name}" value="${escapeHtml(value)}" ${reqAttr}>`;
  }

  return `<label class="d-block mb-2">${label} ${inputHtml}</label>`;
}

/** Оборачивает поля в карточку-форму с кнопкой отправки */
const renderForm = (action, bodyHtml, buttonText, extraClass = '') =>
  `<form class="box ${extraClass}" data-act="${action}">
    ${bodyHtml}
    <button class="btn btn-main">${buttonText}</button>
  </form>`;

/** Генерирует адаптивную таблицу */
const renderTable = (headers, rowsHtml) =>
  `<div class="table-responsive">
    <table class="table">
      <thead>
        <tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr>
      </thead>
      <tbody>${rowsHtml.join('')}</tbody>
    </table>
  </div>`;

/* --------------------------------------------------------------------------
   7. Проверка прав доступа (RBAC) и статистика
   -------------------------------------------------------------------------- */

const isAdmin = () => currentUser.role === 'admin';
const isStaff = () => isAdmin() || currentUser.role === 'support';

/** Проверяет доступ текущего пользователя к разделу */
function canAccess(page, arg) {
  if (['password', 'dashboard', 'knowledge'].includes(page)) return true;
  if (['tickets', 'ticket'].includes(page)) return currentUser.role !== 'manager';
  if (page === 'reports') return currentUser.role !== 'teacher';
  if (page === 'reg') {
    return arg === 'users'
      ? isAdmin()
      : Object.hasOwn(REGISTRIES, arg) && currentUser.role !== 'teacher';
  }
  if (page === 'edit') {
    return Object.hasOwn(REGISTRIES, arg) && (arg === 'users' ? isAdmin() : isStaff());
  }
  return ['audit', 'backup'].includes(page) && isAdmin();
}

/** Группирует заявки для блока аналитики */
function computeStats() {
  const countBy = getKey =>
    Object.entries(
      db.tickets.reduce((acc, ticket) => {
        const key = getKey(ticket);
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, {})
    ).sort((a, b) => b[1] - a[1]);

  return {
    'По статусам': countBy(t => t.status),
    'По категориям': countBy(t => t.category),
    'Топ-5 кабинетов': countBy(t => formatPlace(t.workstation_id).split(' / ')[0]).slice(0, 5)
  };
}

/** Среднее время решения заявок (в часах) */
function computeAvgResolutionHours() {
  const solved = db.tickets.filter(t => t.resolved);
  if (!solved.length) return 'нет данных';

  const totalMs = solved.reduce(
    (sum, t) => sum + (new Date(t.resolved.replace(' ', 'T')) - new Date(t.created.replace(' ', 'T'))),
    0
  );
  return (totalMs / solved.length / MS_PER_HOUR).toFixed(1);
}

/* --------------------------------------------------------------------------
   8. Представления (страницы приложения)
   -------------------------------------------------------------------------- */

const VIEWS = {
  /** Главная панель с KPI и недавними заявками */
  dashboard() {
    const visibleTickets = db.tickets.filter(t => isStaff() || t.author === currentUser.id);
    const isClosed = t => ['Решена', 'Закрыта'].includes(t.status);

    const openCount = visibleTickets.filter(t => !isClosed(t)).length;
    const overdueCount = visibleTickets.filter(t => isOverdue(t) && !isClosed(t)).length;
    const solvedCount = visibleTickets.filter(isClosed).length;
    const recentTickets = visibleTickets.slice().sort((a, b) => b.id - a.id).slice(0, 6);

    const renderKpi = (label, value, icon, tint, foot) => `
      <div class="kpi" style="--tint:${tint}">
        <span class="kpi-icon">${icon}</span>
        <div class="kpi-label">${label}</div>
        <div class="kpi-value">${value}</div>
        <div class="kpi-foot">${foot}</div>
      </div>`;

    const recentRows = recentTickets.map(t => `
      <tr>
        <td>
          <a href="#ticket/${t.id}">#${t.id} · ${escapeHtml(t.subject)}</a>
          <div class="text-muted small mt-1">${escapeHtml(t.created)}</div>
        </td>
        <td>${escapeHtml(t.category)}</td>
        <td><span class="status-pill ${priorityClass(t.priority)}">${escapeHtml(t.priority)}</span></td>
        <td><span class="status-pill ${statusClass(t.status)}">${escapeHtml(t.status)}</span></td>
      </tr>`);

    const firstName = escapeHtml(currentUser.full_name.split(' ')[0]);

    return `
      <div class="page-head">
        <div>
          <div class="eyebrow">Рабочее пространство</div>
          <h1>Салаамм, ${firstName} </h1>
          <div class="subhead">Главная информация по технической поддержке колледжа.</div>
        </div>
        <a class="btn btn-main" href="#tickets">Перейти к заявкам →</a>
      </div>

      <div class="kpi-grid">
        ${renderKpi('Всего заявок', visibleTickets.length, '▤', '#efefff', 'В доступной вам области')}
        ${renderKpi('В работе', openCount, '◷', '#fff3df', 'Требуют внимания')}
        ${renderKpi('Просрочено', overdueCount, '!', '#fff0f1', 'Нарушен срок SLA')}
        ${renderKpi('Решено', solvedCount, '✓', '#e8f8f1', 'Успешно завершено')}
      </div>

      <div class="row g-3">
        <div class="col-lg-8">
          <div class="box">
            <div class="d-flex justify-content-between align-items-center mb-3">
              <div>
                <div class="eyebrow">Последняя активность</div>
                <h2 class="h5 mb-0">Недавние заявки</h2>
              </div>
              <a href="#tickets">Все заявки →</a>
            </div>
            ${recentTickets.length
              ? renderTable(['Заявка', 'Категория', 'Приоритет', 'Статус'], recentRows)
              : '<div class="empty-state">▤<strong>Пока нет заявок</strong>Создайте первую заявку.</div>'}
          </div>
        </div>

        <div class="col-lg-4">
          <div class="box">
            <div class="eyebrow">Быстрый доступ</div>
            <h2 class="h5 mb-3">Что хотите сделать?</h2>
            <div class="quick-grid">
              <a class="quick-link" href="#tickets">＋<b>Новая заявка</b><small>Сообщить о проблеме</small></a>
              <a class="quick-link" href="#knowledge">✦<b>База знаний</b><small>Найти решение самому</small></a>
              ${currentUser.role !== 'teacher'
                ? '<a class="quick-link" href="#reports">▥<b>Отчёты</b><small>Статистика и аналитика</small></a>'
                : ''}
            </div>
          </div>

          <div class="box">
            <div class="eyebrow">Полезно знать</div>
            <h2 class="h6">Приоритеты заявок</h2>
            <p class="small text-muted">
              Высокий — критичная проблема. Средний — частичный сбой.
              Низкий — консультация или некритичная задача.
            </p>
          </div>
        </div>
      </div>`;
  },

  /** База знаний с типовыми инструкциями */
  knowledge() {
    const articles = [
      ['Нет подключения к интернету', 'Сеть', 'Проверьте сетевой кабель или Wi-Fi. Перезагрузите сетевой адаптер. Если проблема сохраняется, создайте заявку в категории «Сеть».'],
      ['Компьютер работает медленно', 'Оборудование', 'Закройте ненужные программы. Проверьте свободное место на диске. Не устанавливайте неизвестные программы.'],
      ['Не удаётся войти в учётную запись', 'Учётная запись', 'Проверьте раскладку клавиатуры и Caps Lock. Убедитесь, что используете актуальный пароль. Не отправляйте пароль специалисту.'],
      ['Программа не запускается', 'ПО', 'Запишите название программы и текст ошибки. Перезапустите приложение. Не скачивайте установщики со сторонних сайтов.'],
      ['Не печатает принтер', 'Оборудование', 'Проверьте питание и бумагу, выбранный принтер. Очистите очередь печати и повторите попытку.']
    ];

    const cards = articles.map(([title, category, text]) => `
      <div class="col-md-6">
        <div class="box h-100">
          <span class="status-pill">${category}</span>
          <h2 class="h6 mt-3">${title}</h2>
          <p class="text-muted small" style="line-height:1.8">${text}</p>
        </div>
      </div>`).join('');

    return `
      <div class="page-head">
        <div>
          <div class="eyebrow">Самостоятельная помощь</div>
          <h1>База знаний</h1>
          <div class="subhead">Инструкции для решения частых проблем.</div>
        </div>
      </div>
      <div class="row g-3">${cards}</div>
      <div class="box">
        <b>Не нашли ответ?</b>
        <p class="text-muted small">Создайте заявку — специалист поддержки поможет разобраться.</p>
        <a class="btn btn-main" href="#tickets">Открыть заявки</a>
      </div>`;
  },

  /** Список заявок, поиск и форма создания */
  tickets() {
    const createBlock = currentUser.role === 'support'
      ? ''
      : `<details class="box">
          <summary>Создать заявку</summary>
          ${renderForm(
            'ticket',
            renderField(['workstation_id', 'Кабинет и место', 'workstations']) +
              `<label class="d-block">Категория <select class="form-select" name="category">${CATEGORIES.map(c => `<option>${c}</option>`).join('')}</select></label>` +
              `<label class="d-block">Приоритет <select class="form-select" name="priority">${Object.keys(SLA_HOURS).map(p => `<option>${p}</option>`).join('')}</select></label>` +
              renderField(['subject', 'Тема', 'text', 1]) +
              renderField(['body', 'Описание', 'area', 1]),
            'Отправить заявку'
          )}
        </details>`;

    const rows = db.tickets
      .filter(t => isStaff() || t.author === currentUser.id)
      .slice()
      .reverse()
      .map(t => {
        const overdueMark = isOverdue(t) && !['Решена', 'Закрыта'].includes(t.status) ? ' · ПРОСРОЧЕНА' : '';
        return `
          <tr data-ticket-row>
            <td>#${t.id}</td>
            <td>
              <a href="#ticket/${t.id}">${escapeHtml(t.subject)}</a>
              <div class="text-muted small">${escapeHtml(t.created)}</div>
            </td>
            <td>${escapeHtml(formatPlace(t.workstation_id))}</td>
            <td><span class="status-pill ${priorityClass(t.priority)}">${escapeHtml(t.priority)}</span></td>
            <td><span class="status-pill ${statusClass(t.status)}">${escapeHtml(t.status)}</span></td>
            <td>${escapeHtml(t.due)}${overdueMark}</td>
          </tr>`;
      });

    return `
      <div class="page-head">
        <div>
          <div class="eyebrow">Техническая поддержка</div>
          <h1>Заявки</h1>
          <div class="subhead">Создавайте обращения и следите за ходом решения.</div>
        </div>
      </div>
      ${createBlock}
      <div class="search-row">
        <input class="form-control" id="ticket-search" placeholder="⌕ Поиск по теме, статусу или категории">
        <span class="text-muted small">${rows.length} записей</span>
      </div>
      ${rows.length
        ? renderTable(['№', 'Тема', 'Место', 'Приоритет', 'Статус', 'Срок'], rows)
        : '<div class="box empty-state"><strong>Заявок пока нет</strong>Создайте первое обращение.</div>'}`;
  },

  /** Карточка одной заявки с историей, сменой статуса и комментариями */
  ticket(id) {
    const ticket = findById('tickets', id);
    if (!ticket || (!isStaff() && ticket.author !== currentUser.id)) {
      recordAudit('отказ в доступе', `заявка ${id}`);
      return 'Заявка не найдена.';
    }

    const authorName = escapeHtml(findById('users', ticket.author)?.full_name);
    const assigneeName = escapeHtml(findById('users', ticket.assignee)?.full_name || 'не назначен');
    const transitionButtons = isStaff()
      ? (STATUS_TRANSITIONS[ticket.status] || [])
          .map(s => `<button class="btn btn-main me-2 mb-3" data-status="${s}" data-id="${ticket.id}">Перевести: ${s}</button>`)
          .join('')
      : '';

    const historyHtml = db.events
      .filter(ev => ev.ticket === ticket.id)
      .map(ev => `
        <div class="border-bottom py-2">
          <small>${escapeHtml(ev.at)}, ${escapeHtml(ev.who)}</small>
          <div class="multiline">${escapeHtml(ev.text)}</div>
        </div>`)
      .join('');

    return `
      <h1 class="h4">№${ticket.id}. ${escapeHtml(ticket.subject)}</h1>
      <div class="box">
        <p class="multiline">${escapeHtml(ticket.body)}</p>
        ${escapeHtml(ticket.category)}, приоритет: ${escapeHtml(ticket.priority)}, место ${escapeHtml(formatPlace(ticket.workstation_id))}<br>
        Автор: ${authorName}. Исполнитель: ${assigneeName}<br>
        Статус: <b>${escapeHtml(ticket.status)}</b>.
        Срок: <span class="${isOverdue(ticket) ? 'text-danger fw-bold' : ''}">${escapeHtml(ticket.due)}</span>
      </div>
      ${transitionButtons}
      <h2 class="h5">История</h2>
      ${historyHtml}
      <div class="mt-3">
        ${renderForm('comment', `<input type="hidden" name="id" value="${ticket.id}">` + renderField(['text', 'Комментарий', 'area', 1]), 'Добавить комментарий')}
      </div>`;
  },

  /** Таблица справочника (кабинеты, места, ПО, установки, пользователи) */
  reg(name) {
    const [title, allFields] = REGISTRIES[name];
    const columns = allFields.filter(field => field[2] !== 'password');
    const editable = canAccess('edit', name);

    const renderCell = (record, [fieldName, , type]) => {
      if (type === 'checkbox') return record[fieldName] ? 'да' : 'нет';
      if (type === 'url') {
        return /^https?:\/\//.test(record[fieldName])
          ? `<a href="${escapeHtml(record[fieldName])}" target="_blank" rel="noopener noreferrer">открыть</a>`
          : '';
      }
      if (['rooms', 'software', 'workstations', 'roles'].includes(type)) {
        const found = getSelectOptions(type).find(opt => String(opt[0]) === String(record[fieldName]));
        return escapeHtml(found?.[1]);
      }
      return escapeHtml(record[fieldName]);
    };

    const rows = db[name].map(record => {
      const issues = name === 'software' ? getSoftwareProblems(record) : [];
      const rowClass = issues.length ? 'table-warning' : '';
      const cells = columns.map(col => `<td>${renderCell(record, col)}</td>`).join('');
      const editLink = editable ? `<a href="#edit/${name}/${record.id}">Изменить</a>` : '';
      return `<tr class="${rowClass}">${cells}<td><b>${issues.join(', ')}</b> ${editLink}</td></tr>`;
    });

    return `
      <h1 class="h4">${title}</h1>
      ${editable ? `<a class="btn btn-main mb-3" href="#edit/${name}/0">Добавить</a>` : ''}
      ${renderTable([...columns.map(col => col[1]), ''], rows)}`;
  },

  /** Форма создания / редактирования записи справочника */
  edit(name, id) {
    const record = findById(name, id) || { active: true };
    const fieldsHtml = REGISTRIES[name][1]
      .map(f => renderField(f, f[0] === 'password' ? '' : record[f[0]]))
      .join('');
    const deleteBtn = record.id && name !== 'users'
      ? `<button class="btn btn-outline-danger" data-del="${name}" data-id="${record.id}">Удалить</button>`
      : '';

    return `
      <h1 class="h4">${REGISTRIES[name][0]}</h1>
      ${renderForm('edit', `<input type="hidden" name="_t" value="${name}"><input type="hidden" name="_id" value="${record.id || 0}">${fieldsHtml}`, 'Сохранить', 'edit-box')}
      ${deleteBtn}`;
  },

  /** Отчёты и аналитика */
  reports() {
    const blocks = Object.entries(computeStats()).map(([title, entries]) => {
      const maxVal = entries[0]?.[1] || 1;
      const items = entries.map(([label, count]) => `
        ${escapeHtml(label)}: <b>${count}</b>
        <div class="bar mb-2" style="width:${(100 * count) / maxVal}%"></div>`).join('');
      return `<div class="col-md-4"><div class="box"><h2 class="h6">${title}</h2>${items}</div></div>`;
    }).join('');

    const problematic = db.software
      .filter(s => getSoftwareProblems(s).length)
      .map(s => `<li>${escapeHtml(s.name)}: ${getSoftwareProblems(s).join(', ')}</li>`)
      .join('');

    return `
      <h1 class="h4">Отчёты</h1>
      <p>Среднее время решения, ч: <b>${computeAvgResolutionHours()}</b></p>
      <button class="btn btn-main mb-3" data-csv>Экспорт CSV</button>
      <div class="row">${blocks}</div>
      <h2 class="h5">Проблемное ПО</h2>
      <ul>${problematic}</ul>`;
  },

  /** Смена пароля */
  password: () =>
    '<h1 class="h4">Смена пароля</h1>' +
    renderForm(
      'password',
      renderField(['old', 'Текущий пароль', 'password', 1]) +
        renderField(['pw', 'Новый пароль', 'password', 1]),
      'Сменить пароль',
      'password-box'
    ),

  /** Журнал аудита */
  audit: () =>
    '<h1 class="h4">Журнал аудита</h1>' +
    renderTable(
      ['Время', 'Логин', 'Действие', 'Подробности'],
      db.audit
        .slice()
        .reverse()
        .map(a => `<tr><td>${escapeHtml(a.at)}</td><td>${escapeHtml(a.who)}</td><td>${escapeHtml(a.action)}</td><td>${escapeHtml(a.info)}</td></tr>`)
    ),

  /** Резервное копирование и восстановление JSON */
  backup: () =>
    '<h1 class="h4">Копии</h1>' +
    '<button class="btn btn-main mb-3" data-backup>Скачать копию</button>' +
    renderForm(
      'restore',
      '<label class="d-block mb-2">Файл копии <input class="form-control" type="file" name="file" accept=".json" required></label>',
      'Восстановить'
    )
};

/* --------------------------------------------------------------------------
   9. Отрисовка экрана входа и основного интерфейса
   -------------------------------------------------------------------------- */

/** Рендерит тёмный split-card экран авторизации */
function renderLoginScreen(alertHtml) {
  $('#nav').innerHTML = '';

  const dunesSvg = `
    <svg class="login-art-dunes" viewBox="0 0 500 600" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="d1" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#3c2f63" stop-opacity="0.72"/>
          <stop offset="100%" stop-color="#1d172c"/>
        </linearGradient>
        <linearGradient id="d2" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#604b8e" stop-opacity="0.58"/>
          <stop offset="100%" stop-color="#181224"/>
        </linearGradient>
      </defs>
      <path d="M0,330 Q140,210 290,305 T500,260 L500,600 L0,600 Z" fill="url(#d1)"/>
      <path d="M0,395 Q165,270 330,380 T500,340 L500,600 L0,600 Z" fill="url(#d2)"/>
      <path d="M0,470 Q120,400 280,455 T500,430 L500,600 L0,600 Z" fill="#171222" fill-opacity="0.9"/>
    </svg>`;

  const slideText = escapeHtml(LOGIN_SLIDES[loginSlide]).replace(/\n/g, '<br>');
  const dotsHtml = LOGIN_SLIDES
    .map((_, i) => `<button type="button" class="login-dot ${i === loginSlide ? 'active' : ''}" data-slide="${i}" aria-label="Слайд ${i + 1}"></button>`)
    .join('');

  $('#main').innerHTML = alertHtml + `
    <div class="login-shell">
      <section class="login-art">
        ${dunesSvg}
        <div class="login-art-top">
          <!-- При желании можно заменить «Тигр» и «Мейрим» на «CampusDesk» / «Колледж» -->
          <div class="auth-brand"><span class="auth-brand-mark">C</span><span>Тигр</span></div>
          <span class="auth-pill">Мейрим</span>
        </div>
        <div class="login-art-bottom">
          <h1>${slideText}</h1>
          <div class="login-dots">${dotsHtml}</div>
        </div>
      </section>

      <section class="login-form">
        <h2>Вход в аккаунт</h2>
        <div class="login-sub">Введите логин и пароль вашей учётной записи</div>
        <form class="box" data-act="login">
          <div class="mb-3">
            <input class="form-control" type="text" name="login" id="login-input" placeholder="Логин" autocomplete="username" required>
          </div>
          <div class="mb-3 pw-wrap">
            <input class="form-control" type="password" name="pw" id="pw-input" placeholder="Введите пароль" autocomplete="current-password" required>
            <button type="button" class="pw-toggle" data-toggle-pw aria-label="Показать пароль" title="Показать пароль">👁</button>
          </div>
          <button class="btn btn-auth" type="submit">Войти</button>
        </form>

        <div class="login-divider">Быстрый демо-вход</div>
        <div class="demo-grid">
          <button type="button" class="demo-btn" data-demo="teacher">Пользователь</button>
          <button type="button" class="demo-btn" data-demo="support">Поддержка</button>
          <button type="button" class="demo-btn" data-demo="manager">Руководитель</button>
          <button type="button" class="demo-btn" data-demo="admin">Администратор</button>
        </div>
        <div class="login-hint">После входа рекомендуется сменить пароль в разделе «Пароль».</div>
      </section>
    </div>`;
}

/** Определяет, должна ли ссылка в меню быть подсвечена как активная */
function isNavActive(linkPath, currentPage, currentArg) {
  if (linkPath === `${currentPage}/${currentArg}` || linkPath === currentPage) return true;
  if (linkPath === 'tickets' && currentPage === 'ticket') return true;
  if (currentPage === 'edit' && linkPath === `reg/${currentArg}`) return true;
  return false;
}

/** Главная функция рендера: выбирает экран входа или текущую страницу */
function render() {
  if (currentUser && !isUserUsable(findById('users', currentUser.id))) {
    currentUser = null;
  }

  document.body.classList.toggle('auth-mode', !currentUser);
  const alertHtml = flashMessage ? `<div class="alert alert-warning">${escapeHtml(flashMessage)}</div>` : '';
  flashMessage = '';

  if (!currentUser) {
    renderLoginScreen(alertHtml);
    return;
  }

  let [page, arg1, arg2] = location.hash.slice(1).split('/');
  if (!page) page = 'dashboard';

  const navItems = [
    ['dashboard', 'Обзор'],
    ['tickets', 'Заявки'],
    ['knowledge', 'База знаний'],
    ['reg/rooms', 'Кабинеты'],
    ['reg/workstations', 'Рабочие места'],
    ['reg/software', 'ПО'],
    ['reg/installations', 'Установки'],
    ['reports', 'Аналитика'],
    ['reg/users', 'Пользователи'],
    ['audit', 'Аудит'],
    ['backup', 'Копии'],
    ['password', 'Пароль']
  ];

  const linksHtml = navItems
    .filter(([path]) => canAccess(...path.split('/')))
    .map(([path, label]) => {
      const cls = isNavActive(path, page, arg1) ? 'active' : '';
      return `<a class="${cls}" href="#${path}">${label}</a>`;
    })
    .join('');

  const initials = escapeHtml((currentUser.full_name || currentUser.login).slice(0, 1).toUpperCase());

  $('#nav').innerHTML = `
    <div class="container d-flex flex-wrap align-items-center gap-3">
      <div class="d-flex align-items-center gap-2 me-2">
        <span class="brand-mark">C</span>
        <div>
          <div class="brand-name">CampusDesk</div>
          <div class="brand-sub">Панель управления</div>
        </div>
      </div>
      <div class="nav-links">${linksHtml}</div>
      <div class="nav-user ms-auto">
        <div class="avatar">${initials}</div>
        <div class="user-meta">
          <div class="fw-bold small">${escapeHtml(currentUser.full_name)}</div>
          <div class="text-muted" style="font-size:10px">${escapeHtml(ROLES[currentUser.role])}</div>
        </div>
        <button class="btn btn-sm btn-outline-secondary" data-out>Выйти</button>
      </div>
    </div>`;

  if (!canAccess(page, arg1)) {
    recordAudit('отказ в доступе', location.hash);
    $('#main').innerHTML = 'Доступ запрещён.';
    return;
  }

  $('#main').innerHTML = alertHtml + VIEWS[page](arg1, arg2);
}

/* --------------------------------------------------------------------------
   10. Скачивание файлов и обработчики форм (ACTIONS)
   -------------------------------------------------------------------------- */

/** Инициирует скачивание текстового файла в браузере */
function downloadFile(filename, content, mimeType) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([content], { type: mimeType }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const ACTIONS = {
  /** Авторизация с защитой от перебора (блокировка на 15 мин после 5 ошибок) */
  async login(data) {
    const login = data.login.trim();
    const user = db.users.find(u => u.login === login);
    const isUnlocked = user && user.locked <= Date.now();
    const salt = user?.hash.split(':')[0];

    if (isUnlocked && isUserUsable(user) && (await hashPassword(data.pw, salt)) === user.hash) {
      user.failed = 0;
      currentUser = user;
      location.hash = '';
      recordAudit('вход');
      return;
    }

    if (isUnlocked && ++user.failed >= MAX_FAILED_ATTEMPTS) {
      user.failed = 0;
      user.locked = Date.now() + LOCK_DURATION_MS;
    }
    recordAudit('неудачный вход', '', login.slice(0, 50));
    flashMessage = 'Вход не выполнен. Проверьте логин и пароль. После 5 ошибок вход блокируется на 15 минут.';
  },

  /** Смена пароля текущего пользователя */
  async password(data) {
    const salt = currentUser.hash.split(':')[0];
    if ((await hashPassword(data.old, salt)) !== currentUser.hash) {
      flashMessage = 'Текущий пароль неверен.';
    } else if (!isStrongPassword(data.pw)) {
      flashMessage = 'Нужно не меньше 8 символов, буквы и цифры.';
    } else {
      currentUser.hash = await hashPassword(data.pw);
      recordAudit('смена пароля');
      flashMessage = 'Пароль изменён.';
    }
  },

  /** Создание новой заявки */
  ticket(data) {
    if (currentUser.role !== 'teacher' && !isAdmin()) return;
    if (!data.subject.trim() || !data.body.trim()) {
      flashMessage = 'Заполните тему и описание.';
      return;
    }

    const ticket = insertRecord('tickets', {
      author: currentUser.id,
      assignee: 0,
      workstation_id: Number(data.workstation_id),
      category: data.category,
      priority: data.priority,
      subject: data.subject.trim(),
      body: data.body.trim(),
      status: 'Новая',
      created: now(),
      due: formatDateTime(new Date(Date.now() + SLA_HOURS[data.priority] * MS_PER_HOUR)),
      resolved: ''
    });

    logTicketEvent(ticket.id, 'Создана (Новая)');
    recordAudit('создание заявки', ticket.id);
    location.hash = `ticket/${ticket.id}`;
  },

  /** Добавление комментария к заявке */
  comment(data) {
    const ticket = findById('tickets', data.id);
    if (!ticket || currentUser.role === 'manager') return;
    if (!isStaff() && ticket.author !== currentUser.id) return;
    if (!data.text.trim()) return;

    logTicketEvent(ticket.id, `Комментарий: ${data.text.trim()}`);
    recordAudit('комментарий', ticket.id);
  },

  /** Сохранение записи справочника (создание или обновление) */
  async edit(data) {
    const tableName = data._t;
    const existing = findById(tableName, data._id);
    if (!canAccess('edit', tableName)) return;

    const payload = {};
    for (const [fieldName, label, type, required] of REGISTRIES[tableName][1]) {
      const value = type === 'checkbox' ? fieldName in data : (data[fieldName] || '').trim();

      if (required && !value) {
        flashMessage = `Заполните поле «${label}».`;
        return;
      }
      if (type === 'url' && value && !/^https?:\/\//.test(value)) {
        flashMessage = 'Ссылка должна начинаться с http:// или https://';
        return;
      }
      if (type === 'password') {
        if (value && !isStrongPassword(value)) {
          flashMessage = 'Пароль: не меньше 8 символов, буквы и цифры.';
          return;
        }
        if (!value && !existing) {
          flashMessage = 'Задайте пароль.';
          return;
        }
        if (value) {
          Object.assign(payload, { hash: await hashPassword(value), failed: 0, locked: 0 });
        }
      } else {
        payload[fieldName] = ['rooms', 'software', 'workstations'].includes(type) ? Number(value) : value;
      }
    }

    if (tableName === 'users') {
      if (db.users.some(u => u !== existing && u.login === payload.login)) {
        flashMessage = 'Такой логин уже есть.';
        return;
      }
      if (existing === currentUser && (!payload.active || payload.role !== currentUser.role || payload.expires)) {
        flashMessage = 'Нельзя отключить, ограничить или сменить роль своей записи.';
        return;
      }
    }

    const saved = existing
      ? Object.assign(existing, payload)
      : insertRecord(tableName, { failed: 0, locked: 0, ...payload });

    recordAudit('изменение записи', `${tableName} ${saved.id}${tableName === 'users' ? ', роль ' + saved.role : ''}`);
    location.hash = `reg/${tableName}`;
  },

  /** Восстановление базы из JSON-файла резервной копии */
  async restore(_data, formEl) {
    try {
      const parsed = JSON.parse(await formEl.file.files[0].text());
      const validStructure = DB_TABLES.every(
        key => Array.isArray(parsed[key]) && parsed[key].every(row => Number.isInteger(row?.id))
      );
      const hasAdmin = parsed.users?.some(u => u.role === 'admin' && u.active);
      if (!validStructure || !hasAdmin) throw new Error('Invalid backup');
      if (!confirm('Заменить все текущие данные?')) return;

      db = parsed;
      currentUser = findById('users', currentUser.id) || null;
      recordAudit('восстановление из копии');
      flashMessage = 'Данные восстановлены.';
    } catch {
      flashMessage = 'Это не файл резервной копии.';
    }
  }
};

/* --------------------------------------------------------------------------
   11. Глобальные обработчики событий и запуск приложения
   -------------------------------------------------------------------------- */

document.addEventListener('submit', async event => {
  event.preventDefault();
  const formEl = event.target;
  const actionName = formEl.dataset.act;

  if (actionName !== 'login' && (!currentUser || !isUserUsable(currentUser))) {
    currentUser = null;
    render();
    return;
  }
  if (actionName === 'restore' && !isAdmin()) return;

  await ACTIONS[actionName](Object.fromEntries(new FormData(formEl)), formEl);
  saveDb();
  render();
});

document.addEventListener('input', event => {
  if (event.target.id !== 'ticket-search') return;
  const query = event.target.value.toLocaleLowerCase('ru');
  document.querySelectorAll('[data-ticket-row]').forEach(row => {
    row.hidden = !row.textContent.toLocaleLowerCase('ru').includes(query);
  });
});

document.addEventListener('click', event => {
  const btn = event.target.closest('button');
  if (!btn) return;
  const data = btn.dataset;

  // Элементы экрана входа (доступны без авторизации)
  if ('togglePw' in data) {
    const input = $('#pw-input');
    if (input) input.type = input.type === 'password' ? 'text' : 'password';
    return;
  }
  if ('slide' in data) {
    loginSlide = Number(data.slide);
    render();
    return;
  }
  if (data.demo) {
    const loginInput = $('#login-input');
    const pwInput = $('#pw-input');
    if (loginInput && pwInput) {
      loginInput.value = data.demo;
      pwInput.value = data.demo + '123';
      pwInput.focus();
    }
    return;
  }

  if (!currentUser) return;

  // Действия авторизованного пользователя
  if ('out' in data) {
    recordAudit('выход');
    currentUser = null;
    location.hash = '';
  } else if (data.status && isStaff()) {
    const ticket = findById('tickets', data.id);
    if (!STATUS_TRANSITIONS[ticket.status].includes(data.status)) return;

    logTicketEvent(ticket.id, `Статус: ${ticket.status} → ${data.status}; исполнитель: ${currentUser.full_name}`);
    ticket.resolved = data.status === 'Решена' ? now() : data.status === 'Закрыта' ? ticket.resolved : '';
    ticket.status = data.status;
    ticket.assignee = currentUser.id;
    recordAudit('смена статуса', `заявка ${ticket.id}: ${ticket.status}`);
  } else if (data.del && canAccess('edit', data.del) && data.del !== 'users') {
    const id = Number(data.id);
    const references = {
      rooms: [['workstations', 'room_id']],
      workstations: [['installations', 'workstation_id'], ['tickets', 'workstation_id']],
      software: [['installations', 'software_id']]
    }[data.del] || [];

    if (references.some(([tableName, key]) => db[tableName].some(row => row[key] === id))) {
      flashMessage = 'Нельзя удалить: на запись ссылаются другие данные.';
    } else if (confirm('Удалить запись?')) {
      db[data.del] = db[data.del].filter(row => row.id !== id);
      recordAudit('удаление записи', `${data.del} ${id}`);
      location.hash = `reg/${data.del}`;
    }
  } else if ('backup' in data && isAdmin()) {
    recordAudit('резервная копия');
    downloadFile(`backup-${dayOffset(0)}.json`, JSON.stringify(db), 'application/json');
    return;
  } else if ('csv' in data && canAccess('reports')) {
    const rows = [
      ['Раздел', 'Значение', 'Данные'],
      ...Object.entries(computeStats()).flatMap(([section, entries]) =>
        entries.map(item => [section, ...item])
      ),
      ['Среднее время решения, ч', '', computeAvgResolutionHours()],
      ...db.software
        .filter(s => getSoftwareProblems(s).length)
        .map(s => ['Проблемное ПО', s.name, getSoftwareProblems(s).join(', ')])
    ];
    // Защита от CSV-инъекции формул (=, +, -, @)
    const csvCell = val => `"${String(val).replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
    downloadFile('report.csv', '\ufeff' + rows.map(r => r.map(csvCell).join(';')).join('\r\n'), 'text/csv');
    return;
  } else {
    return;
  }

  saveDb();
  render();
});

addEventListener('hashchange', render);

// Инициализация приложения при загрузке страницы
(async () => {
  try {
    db = JSON.parse(localStorage.getItem(STORAGE_KEY));
  } catch {
    db = null;
  }
  if (!db) await seedDatabase();
  render();
})();

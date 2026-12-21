const SOURCE = 'https://my.ranepa.ru/schedule/?org=042394bb-bc36-11e5-80e3-005056a00b6e&date=' + new Date().toISOString().slice(0, 10) + '&type=schedule&by=agroup&f=13aa4af4-fb7c-11ed-a2e5-149ecf4cb24c';
const SESSION_SOURCE = 'https://spb.ranepa.ru/raspisanie/eb-5-23-01-02/';
const MONTHS = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
const MONTHS_N = ['январь','февраль','март','апрель','май','июнь','июль','август','сентябрь','октябрь','ноябрь','декабрь'];
const WD = ['Вс','Пн','Вт','Ср','Чт','Пт','Сб'];

let data = { events: [], meta: {}, history: [] };
let sessionData = { events: [], meta: {} };
let view = 'week';
let mode = 'classes';
let cursor = new Date();
let deviceMode = 'auto';
cursor.setHours(0, 0, 0, 0);

const $ = s => document.querySelector(s);
const dateKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDate = d => `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;

function sameDay(a, b) { return dateKey(a) === dateKey(b); }
function currentData() { return mode === 'session' ? sessionData : data; }

function shownEvents() {
    const group = $('#group')?.value || 'all';
    return (currentData().events || [])
        .filter(e => group === 'all' || (e.groups || '').includes(group))
        .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
}

function setStatus() {
    const m = data.meta || {};
    const checkedAt = $('#checkedAt');
    const statusText = $('#statusText');
    if (checkedAt) {
        checkedAt.textContent = m.last_checked
            ? `Проверено: ${new Date(m.last_checked).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} (МСК)`
            : 'Пока не было успешной проверки';
    }
    if (statusText) {
        statusText.textContent = m.error
            ? (m.check_summary || 'Проверка расписания — Ошибка проверки')
            : (m.check_summary || (m.last_checked ? 'Источник проверен' : 'Ожидается первая проверка'));
    }
    // История хранится скриптом в data.meta.history.
    // data.history оставлен как запасной вариант для старых JSON-файлов.
    const hist = data.meta?.history || data.history || [];
    $('#historyList').innerHTML = hist.length
        ? hist.slice(0, 8).map(h => `
            <div class="historyitem">
                <span class="tag">${esc(h.kind || 'обновление')}</span>
                <b>${esc(h.date ? new Date(h.date).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }) : 'Дата неизвестна')}</b>
                <p>${esc(h.summary || 'Расписание проверено.')}</p>
            </div>`).join('')
        : `<div class="historyitem"><b>История пока пуста</b><p>Когда GitHub Actions обнаружит первое изменение, оно появится здесь.</p></div>`;
}

function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[c]));
}

function eventFormat(e) {
    const room = String(e.room || '').trim();
    if (/сдо|дистанц|онлайн|online|zoom|teams/i.test(room)) {
        return { key: 'online', icon: '▣', label: 'СДО' };
    }
    if (!room) {
        return { key: 'unknown', icon: '◌', label: 'Аудитория не указана' };
    }
    return { key: 'inperson', icon: '⌖', label: 'Очное занятие · ауд. ' + room };
}

function eventHtml(e) {
    const base = (e.type === 'Пр' || e.type === 'За' || e.type === 'Экз') ? 'practice' : (e.type === 'ДСР' ? 'other' : '');
    const format = eventFormat(e);
    const weekend = [0, 6].includes(parseDate(e.date).getDay());
    const cls = [base, 'format-' + format.key, weekend ? 'weekend-event' : ''].filter(Boolean).join(' ');
    return `
        <article class="event ${cls}">
            <div class="time">${esc(e.start || 'Время не указано')}${e.end ? '–' + esc(e.end) : ''}</div>
            <div class="subject">${esc(e.subject)}</div>
            <div class="format-label"><span aria-hidden="true">${format.icon}</span> ${esc(format.label)}</div>
            <div class="detail">
                ${esc(e.type || (mode === 'session' ? 'Аттестация' : 'Занятие'))} · ${esc(e.teacher || 'Преподаватель не указан')}<br>
                ${esc(e.groups || '')}
            </div>
        </article>`;
}

function showOfflineNotice() {
    const existing = document.querySelector('.offline-notice');
    if (existing) return;
    const notice = document.createElement('div');
    notice.className = 'session-notice offline-notice';
    notice.innerHTML = '⚠️ <b>Офлайн-режим.</b> Показаны данные из последнего кэша. Подключись к сети для обновления.';
    const modebar = document.querySelector('.modebar');
    if (modebar) modebar.after(notice);
}

function render() {
    setStatus();
    const events = shownEvents();
    const cal = $('#calendar');
    const notice = $('#sessionNotice');
    notice.hidden = mode !== 'session';

    if (mode === 'session') {
        const m = sessionData.meta || {};
        notice.innerHTML = `<b>Режим сессии.</b> Источник: <a href="${SESSION_SOURCE}" target="_blank" rel="noreferrer">страница промежуточной аттестации на сайте вуза ↗</a>. ${m.last_checked ? 'Последняя проверка: ' + esc(new Date(m.last_checked).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })) : 'Автоматическая загрузка ещё не подключена.'}`;
    }

    if (!events.length) {
        $('#periodTitle').textContent = 'Нет данных';
        cal.innerHTML = mode === 'session'
            ? `<div class="empty">${sessionData.meta?.error_message ? 'Не удалось загрузить расписание сессии: ' + esc(sessionData.meta.error_message) : 'Расписание сессии пока не загружено в data/session.json.'}<br><br><a style="color:#c8d3bf" href="${SESSION_SOURCE}" target="_blank" rel="noreferrer">Открыть источник на сайте вуза</a></div>`
            : `<div class="empty">Расписание пока не загружено. Проверьте вкладку Actions в GitHub или откройте <a style="color:#c8d3bf" href="${SOURCE}" target="_blank" rel="noreferrer">расписание на сайте вуза</a>.</div>`;
        return;
    }

    if (view === 'week') renderWeek(cal, events);
    else if (view === 'month') renderMonth(cal, events);
    else renderList(cal, events);
}

function renderWeek(cal, events) {
    const start = new Date(cursor);
    start.setDate(start.getDate() - (start.getDay() + 6) % 7);
    const end = new Date(start);
    end.setDate(end.getDate() + 5);
    $('#periodTitle').textContent = `${start.getDate()} ${MONTHS[start.getMonth()]} — ${end.getDate()} ${MONTHS[end.getMonth()]} ${end.getFullYear()}`;

    cal.innerHTML = `<div class="weekgrid">${Array.from({ length: 6 }, (_, i) => {
        let d = new Date(start);
        d.setDate(d.getDate() + i);
        let list = events.filter(e => e.date === dateKey(d));
        const isWeekend = [0, 6].includes(d.getDay());
        const isPast = dateKey(d) < dateKey(new Date());
        return `<div class="daycol ${isWeekend ? 'weekend-day' : ''} ${isPast ? 'past-day' : ''}">
            <div class="dayhead ${sameDay(d, new Date()) ? 'todayhead' : ''} ${isWeekend ? 'weekend-head' : ''}">${WD[d.getDay()]}<b>${d.getDate()}</b></div>
            <div class="events">${list.length ? list.map(eventHtml).join('') : '<div class="muted" style="text-align:center;font-size:10px;padding:15px 0">—</div>'}</div>
        </div>`;
    }).join('')}</div>`;
}

function renderMonth(cal, events) {
    $('#periodTitle').textContent = `${MONTHS_N[cursor.getMonth()]} ${cursor.getFullYear()}`;
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const offset = (first.getDay() + 6) % 7;
    const start = new Date(first);
    start.setDate(1 - offset);

    let html = WD.slice(1).map(x => `<div class="monthlabel">${x}</div>`).join('');
    for (let i = 0, rendered = 0; i < 42 && rendered < 36; i++) {
        let d = new Date(start);
        d.setDate(start.getDate() + i);
        if (d.getDay() === 0) continue;
        rendered++;
        let list = events.filter(e => e.date === dateKey(d));
        const isWeekend = [0, 6].includes(d.getDay());
        const isPast = dateKey(d) < dateKey(new Date());
        const dayTag = isWeekend ? (d.getDay() === 6 ? 'СБ' : 'ВС') : '';
        html += `<div class="monthcell ${d.getMonth() !== cursor.getMonth() ? 'dim' : ''} ${isWeekend ? 'weekend-day' : ''} ${isPast ? 'past-day' : ''}">
            <div class="monthnum-wrap"><div class="monthnum ${sameDay(d, new Date()) ? 'todaynum' : ''} ${isWeekend ? 'weekend-num' : ''}">${d.getDate()}</div>${dayTag ? `<span class="month-day-tag">${dayTag}</span>` : ''}</div>
            ${list.slice(0, 3).map(e => { const f = eventFormat(e); return `<div title="${esc(f.label)}" class="minievent format-${f.key} ${isWeekend ? 'weekend-mini' : ''}"><span class="mini-format-icon">${f.icon}</span>${esc(e.start)} ${esc(e.subject)}</div>`; }).join('')}
            ${list.length > 3 ? `<div class="minievent">+ ещё ${list.length - 3}</div>` : ''}
        </div>`;
    }
    cal.innerHTML = `<div class="monthgrid">${html}</div>`;
}

function renderList(cal, events) {
    const grouped = {};
    events.forEach(e => (grouped[e.date] ??= []).push(e));
    const keys = Object.keys(grouped).sort();
    const rangeStart = new Date(cursor);
    rangeStart.setDate(rangeStart.getDate() - (rangeStart.getDay() + 6) % 7);
    const rangeEnd = new Date(rangeStart);
    rangeEnd.setDate(rangeEnd.getDate() + 5);
    const visible = keys.filter(k => parseDate(k).getDay() !== 0 && parseDate(k) >= rangeStart && parseDate(k) <= rangeEnd);
    $('#periodTitle').textContent = `Список · ${fmtDate(rangeStart)} — ${fmtDate(rangeEnd)}`;
    cal.innerHTML = visible.length
        ? visible.map(k => {
            const d = parseDate(k);
            const weekend = [0, 6].includes(d.getDay());
            return `<div class="listday ${weekend ? 'weekend-day' : ''}"><h3 class="${weekend ? 'weekend-date' : ''}">${WD[d.getDay()]}, ${fmtDate(d)}${weekend ? ' · ВЫХОДНОЙ' : ''}</h3>${grouped[k].map(eventHtml).join('')}</div>`;
        }).join('')
        : '<div class="empty">На выбранной неделе событий не найдено.</div>';
}

function move(n) {
    if (view === 'month') cursor.setMonth(cursor.getMonth() + n);
    else cursor.setDate(cursor.getDate() + 7 * n);
    render();
}

function exportICS(period) {
    const rangeStart = period === 'month'
        ? new Date(cursor.getFullYear(), cursor.getMonth(), 1)
        : new Date(cursor);
    rangeStart.setHours(0, 0, 0, 0);
    if (period === 'week') {
        rangeStart.setDate(rangeStart.getDate() - (rangeStart.getDay() + 6) % 7);
    }

    const rangeEnd = period === 'month'
        ? new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0)
        : new Date(rangeStart);
    if (period === 'week') rangeEnd.setDate(rangeEnd.getDate() + 5);

    const startKey = dateKey(rangeStart);
    const endKey = dateKey(rangeEnd);
    const events = shownEvents().filter(e =>
        e.date >= startKey &&
        e.date <= endKey &&
        parseDate(e.date).getDay() !== 0 &&
        e.start && /^\d{1,2}:\\d{2}$/.test(e.start)
    );
    if (!events.length) {
        alert('В выбранном периоде нет событий с корректным временем для экспорта.');
        return;
    }

    const filePrefix = 'ranepa-' + period + '-' + startKey;
    const stamp = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RANEPA Schedule//RU', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];

    events.forEach(e => {
        const dt = e.date.replaceAll('-', '');
        const [sh, sm] = e.start.split(':');
        const [eh, em] = (e.end && /^\d{1,2}:\\d{2}$/.test(e.end) ? e.end : e.start).split(':');
        const room = String(e.room || '').trim();
        const isOnline = /сдо|дистанц|онлайн|online|zoom|teams/i.test(room);
        const summary = room && !isOnline ? e.subject + ' — ауд. ' + room : e.subject;
        const location = isOnline ? 'СДО' : room ? 'Аудитория ' + room : 'Аудитория не указана';
        const desc = 'Преподаватель: ' + (e.teacher || 'не указан') + '\nАудитория: ' + (room || 'не указана') + '\nГруппа: ' + (e.groups || '');
        lines.push(
            'BEGIN:VEVENT',
            'UID:' + dt + '-' + sh + sm + '-' + encodeURIComponent(e.subject) + '@ranepa-schedule',
            'DTSTAMP:' + stamp(new Date()),
            'DTSTART;TZID=Europe/Moscow:' + dt + 'T' + sh.padStart(2, '0') + sm + '00',
            'DTEND;TZID=Europe/Moscow:' + dt + 'T' + eh.padStart(2, '0') + em + '00',
            'SUMMARY:' + icsEscape(summary),
            'LOCATION:' + icsEscape(location),
            'DESCRIPTION:' + icsEscape(desc),
            'END:VEVENT'
        );
    });
    lines.push('END:VCALENDAR');

    const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filePrefix + '.ics';
    a.click();
    URL.revokeObjectURL(a.href);
}

function icsEscape(s) {
    return String(s)
        .replace(/\\/g, '\\\\')
        .replace(/\r\n|\r|\n/g, '\\n')
        .replace(/,/g, '\\,')
        .replace(/;/g, '\\;');
}

// === Обработчики событий ===
document.querySelectorAll('.view').forEach(b => b.addEventListener('click', () => {
    view = b.dataset.view;
    document.querySelectorAll('.view').forEach(x => x.classList.toggle('active', x === b));
    render();
}));

$('#group').addEventListener('change', render);
$('#prev').onclick = () => move(-1);
$('#next').onclick = () => move(1);
$('#icsMonth').onclick = () => exportICS('month');
$('#icsWeek').onclick = () => exportICS('week');

$('#classesMode').onclick = () => setMode('classes');
$('#sessionMode').onclick = () => setMode('session');

function setMode(next) {
    mode = next;
    $('#classesMode').classList.toggle('active', mode === 'classes');
    $('#sessionMode').classList.toggle('active', mode === 'session');
    $('#classesMode').setAttribute('aria-pressed', String(mode === 'classes'));
    $('#sessionMode').setAttribute('aria-pressed', String(mode === 'session'));
    cursor = new Date();
    cursor.setHours(0, 0, 0, 0);
    render();
    if (mode === 'session' && !sessionData.events.length) loadSession();
}

$('#deviceToggle').onclick = () => {
    if (deviceMode === 'auto') deviceMode = 'phone';
    else if (deviceMode === 'phone') deviceMode = 'desktop';
    else deviceMode = 'auto';
    document.body.classList.remove('force-phone', 'force-desktop');
    if (deviceMode === 'phone') document.body.classList.add('force-phone');
    if (deviceMode === 'desktop') document.body.classList.add('force-desktop');
    $('#deviceToggleLabel').textContent = deviceMode === 'phone' ? 'Вид: Телефон' : deviceMode === 'desktop' ? 'Вид: ПК' : 'Вид: Авто';
    $('#deviceToggle').setAttribute('aria-label', 'Режим отображения: ' + (deviceMode === 'phone' ? 'Телефон' : deviceMode === 'desktop' ? 'ПК' : 'Авто') + '. Нажмите, чтобы изменить.');
    $('#deviceToggle').setAttribute('aria-pressed', String(deviceMode !== 'auto'));
    render();
};

async function loadData(force = false) {
    try {
        const r = await fetch('data/schedule.json' + (force ? '?t=' + Date.now() : ''), { cache: 'no-store' });
        if (!r.ok) throw Error('schedule.json not found');
        data = await r.json();
        localStorage.setItem('ranepa_schedule_backup', JSON.stringify(data));
        render();
    } catch (e) {
        const backup = localStorage.getItem('ranepa_schedule_backup');
        if (backup) {
            try {
                data = JSON.parse(backup);
                data.meta = data.meta || {};
                data.meta.offline_warning = true;
                showOfflineNotice();
                render();
                return;
            } catch {}
        }
        data = { events: [], meta: { error: true, check_summary: 'Не удалось загрузить расписание' }, history: [] };
        render();
    }
}

async function loadSession() {
    try {
        const r = await fetch('data/session.json?t=' + Date.now(), { cache: 'no-store' });
        if (!r.ok) throw Error('Файл data/session.json пока не создан');
        sessionData = await r.json();
        if (!Array.isArray(sessionData.events)) throw Error('В session.json отсутствует массив events');
    } catch (e) {
        sessionData = { events: [], meta: { error: true, error_message: e.message, source_url: SESSION_SOURCE } };
    }
    render();
}

loadData();

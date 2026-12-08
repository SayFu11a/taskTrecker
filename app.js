/* «Возвращение в профессию» — логика трекера */

const STORE_KEY = "vp-tracker-v1";

/* Версия сборки — видна в профиле. Менять вместе с VERSION в sw.js. */
const BUILD_LABEL = "сборка v55";

const DEFAULT_STATE = {
  days: {},        // legacy: старые уровни { "2026-11-04": { ulbi: "norm" } }, только для миграции
  modes: {},       // { "2026-11-04": "bad" | "norm" | "good" }
  gym: {},         // { "1": { mon: true, wed: false, fri: true } }
  week: 1,
  leetcode: [],    // [{ id, name, theme, diff, date }]
  hours: {},        // { "2026-11-04": { ulbi: 95, leetcode: 30 } } — единственный источник: минуты
  /* Когда минуты блока меняли в последний раз: { "2026-11-04": { ulbi: 1794000000000 } }.
     Без этого слияние «большее время побеждает» делало удаление невозможным:
     стёртые на компьютере 2 часа возвращались с телефона. */
  minAt: {},
  namaz: {},        // { "2026-11-06": { fajr: true, ... } } — отмеченные намазы
  namazOn: true,    // показывать блок намаза
  timer: null,      // legacy, не используется: таймер живёт в state.hours[дата][блок].timer
  scheduleView: "detail", // "detail" | "coarse"
  achievements: {}, // { id: ISO-дата открытия }
  meta: {},         // { "2026-11-04": timestamp последнего изменения } — для синка
  dayStartAt: {},   // { "2026-11-04": "2026-11-04T06:12:00.000Z" } первое рабочее действие дня, пишется один раз
  /* План на завтра: { "2026-11-04": { text, block, at, editedAt } }.
     Ключ — день, в который план записан; сам план — на следующий день.
     at — первая запись (по нему XP), editedAt — последняя правка. */
  dayPlan: {},
  /* Дата рождения для календаря недель жизни: { birth: "YYYY-MM-DD", at }.
     Пусто — не введена. Правится только через writeLife (wall.js). */
  life: {},
  /* Сундук дня. Правится только через writeRewards — там же отмечается,
     что настройки изменились и их надо отправить. */
  rewards: {
    items: [],      // [{ id, text, tier: "common" | "rare" }] — список для выбора
    itemsAt: 0,     // когда список меняли в последний раз (кто свежее, тот и прав)
    opened: {},     // { "2026-11-04": { id, text, tier, at, used } } — открытие дня целиком
  },
};

/* structuredClone есть не везде (Safari < 15.4) — без него падал весь трекер */
const cloneDeep = (obj) =>
  typeof structuredClone === "function"
    ? structuredClone(obj)
    : JSON.parse(JSON.stringify(obj));

let state = load();

/* Какие дни реально менялись на этом устройстве и ещё не ушли на сервер.
   Нужен, чтобы не отправлять все дни сразу: триггер days_touch переписывает
   updated_at у каждой строки, и потом не понять, что менялось.
   Живёт отдельно от state и переживает перезагрузку: пока не отправили,
   файл не трогаем. */
const DIRTY_KEY = "vp-tracker-dirty-days";

function loadDirtyDays() {
  try {
    const raw = JSON.parse(localStorage.getItem(DIRTY_KEY) || "null");
    return new Set(Array.isArray(raw) ? raw.filter((d) => typeof d === "string") : []);
  } catch {
    return new Set();
  }
}

let dirtyDays = loadDirtyDays();
let dirtyLoadedFromDisk = null;

/* В первый запуск новой версии список пуст, а на устройстве могли остаться
   дни, которые ещё не уехали на сервер (приложение жило без этого списка).
   Один раз помечаем изменёнными все локальные дни — их и отправит первый же
   проход. Дальше список ведём сами, поэтому повторно не срабатывает. */
const DIRTY_MIGRATED_KEY = "vp-tracker-dirty-migrated-v1";

function migrateDirtyDaysOnce() {
  try {
    if (localStorage.getItem(DIRTY_MIGRATED_KEY)) return 0;
    const dates = Object.keys((state && state.hours) || {}).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
    dates.forEach((d) => dirtyDays.add(d));
    if (dates.length) saveDirtyDays();
    localStorage.setItem(DIRTY_MIGRATED_KEY, "1");
    return dates.length;
  } catch {
    return 0;
  }
}

function saveDirtyDays() {
  try {
    localStorage.setItem(DIRTY_KEY, JSON.stringify([...dirtyDays]));
  } catch {
    /* ignore */
  }
}

/* Пометить день изменённым. Тихо — без записи в хранилище, если он уже в списке. */
function markDayDirty(dateKey) {
  if (!dateKey) return;
  const v = (dirtyVersion.get(dateKey) || 0) + 1;
  dirtyVersion.set(dateKey, v);
  if (dirtyDays.has(dateKey)) return;
  dirtyDays.add(dateKey);
  saveDirtyDays();
}

/* Снять дни с учёта после успешной отправки — но только если за время
   запроса день не правили снова. Без версий получалась потеря правки:
   стоп таймера приходил, пока уходил предыдущий пуш, отметка снималась
   по старому ответу, и 40 минут оставались жить только на устройстве. */
const dirtyVersion = new Map();

function dirtyDaysVersion() {
  return Object.fromEntries(dirtyVersion);
}

/* Снять дни с учёта после успешной отправки (версия — снимок на момент
   отправки, см. dirtyDaysVersion). */
function clearDirtyDays(list, sentVersions) {
  let changed = false;
  (list || []).forEach((d) => {
    /* за время запроса день правили заново — оставляем его в списке */
    if (sentVersions && dirtyVersion.has(d) && sentVersions[d] !== dirtyVersion.get(d)) return;
    if (dirtyDays.delete(d)) {
      changed = true;
      dirtyVersion.delete(d);
    }
  });
  if (changed) saveDirtyDays();
}

/* Всё, что пришло с сервера, тоже считается изменённым: иначе слияние
   изменило бы минуты локально, а на сервер это не уехало бы. */
function takeDirtyDates() {
  return dirtyDays;
}

/* ─────────── таймер ───────────
   Таймер живёт в тех же данных, что и время: state.hours[дата][блок] = { min, timer }.
   timer.startedAt — обычный ISO-таймстемп (как updated_at в базе). Тикающее время
   нигде не хранится, оно всегда считается как now − startedAt. Поэтому перезагрузка,
   закрытие страницы и синхронизация ничего не сбрасывают. */

/* Запись блока: { min, timer }. Число минут — старый формат, понимаем и его. */
function blockRecord(dateKey, blockId) {
  const day = (state.hours || {})[dateKey];
  const rec = day ? day[blockId] : null;
  if (rec === undefined || rec === null) return { min: 0, timer: null, stoppedAt: null, minAt: 0 };
  if (typeof rec === "number") return { min: rec, timer: null, stoppedAt: null, minAt: 0 };
  const at = Number(rec.minAt) || (typeof state !== "undefined" && state.minAt ? Number((state.minAt[dateKey] || {})[blockId]) : 0) || 0;
  return { min: Number(rec.min) || 0, timer: rec.timer || null, stoppedAt: rec.stoppedAt || null, minAt: at };
}

/* Идущий таймер по блоку: { startedAt, startedAtIso } или null. */
function timerFor(dateKey, blockId) {
  const t = blockRecord(dateKey, blockId).timer;
  if (!t || !t.startedAt) return null;
  const ts = new Date(t.startedAt).getTime();
  if (!Number.isFinite(ts)) return null;
  return { startedAt: ts, startedAtIso: new Date(ts).toISOString() };
}

/* Все идущие таймеры — по всем дням и блокам. */
function runningTimers() {
  const out = [];
  Object.keys(state.hours || {}).forEach((dateKey) => {
    const day = state.hours[dateKey] || {};
    Object.keys(day).forEach((blockId) => {
      const t = timerFor(dateKey, blockId);
      if (t) out.push({ date: dateKey, block: blockId, startedAt: t.startedAt, startedAtIso: t.startedAtIso });
    });
  });
  return out;
}

/* Единственное место, где пишутся минуты дня. Идущий таймер сохраняется. */
function writeMinutes(dateKey, blockId, minutes, opts) {
  if (!state.hours) state.hours = {};
  const day = state.hours[dateKey] || (state.hours[dateKey] = {});
  const next = Math.max(0, Math.round(minutes || 0));
  const prev = blockRecord(dateKey, blockId);
  const timer = prev.timer;

  /* Каждое изменение минут получает отметку времени. Именно по ней, а не по
     «у кого больше», синхронизация решает, чья правка свежее. Иначе минус
     на компьютере проигрывал телефону, и стёртые часы возвращались. */
  /* Отметка всегда идёт вперёд: правка, сделанная сразу после другой, должна
     быть строго новее, иначе при слиянии могли остаться прежние минуты. */
  const prevAt = prev.minAt || 0;
  let at = opts && Number.isFinite(opts.at) ? opts.at : stampNow();
  if (at <= prevAt) at = prevAt + 1;
  touchMinutes(dateKey, blockId, at);

  if (timer) day[blockId] = { min: next, timer, minAt: at };
  else if (prev.stoppedAt) day[blockId] = { min: next, stoppedAt: prev.stoppedAt, minAt: at };
  else day[blockId] = { min: next, minAt: at };
  if (!Object.keys(day).length) delete state.hours[dateKey];

  /* день всё равно считается изменённым — mode и прочее едут вместе с ним */
  if (!opts || !opts.quiet) touchDay(dateKey);
  save(dateKey);
}

/* Отметка изменения минут блока. Время серверное (если знаем поправку),
   чтобы часы устройства не решали, чья правка новее. */
function touchMinutes(dateKey, blockId, atMs) {
  if (!state.minAt) state.minAt = {};
  const day = state.minAt[dateKey] || (state.minAt[dateKey] = {});
  const at = Number.isFinite(atMs) ? atMs : stampNow();
  day[blockId] = at;
  return at;
}

/* Включить/выключить таймер блока, не трогая записанные минуты.
   При остановке остаётся отметка stoppedAt: по ней видно, что таймер
   выключили, а не «он ещё не дошёл до другого устройства». Без неё
   слияние с сервером не могло отличить «остановлен» от «не отправлен». */
function setBlockTimer(dateKey, blockId, startedAtIso) {
  if (!state.hours) state.hours = {};
  const day = state.hours[dateKey] || (state.hours[dateKey] = {});
  const prev = blockRecord(dateKey, blockId);
  const min = prev.min;
  /* byServer — отметку поставил сервер: такую нельзя сравнивать с локальными
     часами, а «остановкой» её гасит только ответ сервера */
  const mark = prev.timer && prev.timer.byServer;
  /* minAt переживает и старт, и стоп: без него запись уходит на сервер
     «правкой без отметки», и слияние не знает, чья версия новее — могло
     вернуть 0 минут или, наоборот, затереть 40. */
  const at = prev.minAt || 0;
  const stamp = { ...(at ? { minAt: at } : {}) };
  if (!min && !startedAtIso) {
    /* пустой блок: и минуты ноль, и таймер выключен — держим только отметку */
    day[blockId] = { min: 0, stoppedAt: new Date().toISOString(), ...stamp };
  } else {
    day[blockId] = startedAtIso
      ? { min, timer: mark ? { startedAt: startedAtIso, byServer: true } : { startedAt: startedAtIso }, ...stamp }
      : { min, stoppedAt: new Date().toISOString(), ...stamp };
  }
  if (!Object.keys(day).length) delete state.hours[dateKey];
  touchDay(dateKey);
  save(dateKey);
}

/* Больше 12 часов подряд — это забытый таймер: пишем максимум 12 ч и говорим вслух. */
const TIMER_MAX_MIN = 12 * 60;

/* Пока идёт загрузка (миграции, обрезка забытых таймеров) — пишем только
   в localStorage: экран ещё не собран, render-функции трогать нельзя. */
var booting = true;

/* ── Однократная миграция старых данных: уровни в state.days и одиночный state.timer.
   Старые «отмечено» не теряем. */
(function migrateOldData() {
  let moved = 0;

  if (!state.hoursMigratedV1) {
    Object.keys(state.days || {}).forEach((date) => {
      const blocks = state.days[date] || {};
      Object.keys(blocks).forEach((id) => {
        const level = blocks[id];
        if (!LEVEL_ORDER[level]) return;
        const need = minutesForLevel(id, level);
        if (!blockRecord(date, id).min && need) {
          state.hours[date] = state.hours[date] || {};
          state.hours[date][id] = { min: need };
          moved++;
        }
      });
    });
    delete state.days;
    state.hoursMigratedV1 = true;
  }

  /* Одиночный таймер { block, date, startedAt } переезжает в свой блок. */
  if (state.timer && state.timer.block && state.timer.startedAt) {
    const d = state.timer.date || todayKey();
    const id = state.timer.block;
    if (!timerFor(d, id)) {
      const ts = new Date(state.timer.startedAt).getTime();
      if (Number.isFinite(ts)) {
        state.hours[d] = state.hours[d] || {};
        const min = blockRecord(d, id).min;
        state.hours[d][id] = { min, timer: { startedAt: new Date(ts).toISOString() } };
      }
    }
  }
  delete state.timer;

  /* Забытый таймер (страница закрыта вчера) не должен записать сутки. */
  runningTimers()
    .filter((t) => Date.now() - t.startedAt > TIMER_MAX_MIN * 60000)
    .forEach((t) => {
      const rec = blockRecord(t.date, t.block);
      const add = Math.min(Math.round((Date.now() - t.startedAt) / 60000), TIMER_MAX_MIN);
      setBlockTimer(t.date, t.block, null);
      writeMinutes(t.date, t.block, rec.min + add);
      setTimeout(() => {
        toast(`Таймер по «${blockName(t.block)}» шёл слишком долго — записал ${fmtMinutes(add)}. Проверь время.`);
      }, 1200);
    });

  /* Разово: всё, что есть на устройстве, считаем неотправленным. */
  const migrated = typeof migrateDirtyDaysOnce === "function" ? migrateDirtyDaysOnce() : 0;
  if (migrated) console.log("Дней помечено изменёнными при обновлении:", migrated);

  saveLocalOnly();
  if (moved) console.log("Мигрировано отметок в минуты:", moved);
  booting = false;
})();

/* ─────────────── утилиты ─────────────── */

function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return cloneDeep(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    return normalizeStateHours({ ...cloneDeep(DEFAULT_STATE), ...parsed });
  } catch {
    return cloneDeep(DEFAULT_STATE);
  }
}

/* Данные блока в хранилище приводим к одному виду: { min, timer? }.
   Страховка от «обновил страницу — время пропало»: читаем и старые числа,
   и старые уровни, чтобы ничего не потерять. */
function normalizeStateHours(st) {
  const out = {};
  const src = st.hours || {};
  Object.keys(src).forEach((date) => {
    const day = src[date];
    if (!day || typeof day !== "object") return;
    const norm = {};
    Object.keys(day).forEach((id) => {
      const rec = day[id];
      if (typeof rec === "number") {
        if (rec > 0) norm[id] = { min: rec };
        return;
      }
      if (!rec || typeof rec !== "object") return;
      const min = Number(rec.min) || 0;
      let timer = null;
      if (rec.timer && rec.timer.startedAt) {
        const ts = new Date(rec.timer.startedAt).getTime();
        if (Number.isFinite(ts)) {
          timer = { startedAt: new Date(ts).toISOString() };
          if (rec.timer.byServer) timer.byServer = true;
        }
      }
      let stoppedAt = null;
      if (!timer && rec.stoppedAt) {
        const st = new Date(rec.stoppedAt).getTime();
        if (Number.isFinite(st)) stoppedAt = new Date(st).toISOString();
      }
      const minAt = Number(rec.minAt) || 0;
      if (min > 0 || timer || stoppedAt || minAt) {
        const rec2 = { min };
        if (timer) rec2.timer = timer;
        else if (stoppedAt) rec2.stoppedAt = stoppedAt;
        if (minAt) rec2.minAt = minAt;
        norm[id] = rec2;
        if (minAt) {
          st.minAt = st.minAt || {};
          st.minAt[date] = st.minAt[date] || {};
          st.minAt[date][id] = minAt;
        }
      }
    });
    if (Object.keys(norm).length) out[date] = norm;
  });
  st.hours = out;
  return st;
}

/* Запись только в браузер — используется синхронизацией, чтобы не было цикла. */
function saveLocalOnly() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch (e) {
    console.warn("Не удалось сохранить", e);
  }
}

/* Отметка правки по серверным часам — для тех мест, где правка должна
   победить чужие. Нужна, потому что часы устройства могут врать: телефон,
   отстающий на 5 часов, иначе проигрывал бы любому старому пушу. */
function stampNow() {
  return typeof srvNowMs === "function" ? srvNowMs() : Date.now();
}

function save(dirtyDate) {
  /* метка «старт дня» должна попасть в localStorage вместе со всем остальным,
     поэтому ставим её ДО saveLocalOnly */
  if (!booting && typeof noteDayStart === "function") noteDayStart();
  saveLocalOnly();
  if (booting) return;
  /* Какой день менялся — знает вызывающий (writeMinutes, setBlockTimer и т.п.).
     Без явного указания отмечаем выбранный день: он и есть тот, что правят. */
  if (typeof markDayDirty === "function") markDayDirty(dirtyDate || selectedDate);
  /* соседние вкладки читают то же хранилище — говорим им, что данные сменились */
  if (typeof tabAnnounce === "function") tabAnnounce("save");
  if (typeof refreshAchievements === "function") refreshAchievements();
  if (typeof syncSoon === "function") syncSoon();
}

function todayKey() {
  const d = new Date();
  return keyOf(d);
}

/* Дата позже сегодняшней. Сравнение строк безопасно: формат YYYY-MM-DD
   сортируется лексикографически так же, как календарно. */
function isFutureDate(key) {
  return typeof key === "string" && key > todayKey();
}

function keyOf(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function dateOf(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/* ─────────── время: минуты ↔ «1 ч 20 мин» ─────────── */

function fmtMinutes(min) {
  const m = Math.max(0, Math.round(min || 0));
  if (!m) return "0 мин";
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (!h) return `${rest} мин`;
  if (!rest) return `${h} ч`;
  return `${h} ч ${rest} мин`;
}

/* Компактно — для плашек и итогов: «2:35» */
function fmtShort(min) {
  const m = Math.max(0, Math.round(min || 0));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

/* Разбор ручного ввода: «45», «-15», «1.5» (=90 мин), «1,5», «1 ч 30», «1:30». */
function parseMinutesInput(raw) {
  const text = String(raw == null ? "" : raw).trim().toLowerCase().replace(",", ".");
  if (!text) return null;
  const sign = text.startsWith("-") ? -1 : 1;

  const colon = text.match(/^[+-]?(\d+):(\d{1,2})$/);
  if (colon) return sign * (parseInt(colon[1], 10) * 60 + parseInt(colon[2], 10));

  const minutesWord = text.match(/^[+-]?(\d+(?:\.\d+)?)\s*(?:мин[а-я]*|м|m)$/);
  if (minutesWord) return sign * Math.round(parseFloat(minutesWord[1]));

  const hoursWithMin = text.match(/^[+-]?(\d+(?:\.\d+)?)\s*(?:ч|час[а-я]*|h)\s*(\d+)?\s*(?:мин[а-я]*|м|m)?$/);
  if (hoursWithMin) {
    const h = Math.abs(parseFloat(hoursWithMin[1]));
    const m = hoursWithMin[2] ? parseInt(hoursWithMin[2], 10) : Math.round((h % 1) * 60);
    return sign * Math.round(Math.floor(h) * 60 + m);
  }

  const plain = text.match(/^[+-]?(\d+(?:\.\d+)?)$/);
  if (plain) {
    const v = Math.abs(parseFloat(plain[1]));
    /* целое до 12 — считаем минутами («45»), дробное или «10» — часами? Нет:
       «45» это минуты, «1.5» — часы. Целое ≥ 13 тоже минуты. */
    if (v % 1 !== 0) return sign * Math.round(v * 60);
    return sign * Math.round(v);
  }
  return null;
}

/* «чч:мм» по таймстемпу — подсказка «идёт с 14:05» */
function hhmm(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/* Минуты блока в хранилище: число (старый формат) или { min, timer }. */
function blockMinutes(rec) {
  if (rec === undefined || rec === null) return 0;
  if (typeof rec === "number") return rec;
  return Number(rec.min) || 0;
}

/* Записанные минуты — без идущего таймера. Именно это уходит в базу. */
function savedMinutesFor(dateKey, blockId) {
  const day = (state.hours || {})[dateKey] || {};
  if (!blockId) return Object.keys(day).reduce((sum, id) => sum + blockMinutes(day[id]), 0);
  return blockMinutes(day[blockId]);
}

/* Сколько сейчас тикает по блоку (незаписанные минуты).
   Если таймер поставил сервер — считаем по его часам: телефон со сбитым
   временем иначе показывал лишние часы и записывал их в минуты. */
/* Полночь, следующая за днём D, по местным часам — верхняя граница таймера.
   Таймер с дня D не идёт в D+1: в 00:00 его время останавливается.
   Считаем через календарную дату, а не «+24 часа», чтобы переход на летнее
   время не сдвигал границу. */
function dayEndMs(dateKey) {
  const d = dateOf(dateKey);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
}

function runningMinutesFor(dateKey, blockId) {
  const t = timerFor(dateKey, blockId);
  if (!t) return 0;
  const rec = blockRecord(dateKey, blockId);
  const byServer = rec.timer && rec.timer.byServer && typeof srvNowMs === "function";
  const now = byServer ? srvNowMs() : Date.now();
  /* Потолок — полночь дня, к которому относится таймер. Без него забытый
     на сутки таймер показывал «1440 мин» и в статистику шли сутки работы. */
  const end = dayEndMs(dateKey);
  const capped = Math.min(now, end);
  return Math.max(0, Math.floor((capped - t.startedAt) / 60000));
}

/* Минуты «как есть сейчас»: записанные + тикающий таймер.
   Отсюда считается всё, что видит человек: уровни, прогресс, плашки. */
function hoursFor(dateKey, blockId) {
  const saved = savedMinutesFor(dateKey, blockId);
  if (!blockId) {
    const day = (state.hours || {})[dateKey] || {};
    return saved + Object.keys(day).reduce((sum, id) => sum + runningMinutesFor(dateKey, id), 0);
  }
  return saved + runningMinutesFor(dateKey, blockId);
}

/* Что показать как «уровень»: считается из минут, отдельно не хранится. */
function levelOf(dateKey, blockId) {
  return levelFromMinutes(blockId, hoursFor(dateKey, blockId));
}

/* Старое хранилище: { ulbi: "norm" } → { ulbi: 120 } по порогам блока. */
function hoursFromLegacyLevels(blocks) {
  const out = {};
  Object.keys(blocks || {}).forEach((id) => {
    const level = blocks[id];
    const need = LEVEL_ORDER[level] ? minutesForLevel(id, level) : 0;
    if (need) out[id] = { min: need };
  });
  return out;
}

/* «Отметить уровень» = поставить ровно столько минут, сколько нужно порогу.
   Если по блоку идёт таймер — сначала забираем его тикающее время,
   иначе оно потеряется. */
function setBlockMinutes(dateKey, blockId, minutes) {
  if (timerFor(dateKey, blockId)) stopTimer(dateKey, blockId);
  writeMinutes(dateKey, blockId, minutes);
}

function addHours(dateKey, blockId, deltaMin) {
  /* Проверка здесь, а не только на кнопке: addHours зовут и уровни
     («догнать порог»), и ручной ввод — мимо неё правка не пройдёт. */
  if (!canEditHours(dateKey)) {
    denyEdit(dateKey, "Часы");
    return false;
  }
  if (timerFor(dateKey, blockId)) stopTimer(dateKey, blockId);
  writeMinutes(dateKey, blockId, savedMinutesFor(dateKey, blockId) + deltaMin);
  return true;
}


function startTimer(blockId) {
  if (!canStartTimer(selectedDate)) {
    denyEdit(selectedDate, "Таймер");
    return;
  }
  const running = runningTimers();
  if (running.length) {
    toast(`Уже идёт таймер: «${blockName(running[0].block)}». Сначала останови его.`);
    return;
  }
  /* Старт фиксирует сервер: его отметка одна для всех устройств.
     Без сети ставим обычную отметку — таймер продолжит работать локально. */
  const baseMin = savedMinutesFor(selectedDate, blockId);
  if (typeof timerStartRemote === "function") timerStartRemote(blockId, selectedDate, baseMin);
  setBlockTimer(selectedDate, blockId, new Date().toISOString());
  if (typeof tabAnnounce === "function") tabAnnounce("start", { date: selectedDate, block: blockId });
  renderAll();
  toast(`Таймер пошёл: ${blockName(blockId)}`);
  play("tick");
}

/* Стоп: тикающее время переезжает в записанные минуты.
   Если таймер серверный — минуты считает база и сама пишет их в день,
   локально мы только гасим отметку (иначе «+5 часов» со сбитых часов
   телефона попали бы в минуты навсегда).

   Порядок важен. Раньше отметка гасилась сразу, экран перерисовывался
   с нулём, а минуты с сервера приходили через 0,2–1 с и писались в данные
   без перерисовки — человек видел 0 при записанных 40. Теперь:
   1) просим сервер остановить таймер (он считается по серверным часам);
   2) когда ответ пришёл — пишем минуты и перерисовываем экран;
   3) если сервер молчит или ответил ошибкой — падаем в локальную остановку:
      считаем натикавшее по серверным часам и пишем сами, без двойного счёта.
   Пока идёт запрос, отметка в state остаётся серверной: guard в timersync.js
   (srvStopInFlight) не даёт фоновой сверке вернуть её обратно. */
function stopTimer(dateKey, blockId) {
  /* Второй клик по «стоп», пока ответ сервера в пути: таймер уже не наш,
     и повторный timer_stop вернул бы «нет таймера» — с ложным тостом
     «Меньше минуты». Просто игнорируем. */
  if (typeof srvStopInFlight !== "undefined" && srvStopInFlight) return;
  const targets = [];
  if (blockId) targets.push({ date: dateKey || selectedDate, block: blockId });
  else runningTimers().forEach((t) => targets.push({ date: t.date, block: t.block }));
  if (!targets.length) return;

  const isServer = ({ date, block }) => {
    const rec = blockRecord(date, block);
    return !!(rec.timer && rec.timer.byServer);
  };
  const serverTargets = targets.filter(isServer);
  const localTargets = targets.filter((t) => !isServer(t));

  /* ── серверные: спрашиваем базу, она вернёт посчитанные минуты ── */
  if (serverTargets.length && typeof timerStopRemote === "function") {
    const askedAt = typeof srvNowMs === "function" ? srvNowMs() : Date.now();
    Promise.resolve(timerStopRemote())
      .then((res) => {
        if (res && res.stopped) {
          /* Остальные цели (если стоп нажали без блока) просто гасим:
             сервер вернул тот таймер, который у него шёл. */
          serverTargets.forEach(({ date, block }) => {
            if (date !== res.date || block !== res.block) setBlockTimer(date, block, null);
          });
          /* Минуты посчитала база — сразу переносим их в состояние. Иначе
             ближайший пуш отправил бы на сервер старое (меньшее) число
             и затёр то, что уже записано. */
          if (Number.isFinite(Number(res.min)) && res.date && res.block) {
            /* отметка правки — из ответа базы, чтобы наше число минут было
               свежее любых старых копий на других устройствах */
            const at = Number(res.min_at) || (typeof srvNowMs === "function" ? srvNowMs() : Date.now());
            setBlockTimer(res.date, res.block, null);
            touchMinutes(res.date, res.block, at);
            writeMinutes(res.date, res.block, Number(res.min), { at });
          }
          if (typeof tabAnnounce === "function") tabAnnounce("stop", { date: res.date, block: res.block });
          if (Number(res.elapsed_min) >= 1) {
            toast(`Записано ${fmtMinutes(res.elapsed_min)}.`);
            play("markGood");
          } else {
            toast("Меньше минуты — не записал.");
          }
          /* Главное в этой правке: экран обязан показать то, что записала база. */
          renderAll();
          return;
        }
        /* Сервер молчит или ответил «нет таймера» — останавливаем сами.
           Минуты считаем по серверным часам: часы устройства могут врать. */
        let total = 0;
        serverTargets.forEach(({ date, block }) => {
          const rec = blockRecord(date, block);
          let min = Math.max(0, Math.floor((askedAt - (timerFor(date, block) || { startedAt: askedAt }).startedAt) / 60000));
          if (min > TIMER_MAX_MIN) min = TIMER_MAX_MIN;
          setBlockTimer(date, block, null);
          writeMinutes(date, block, rec.min + min);
          total += min;
        });
        if (total >= 1) toast(`Записано ${fmtMinutes(total)}. Сервер не ответил — сохранил по своим часам.`);
        else toast("Меньше минуты — не записал.");
        renderAll();
      })
      .catch(() => {
        /* Сюда попадать не должны (timerStopRemote глотает ошибки сам),
           но лучше остановить локально, чем оставить таймер висеть. */
        serverTargets.forEach(({ date, block }) => {
          const rec = blockRecord(date, block);
          const t = timerFor(date, block);
          const min = t ? Math.max(0, Math.floor((askedAt - t.startedAt) / 60000)) : 0;
          setBlockTimer(date, block, null);
          writeMinutes(date, block, rec.min + Math.min(min, TIMER_MAX_MIN));
        });
        renderAll();
      });
    return;
  }

  /* ── локальные (офлайн или старые данные): считаем сами ── */
  let total = 0;
  localTargets.forEach(({ date, block }) => {
    const t = timerFor(date, block);
    if (!t) return;
    let min = Math.round((Date.now() - t.startedAt) / 60000);
    const rec = blockRecord(date, block);
    if (min > TIMER_MAX_MIN) {
      min = TIMER_MAX_MIN;
      toast("Таймер шёл больше 12 часов — записал 12 ч. Похоже, забыл остановить.");
    }
    setBlockTimer(date, block, null);
    if (min >= 1) {
      writeMinutes(date, block, rec.min + min);
      total += min;
    } else {
      writeMinutes(date, block, rec.min);
    }
  });

  if (localTargets.length) {
    if (total >= 1) {
      toast(`Записано ${fmtMinutes(total)}.`);
      play("markGood");
    } else {
      toast("Меньше минуты — не записал.");
    }
    if (typeof tabAnnounce === "function") {
      tabAnnounce("stop", targets.length === 1 ? { date: targets[0].date, block: targets[0].block } : {});
    }
  }

  renderAll();
}

/* выбранная дата — объявляем до всего, что её читает */
var selectedDate = todayKey();

function blockName(id) {
  const b = BLOCKS.find((x) => x.id === id);
  return b ? b.name : id;
}

function shiftDay(key, delta) {
  const d = dateOf(key);
  d.setDate(d.getDate() + delta);
  return keyOf(d);
}

/* понедельник = 0 */
function weekdayIndex(key) {
  return (dateOf(key).getDay() + 6) % 7;
}

const humanDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", weekday: "long" });
const DATE_FMT = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" });

function el(tag, cls, html) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html !== undefined) n.innerHTML = html;
  return n;
}

let toastTimer;
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2400);
}

/* Данные дня = минуты по блокам. Отдельного «уровня» в базе больше нет. */
/* Отметка времени изменения дня — по ней синхронизация решает,
   чья версия свежее (телефон или компьютер). */
function touchDay(key) {
  if (!state.meta) state.meta = {};
  state.meta[key] = stampNow();
}

function modeFor(key) {
  return state.modes[key] || "norm";
}

/* ─────────────── дневной чек-лист ─────────────── */

const blocksRoot = document.getElementById("blocks");
const tipsState = new Set();

function renderBlocks() {
  blocksRoot.innerHTML = "";

  BLOCKS.forEach((b) => {
    const future = isFutureDate(selectedDate);
    const minutes = hoursFor(selectedDate, b.id);
    const lvl = levelFromMinutes(b.id, minutes);
    const card = el("div", "block" + (lvl ? " done" : "") + (future ? " future" : ""));
    card.dataset.id = b.id;
    card.dataset.level = lvl || "";

    const top = el("div", "block-top");
    top.innerHTML = `
      <div class="block-icon">${b.icon}</div>
      <div class="block-info">
        <div class="block-name">${b.name}</div>
        <div class="block-desc">${b.desc}</div>
      </div>`;

    /* Плашки уровней — индикатор, а не отдельная отметка.
       Загораются сами, когда минут набралось на порог. Клик ставит время. */
    const pick = el("div", "level-pick");
    const order = ["min", "norm", "max"];
    const reached = lvl ? LEVEL_ORDER[lvl] : 0;

    order.forEach((level) => {
      const isOn = reached >= LEVEL_ORDER[level];
      const isCurrent = lvl === level;
      const btn = el(
        "button",
        "level-btn" + (isOn ? " on" : "") + (isCurrent ? " current" : ""),
        `${LEVEL_LABEL[level]}<small>${b[level]}</small>`
      );
      btn.dataset.lvl = level;
      btn.type = "button";
      btn.title =
        `Поставить ${fmtMinutes(minutesForLevel(b.id, level))} — от этого загорится «${LEVEL_LABEL[level].toLowerCase()}»`;

      btn.addEventListener("click", () => {
        const need = minutesForLevel(b.id, level);
        /* Считаем заново в момент клика: пока карточка висела, мог идти таймер
           или время прийти с другого устройства. Старое значение здесь врёт. */
        const nowMin = hoursFor(selectedDate, b.id);
        /* Никогда не отнимаем время: если его уже больше порога — просто говорим об этом.
           Иначе «минимум» затирал бы реальные 2 часа работы. */
        if (nowMin >= need) {
          if (timerFor(selectedDate, b.id)) stopTimer(selectedDate, b.id);
          const lvlNow = levelFromMinutes(b.id, hoursFor(selectedDate, b.id));
          toast(`«${b.name}»: уже ${fmtMinutes(hoursFor(selectedDate, b.id))} — это ${LEVEL_LABEL[lvlNow].toLowerCase()}.`);
          renderAll();
          return;
        }
        /* Догоняем до порога: если таймер идёт, addHours сначала его остановит
           и запишет натикавшее. */
        const delta = need - nowMin;
        addHours(selectedDate, b.id, delta);
        const after = levelFromMinutes(b.id, hoursFor(selectedDate, b.id));
        renderAll();
        play(level === "min" ? "mark" : "markGood");
        if (isFutureDate(selectedDate)) {
          toast("Отмечено на будущую дату. Пока этот день не наступил, статистика считает его закрытым.");
          return;
        }
        const msgs = {
          min: "Минимум засчитан. Этого уже достаточно.",
          norm: "Норма дня. Хорошая работа.",
          max: "Максимум — сильно. Но не превращай это в норму.",
        };
        toast(msgs[after || level]);
      });
      pick.appendChild(btn);
    });

    top.appendChild(pick);
    card.appendChild(top);

    const toggle = el("button", "tips-toggle", tipsState.has(b.id) ? "скрыть подсказки" : "что делать →");
    toggle.type = "button";
    const tips = el("ul", "block-tips" + (tipsState.has(b.id) ? " open" : ""));
    tips.innerHTML = b.tips.map((t) => `<li>${t}</li>`).join("");
    toggle.addEventListener("click", () => {
      const open = tips.classList.toggle("open");
      toggle.textContent = open ? "скрыть подсказки" : "что делать →";
      if (open) tipsState.add(b.id);
      else tipsState.delete(b.id);
    });

    /* ── учёт времени: своя строка под уровнями, не мешает им ── */
    card.appendChild(renderTimeRow(b));

    const meta = el("div", "block-meta");
    meta.style.cssText = "display:flex;align-items:center;margin-top:8px";
    meta.appendChild(toggle);
    card.appendChild(meta);
    card.appendChild(tips);

    blocksRoot.appendChild(card);
  });
}

/* Строка «сколько реально потратил» + быстрые кнопки и таймер.
   Держим одной полосой: на телефоне она переносится, на десктопе — в ряд. */
function renderTimeRow(b) {
  const row = el("div", "time-row");
  /* hoursFor уже включает идущий таймер — отдельно его не прибавляем */
  const shown = hoursFor(selectedDate, b.id);
  const timer = timerFor(selectedDate, b.id);
  const running = Boolean(timer);

  const value = el("div", "time-value" + (shown ? " has" : "") + (running ? " ticking" : ""),
    fmtMinutes(shown));
  value.title = running
    ? "Идёт таймер с " + hhmm(timer.startedAt) + ". Нажми «стоп», чтобы записать."
    : "Сколько реально потрачено на этот блок";

  const quick = el("div", "time-quick");
  const hoursLocked = !canEditHours(selectedDate);
  const hoursHint = dayMode(selectedDate) === "future"
    ? "Будущий день — только просмотр"
    : "Часы в этом дне менять нельзя";

  /* «−» убирает четверть часа: часы правятся в прошлом дне, и убрать
     лишнее так же важно, как добавить. */
  const minusBtn = el("button", "time-btn", "−15 мин");
  minusBtn.type = "button";
  minusBtn.title = "Убрать 15 минут";
  lockBtn(minusBtn, hoursLocked, hoursHint);
  minusBtn.addEventListener("click", () => {
    if (!canEditHours(selectedDate)) return denyEdit(selectedDate, "Часы");
    addHours(selectedDate, b.id, -15);
    renderAll();
    play("tick");
    toast(`${b.name}: −15 мин. Всего ${fmtMinutes(hoursFor(selectedDate, b.id))}.`);
  });
  quick.appendChild(minusBtn);

  [15, 30, 60].forEach((min) => {
    const btn = el("button", "time-btn", "+" + (min === 60 ? "1 ч" : min + " мин"));
    btn.type = "button";
    lockBtn(btn, hoursLocked, hoursHint);
    btn.addEventListener("click", () => {
      if (!canEditHours(selectedDate)) return denyEdit(selectedDate, "Часы");
      addHours(selectedDate, b.id, min);
      renderAll();
      play("tick");
      toast(`${b.name}: +${fmtMinutes(min)}. Всего ${fmtMinutes(hoursFor(selectedDate, b.id))}.`);
    });
    quick.appendChild(btn);
  });

  /* ручной ввод — по клику раскрывается поле, чтобы не занимать место всегда */
  const manualBtn = el("button", "time-btn time-btn-ghost", "своё");
  manualBtn.type = "button";
  manualBtn.title = "Ввести своё время";
  lockBtn(manualBtn, hoursLocked, hoursHint);
  manualBtn.addEventListener("click", () => {
    if (!canEditHours(selectedDate)) return denyEdit(selectedDate, "Часы");
    const input = prompt("Сколько минут записать?\nМожно с минусом, чтобы убрать: -15\nМожно в часах: 1.5 = 90 минут", "45");
    if (input === null) return;
    const min = parseMinutesInput(input);
    if (min === null || min === 0) {
      toast("Не понял число. Напиши 45, -15 или 1.5 (часа).");
      return;
    }
    addHours(selectedDate, b.id, min);
    renderAll();
    play(min > 0 ? "mark" : "tick");
    toast(`${b.name}: ${min > 0 ? "+" : ""}${min} мин. Всего ${fmtMinutes(hoursFor(selectedDate, b.id))}.`);
  });
  quick.appendChild(manualBtn);

  const timerBtn = el("button", "time-btn time-start" + (running ? " running" : ""), running ? "■ стоп" : "▶ старт");
  timerBtn.type = "button";
  timerBtn.title = running ? "Остановить таймер" : "Запустить таймер для этого блока";
  /* Стоп идущего таймера доступен всегда: он мог идти с прошлого дня,
     и человек вправе его остановить. Запуск — только в сегодняшнем дне. */
  if (!running) {
    lockBtn(timerBtn, !canStartTimer(selectedDate), "Таймер работает только в сегодняшнем дне");
  }
  timerBtn.addEventListener("click", () => {
    if (running) return stopTimer(selectedDate, b.id);
    if (!canStartTimer(selectedDate)) {
      toast("Таймер работает только в сегодняшнем дне.");
      return;
    }
    startTimer(b.id);
  });

  const clearBtn = el("button", "time-btn time-btn-ghost time-clear", "обнулить");
  clearBtn.type = "button";
  clearBtn.title = "Обнулить часы в этом блоке";
  lockBtn(clearBtn, hoursLocked, hoursHint);
  clearBtn.addEventListener("click", () => {
    if (!canEditHours(selectedDate)) return denyEdit(selectedDate, "Часы");
    if (timerFor(selectedDate, b.id)) stopTimer(selectedDate, b.id);
    writeMinutes(selectedDate, b.id, 0);
    renderAll();
    play("tick");
    toast(`${b.name}: часы обнулены.`);
  });
  quick.appendChild(clearBtn);

  const right = el("div", "time-right");
  right.appendChild(quick);
  right.appendChild(timerBtn);

  row.appendChild(el("span", "time-label", "⏱"));
  row.appendChild(value);
  row.appendChild(right);

  /* таймер, идущий в другом блоке, не должен молчать */
  const other = runningTimers().filter((t) => !(t.date === selectedDate && t.block === b.id))[0];
  if (other) {
    row.appendChild(
      el("span", "time-other", `таймер идёт в «${blockName(other.block)}» с ${hhmm(other.startedAt)}`)
    );
  }

  return row;
}

/* ─────────────── прошлые и будущие дни ─────────────── */

/* Что можно править в прошлом дне. Часы — да: задним числом человек честно
   вспоминает, сколько работал. Намаз и тренировки — нет: это не «сколько»,
   а факт, и задним числом он превращается в подгонку. */
const PAST_DAY_EDIT = { hours: true, namaz: false, gym: false };

function isTodayKey(key) {
  return key === todayKey();
}

function isPastKey(key) {
  return typeof key === "string" && key < todayKey();
}

/* Подпись и правила дня. Одна функция на весь экран, чтобы баннер и кнопки
   не разъезжались. */
function dayMode(key) {
  if (isFutureDate(key)) return "future";
  if (isPastKey(key)) return "past";
  return "today";
}

function dayBannerText(key) {
  const mode = dayMode(key);
  if (mode === "past") return "Прошлый день: можно править только часы";
  if (mode === "future") return "Будущий день — только просмотр";
  return "";
}

/* Можно ли править часы в этом дне. */
function canEditHours(key) {
  const mode = dayMode(key);
  return mode === "today" || (mode === "past" && PAST_DAY_EDIT.hours);
}

/* Можно ли отметить намаз / тренировку. */
function canEditNamaz(key) {
  const mode = dayMode(key);
  return mode === "today" || (mode === "past" && PAST_DAY_EDIT.namaz);
}

function canEditGym(key) {
  const mode = dayMode(key);
  return mode === "today" || (mode === "past" && PAST_DAY_EDIT.gym);
}

/* Таймер есть смысл запускать только в сегодняшнем дне: вчерашний уже
   закончился, а завтрашний ещё не начался. Остановить идущий — можно всегда. */
function canStartTimer(key) {
  return isTodayKey(key);
}

/* Единый отказ: и тост, и «почему нельзя» в одном месте. */
function denyEdit(key, what) {
  const mode = dayMode(key);
  if (mode === "future") toast(`Будущий день — только просмотр. ${what} не изменится.`);
  else toast(`Прошлый день: можно править только часы. ${what} не изменится.`);
}

/* Единый вид неактивной кнопки: и CSS-класс, и настоящий disabled,
   и aria-disabled для скринридеров. Текст остаётся читаемым. */
function lockBtn(btn, locked, hint) {
  if (!btn) return btn;
  btn.classList.toggle("is-locked", !!locked);
  if (locked) {
    btn.setAttribute("aria-disabled", "true");
    btn.disabled = true;
    if (hint) btn.title = hint;
  } else {
    btn.removeAttribute("aria-disabled");
    btn.disabled = false;
  }
  return btn;
}

/* Плашка над днём: прямо говорит, что можно, а что нет. */
function renderDayBanner() {
  const root = document.getElementById("dayBanner");
  if (!root) return;
  const text = dayBannerText(selectedDate);
  if (!text) {
    root.hidden = true;
    root.textContent = "";
    root.className = "day-banner";
    return;
  }
  const mode = dayMode(selectedDate);
  root.hidden = false;
  root.textContent = text;
  root.className = "day-banner day-banner-" + mode;
}

/* ─────────────── прогресс-кольцо ─────────────── */

/* даты, по которым звук «день закрыт» уже сыграл */
const closedCelebrated = new Set();

function dayScore(key) {
  const target = MODE_TARGET[modeFor(key)];
  const values = BLOCKS.map((b) => LEVEL_ORDER[levelOf(key, b.id)] || 0);
  const got = values.reduce((s, v) => s + Math.min(v, target), 0);
  const total = BLOCKS.length * target;
  return { pct: total ? got / total : 0, done: values.filter(Boolean).length, target };
}

function renderRing() {
  const { pct, done, target } = dayScore(selectedDate);
  const C = 2 * Math.PI * 52;

  /* день закрыт впервые — короткое арпеджио (один раз на дату) */
  if (pct >= 1 && done > 0 && !closedCelebrated.has(selectedDate)) {
    closedCelebrated.add(selectedDate);
    play("dayClosed");
  } else if (pct < 1) {
    closedCelebrated.delete(selectedDate);
  }
  const fg = document.getElementById("ringFg");
  fg.style.strokeDasharray = C;
  fg.style.strokeDashoffset = C * (1 - Math.min(pct, 1));
  fg.style.stroke = pct >= 1 ? "var(--accent)" : pct >= 0.4 ? "var(--accent-3)" : "var(--norm)";

  document.getElementById("ringPct").textContent = Math.round(pct * 100) + "%";

  let text;
  if (done === 0) text = "Отметь первые задачи";
  else if (pct >= 1) text = "День закрыт. Можно спокойно закончить.";
  else if (done >= 4) text = "Хороший темп. Остаток — по силам.";
  else if (target === 1) text = "Минимум — это победа, а не полумера.";
  else text = `Сделано блоков: ${done} из ${BLOCKS.length}`;
  document.getElementById("ringText").textContent = text;

  renderFutureNote();
}

/* Заметка над блоком дня: дата ещё не наступила. Отмечать можно,
   но человек должен понимать, что статистика посчитает день закрытым. */
function renderFutureNote() {
  const box = document.getElementById("futureNote");
  if (!box) return;

  if (!isFutureDate(selectedDate)) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }

  const today = dateOf(todayKey());
  const target = dateOf(selectedDate);
  const days = Math.round((target - today) / 86400000);
  const when = days === 1 ? "завтра" : `через ${days} ${plural(days, "день", "дня", "дней")}`;

  box.hidden = false;
  box.innerHTML =
    `⚠️ <b>Будущая дата</b> — ${when} (${humanDate.format(target)}). ` +
    `Отметки здесь разрешены, но статистика засчитает этот день как закрытый ещё до его начала.`;
}

/* ─────────────── режим дня ─────────────── */

const modeButtons = document.getElementById("modeButtons");
function renderModes() {
  modeButtons.innerHTML = "";
  const active = modeFor(selectedDate);
  Object.entries(MODES).forEach(([key, m]) => {
    const btn = el("button", "mode-btn" + (key === active ? " active" : ""), m.label);
    btn.type = "button";
    btn.dataset.mode = key;
    btn.addEventListener("click", () => {
      if (dayMode(selectedDate) !== "today") {
        denyEdit(selectedDate, "Режим дня");
        return;
      }
      state.modes[selectedDate] = key;
      touchDay(selectedDate);
      save(selectedDate);
      renderAll();
      play("tick");
      toast(key === "bad" ? "Плохой день — цель просто что-то сделать." : m.hint);
    });
    modeButtons.appendChild(btn);
  });
  document.getElementById("modeHint").textContent = MODES[active].hint;

  document.getElementById("badDayCard").style.display = active === "bad" ? "" : "none";
}

/* ─────────────── плохой день ─────────────── */

/* ─────────────── намаз ─────────────── */

function namazEnabled() {
  return state.namazOn !== false;
}

function namazMarks(dateKey) {
  return (state.namaz || {})[dateKey] || {};
}

function namazDone(dateKey, id) {
  return Boolean(namazMarks(dateKey)[id]);
}

function toggleNamaz(dateKey, id) {
  if (!canEditNamaz(dateKey)) {
    denyEdit(dateKey, "Намаз");
    return;
  }
  if (!state.namaz) state.namaz = {};
  const day = state.namaz[dateKey] || (state.namaz[dateKey] = {});
  if (day[id]) delete day[id];
  else day[id] = true;
  const marked = Boolean(day[id]);
  if (!Object.keys(day).length) delete state.namaz[dateKey];
  touchDay(dateKey);
  save(dateKey);
  /* перерисовываем всё, где виден намаз: карточку, «Сейчас», расписание и счётчик.
     Раньше расписание не обновлялось — поэтому галочка появлялась только после
     перезагрузки, а повторный клик «не снимал» отметку. */
  renderNamaz();
  renderNow();
  renderTimeline();
  renderHero();
  play(marked ? "markGood" : "tick");
  if (marked) toast(`${NAMAZ_NAMES[id]} отмечен.`);
}

function namazSourceText(times, dateKey) {
  if (times.api) {
    const month = NAMAZ_API_CACHE[(dateKey || todayKey()).slice(0, 7)] || NAMAZ_API_CACHE[todayKey().slice(0, 7)];
    const when = month && month.savedAt ? new Date(month.savedAt) : null;
    const stamp = when ? `${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}` : "";
    return `Муфтият ЧР, официальное расписание с assolat.ru${stamp ? ` · обновлено ${stamp}` : ""}`;
  }
  if (times.official) return "Муфтият ЧР, встроенные дни расписания (API недоступен)";
  return "расчёт по солнцу — официальных данных на этот год нет";
}

function namazCount(dateKey) {
  return NAMAZ_IDS.filter((id) => namazDone(dateKey, id)).length;
}

const NAMAZ_SKIP_KEY = "vp-tracker-namaz-skip";

function namazSkipToday() {
  try {
    return localStorage.getItem(NAMAZ_SKIP_KEY) === todayKey();
  } catch {
    return false;
  }
}

function setNamazSkipToday(on) {
  try {
    if (on) localStorage.setItem(NAMAZ_SKIP_KEY, todayKey());
    else localStorage.removeItem(NAMAZ_SKIP_KEY);
  } catch {
    /* ignore */
  }
}

/* при загрузке и по таймеру подтягиваем официальное расписание из API */
function namazBootSync() {
  namazSync(selectedDate);
}
setTimeout(namazBootSync, 500);
setInterval(() => {
  if (!document.hidden) namazSync(todayKey());
}, 6 * 60 * 60 * 1000);

function renderNamaz() {
  const root = document.getElementById("prayerCard");
  if (!root) return;

  if (!namazEnabled()) {
    root.innerHTML = "";
    root.style.display = "none";
    return;
  }
  root.style.display = "";
  root.innerHTML = "";

  const now = new Date();
  const nowKey = keyOf(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const dateKey = isFutureDate(selectedDate) ? nowKey : selectedDate;
  const times = namazTimes(dateKey);
  const day = namazDay(dateKey);
  const marks = namazMarks(dateKey);
  const done = namazCount(dateKey);

  const head = el("div", "prayer-head");
  head.innerHTML = `
    <div>
      <div class="prayer-title">🕌 Намаз · ${NAMAZ_CITY.name}</div>
      <div class="prayer-sub">${namazSourceText(times, dateKey)}${dateKey !== nowKey ? ` · ${DATE_FMT.format(dateOf(dateKey))}` : ""}</div>
    </div>
    <div class="prayer-count"><b>${done}</b>/5</div>`;
  root.appendChild(head);

  if (dateKey === nowKey && namazSkipToday()) {
    const skip = el("p", "prayer-skip");
    skip.innerHTML = `Намаз сегодня пропущен — не считается провалом. <button type="button" class="prayer-link" data-unsleep>вернуть</button>`;
    skip.querySelector("[data-unsleep]").addEventListener("click", () => {
      setNamazSkipToday(false);
      renderNamaz();
      renderNow();
    });
    root.appendChild(skip);
  }

  /* ночная часть: подъём на фаджр → намаз → сон до 09:00 */
  if (dateKey === nowKey && namazEnabled()) {
    const p = nightPlan(nowKey);
    const taken = Boolean(marks.fajr);
    const block = el("div", "night-plan" + (taken ? " is-done" : ""));
    block.innerHTML = `
      <div class="night-row"><span class="night-time">${p.wakeTime}</span><span>⏰ Подъём на фаджр <small>за ${NAMAZ_WAKE_AHEAD} мин (считается от восхода/фаджра каждый день)</small></span></div>
      <div class="night-row${taken ? " done" : ""}"><span class="night-time">${p.fajrTime}</span><span>🕌 Фаджр ${taken ? "— отмечен ✓" : `— до восхода ${p.sunriseTime}`}</span></div>
      <div class="night-row"><span class="night-time">${p.sleepToTime}</span><span>☀️ Подъём — дальше расписание как обычно (тренировка, Ulbi, всё по плану)</span></div>
      <div class="night-note">${p.sleepMin > 0 ? `После намаза — сон до ${p.sleepToTime}: ${fmtMinutes(p.sleepMin)}.` : "Летом фаджр почти перед восходом — поспи до 09:00, если нужно."}</div>`;
    root.appendChild(block);
  }

  const list = el("div", "prayer-list");
  day.forEach((p) => {
    const isDone = Boolean(marks[p.id]);
    const isCurrent = dateKey === nowKey && nowMin >= p.at && nowMin < p.end;
    const isPast = dateKey === nowKey && nowMin >= p.end;

    const row = el(
      "button",
      "prayer-row" + (isDone ? " is-done" : "") + (isCurrent ? " is-now" : "") + (isPast && !isDone ? " is-missed" : "")
    );
    row.type = "button";
    row.title = isDone ? "Снять отметку" : "Отметить, что намаз выполнен";
    /* В прошлом дне намаз задним числом не отмечается, в будущем — тем более.
       Кнопка гаснет и перестаёт быть кнопкой для скринридера. */
    if (!canEditNamaz(dateKey)) {
      lockBtn(row, true, dayMode(dateKey) === "future"
        ? "Будущий день — только просмотр"
        : "Прошлый день: намаз задним числом не отмечается");
    }
    row.innerHTML = `
      <span class="prayer-icon">${p.icon}</span>
      <span class="prayer-name">${p.name}<small>${p.until} · до ${namazHHMM(p.end)}</small></span>
      <span class="prayer-time">${p.time}</span>
      <span class="prayer-mark">${isDone ? "✓" : ""}</span>`;
    row.addEventListener("click", () => toggleNamaz(dateKey, p.id));
    list.appendChild(row);
  });
  root.appendChild(list);

  const foot = el("div", "prayer-foot");
  const sunrise = times.sunrise ? ` · восход ${times.sunrise}` : "";
  const fajr = day[0];
  foot.textContent = `Фаджр ${fajr.time} · подъём в это время${sunrise}`;
  root.appendChild(foot);
}

function renderBadDay() {
  document.getElementById("badDayTotal").textContent = BAD_DAY.total;
  const list = document.getElementById("badDayList");
  list.innerHTML = BAD_DAY.items
    .map((i) => `<li><b>${i.time}</b><span>${i.text}</span></li>`)
    .join("");
  document.getElementById("badDayRule").textContent = BAD_DAY.rule;
}

/* ─────────────── эйр-статистика ─────────────── */

function streak() {
  let n = 0;
  let cursor = todayKey();
  // если сегодня ещё ничего нет — стрик не рвём, начинаем со вчера
  if (!(hoursFor(cursor) > 0)) {
    cursor = shiftDay(cursor, -1);
  }
  while (hoursFor(cursor) > 0) {
    n++;
    cursor = shiftDay(cursor, -1);
  }
  return n;
}

function closedDays() {
  return Object.keys(state.hours || {}).filter((k) => hoursFor(k) > 0).length;
}

function renderHero() {
  const root = document.getElementById("heroStats");
  const s = streak();
  const cd = closedDays();
  const gymDone = Object.values(state.gym).reduce(
    (sum, w) => sum + Object.values(w).filter(Boolean).length,
    0
  );
  /* намазы за всё время — только если блок включён */
  let namazChip = "";
  if (typeof namazEnabled === "function" && namazEnabled()) {
    const namazTotal = Object.values(state.namaz || {}).reduce(
      (sum, day) => sum + Object.keys(day || {}).length,
      0
    );
    namazChip = `<span class="chip">🕌 Намазов <b>${namazTotal}</b></span>`;
  }

  root.innerHTML = `
    <span class="chip">🔥 Серия <b>${s} ${plural(s, "день", "дня", "дней")}</b></span>
    <span class="chip">✅ Закрыто дней <b>${cd}</b></span>
    <span class="chip">💪 Тренировок <b>${gymDone}</b></span>
    <span class="chip">🧩 LeetCode <b>${state.leetcode.length}</b></span>
    ${namazChip}`;
}

function plural(n, one, few, many) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/* ─────────────── неделя ─────────────── */

function renderWeek() {
  const grid = document.getElementById("weekGrid");
  const todayIdx = weekdayIndex(todayKey());
  const selectedIdx = weekdayIndex(selectedDate);
  grid.innerHTML = "";

  WEEK_PLAN.forEach((d, i) => {
    const card = el("div", "day-card" + (i === selectedIdx ? " today" : "") + (d.rest ? " day-rest" : ""));
    const workoutLabel = d.workout ? `💪 Тренировка ${d.workout}` : d.rest ? "🌿 Отдых" : "🚶 Восстановление";
    card.innerHTML = `
      <div class="day-head">
        <span class="day-name">${d.day}</span>
        ${i === selectedIdx ? '<span class="day-badge today-badge">выбран</span>' : i === todayIdx ? '<span class="day-badge">сегодня</span>' : ""}
      </div>
      <div class="day-theme">${d.theme}</div>
      <ul class="day-focus">${d.focus.map((f) => `<li>${f}</li>`).join("")}</ul>
      <div class="day-workout">${workoutLabel}</div>`;
    grid.appendChild(card);
  });

  const phases = document.getElementById("phases");
  phases.innerHTML = PHASES.map(
    (p) => `<div class="phase">
      <div class="phase-weeks">${p.weeks}</div>
      <div class="phase-name">${p.name}</div>
      <div class="phase-hours">${p.hours}</div>
      <p class="phase-text">${p.text}</p>
    </div>`
  ).join("");
}

/* ─────────────── тренировки ─────────────── */

/* Неделя тренировок всегда объект. Раньше здесь стояло `state.gym[week] ||= {}`,
   и при пустом gym на новом устройстве это тихо терялось между рендерами. */
function ensureGymWeek(week) {
  if (!state.gym || typeof state.gym !== "object") state.gym = {};
  const cur = state.gym[week];
  if (!cur || typeof cur !== "object") state.gym[week] = {};
  return state.gym[week];
}

function renderGym() {
  const week = state.week;

  document.getElementById("weekNum").textContent = week;

  const dots = document.getElementById("weekDots");
  dots.innerHTML = "";
  for (let w = 1; w <= 8; w++) {
    const b = el("button", "week-dot" + (w === week ? " active" : "") + (w === 8 ? " deload" : ""), String(w));
    b.type = "button";
    b.title = `Неделя ${w}: ${WEEK_NOTES[w - 1]}`;
    b.addEventListener("click", () => {
      state.week = w;
      save();
      renderGym();
      renderHero();
    });
    dots.appendChild(b);
  }

  document.getElementById("weekNote").textContent = WEEK_NOTES[week - 1];

  /* чеки */
  const plan = gymPlanFor(week); // [{key:'mon', label:'Понедельник — A', workout:'A'}, ...]
  const saved = ensureGymWeek(week);
  const checks = document.getElementById("gymChecks");
  checks.innerHTML = "";
  plan.forEach((p) => {
    const row = el("label", "gym-check" + (saved[p.key] ? " on" : ""));
    row.innerHTML = `<span class="box">✓</span><span>${p.label}</span><span class="wc">25–35 мин</span>`;
    row.addEventListener("click", (e) => {
      e.preventDefault();
      if (!canEditGym(selectedDate)) {
        denyEdit(selectedDate, "Тренировка");
        return;
      }
      const w = ensureGymWeek(state.week);
      w[p.key] = !w[p.key];
      w.updatedAt = new Date().toISOString(); // снятая галочка тоже должна уехать
      save();
      renderGym();
      renderHero();
      if (ensureGymWeek(state.week)[p.key]) {
        play("workout");
        toast("Тренировка отмечена. Восстановление — часть программы.");
      }
    });
    checks.appendChild(row);
  });
  const done = plan.filter((p) => saved[p.key]).length;
  document.getElementById("gymCount").textContent = `${done}/3`;

  /* разминка */
  document.getElementById("warmup").innerHTML = WARMUP.map((w) => `<li>${w}</li>`).join("");

  const pullSteps = document.getElementById("pullupSteps");
  pullSteps.innerHTML = PULLUP_STEPS.map((s) => `<li>${s}</li>`).join("");

  const recovery = document.getElementById("recovery");
  recovery.innerHTML = RECOVERY.map(
    (r) => `<div class="rec-item"><span class="ico">${r.icon}</span><div><b>${r.title}</b>${r.text}</div></div>`
  ).join("");

  /* сами тренировки */
  const root = document.getElementById("workouts");
  root.innerHTML = "";
  ["A", "B"].forEach((key) => {
    const w = WORKOUTS[key];
    const card = el("div", "card");
    card.innerHTML = `
      <div class="workout-head">
        <h3>${w.title}</h3>
        <p>${w.subtitle}</p>
      </div>
      ${w.exercises
        .map(
          (ex) => `<div class="exercise">
            <div class="ex-top">
              <span class="ex-name">${ex.name}</span>
              <span class="ex-reps">${ex.reps[week - 1]}</span>
            </div>
            <div class="ex-note">${ex.note}</div>
          </div>`
        )
        .join("")}`;
    root.appendChild(card);
  });
}

function gymPlanFor(week) {
  const odd = week % 2 === 1;
  return [
    { key: "mon", label: `Понедельник — ${odd ? "A" : "B"}`, workout: odd ? "A" : "B" },
    { key: "wed", label: `Среда — ${odd ? "B" : "A"}`, workout: odd ? "B" : "A" },
    { key: "fri", label: `Пятница — ${odd ? "A" : "B"}`, workout: odd ? "A" : "B" },
  ];
}

/* ─────────────── «Сейчас»: время, день, тренировка ─────────────── */

function minutesOf(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function currentTimeline(dateKey) {
  const view = state.scheduleView === "coarse" ? "coarse" : "detail";
  return SCHEDULE_VIEWS[view].timeline;
}

/* ─────────── ночь и утро под намаз ───────────
   День остаётся прежним: подъём в 09:00, всё расписание как было.
   Намаз встроен в ночь — подъём за 10 минут до фаджра, намаз до восхода,
   потом сон до 09:00. Времена считаются от даты, поэтому плавают вместе
   с солнцем (в июне фаджр в 02:30, в декабре — в 06:03). */

/* сколько минут до фаджра встаём */
const NAMAZ_WAKE_AHEAD = 10;

/* Ночная часть дня для даты YYYY-MM-DD: подъём, фаджр, сон до 09:00. */
function nightPlan(dateKey) {
  const t = namazTimes(dateKey);
  const fajr = namazMinutes(t.fajr);
  const sunrise = t.sunrise ? namazMinutes(t.sunrise) : fajr + 60;
  const wake = Math.max(0, fajr - NAMAZ_WAKE_AHEAD);
  const dayStart = 9 * 60;

  return {
    fajr,
    sunrise,
    wake,
    wakeTime: namazHHMM(wake),
    fajrTime: t.fajr,
    sunriseTime: t.sunrise || namazHHMM(sunrise),
    sleepTo: dayStart,
    sleepToTime: "09:00",
    /* сколько минут на сон после намаза (может быть 0 летом) */
    sleepMin: Math.max(0, dayStart - sunrise),
    enabled: typeof namazEnabled === "function" && namazEnabled(),
  };
}

/* Что происходит сейчас в ночной части дня: null, если день уже начался. */
function nightNow(date) {
  if (typeof namazEnabled !== "function" || !namazEnabled()) return null;
  const dateKey = keyOf(date);
  const mins = date.getHours() * 60 + date.getMinutes();
  if (mins >= 9 * 60) return null;

  const plan = nightPlan(dateKey);
  if (mins < plan.wake) return { phase: "sleep", plan };
  if (mins < plan.fajr) return { phase: "wake", plan };
  if (mins < plan.sunrise) return { phase: "fajr", plan };
  return { phase: "after", plan };
}

/* ─────────── намаз внутри расписания ───────────
   Каждый дневной намаз занимает в графике три ступеньки:
   подготовка (10 мин) → сам намаз (10 мин) → возврат к делу.
   Блоки, в которые попадает намаз, разрезаются на две части,
   вторая помечается «(продолжение)». Фаджр сюда не попадает:
   он до 09:00 и живёт в ночном блоке. */

const NAMAZ_PREP_MIN = 10;   // подготовка до намаза
const NAMAZ_PRAYER_MIN = 10; // сколько отводим на сам намаз

/* Вырезать из куска [from,to) интервал события. */
function cutInterval(piece, ev) {
  if (ev.to <= piece.from || ev.from >= piece.to) return [piece];
  const out = [];
  if (ev.from > piece.from) out.push({ from: piece.from, to: Math.min(ev.from, piece.to) });
  if (ev.to < piece.to) out.push({ from: Math.max(ev.to, piece.from), to: piece.to });
  return out;
}

function dayTimeline(dateKey) {
  const base = currentTimeline(dateKey);
  const plain = base.map((s) => ({ ...s }));
  if (typeof namazEnabled !== "function" || !namazEnabled()) return plain;

  const dayStart = 9 * 60;
  const dayEnd = 23 * 60;

  const events = namazDay(dateKey)
    .filter((p) => p.id !== "fajr")
    .map((p) => ({
      id: p.id,
      name: p.name,
      icon: p.icon,
      atMin: p.at,
      from: p.at - NAMAZ_PREP_MIN,
      to: p.at + NAMAZ_PRAYER_MIN,
      time: p.time,
    }))
    /* интересуют только те, что целиком попадают в рабочий день */
    .filter((ev) => ev.from >= dayStart && ev.to <= dayEnd);

  if (!events.length) return plain;

  const out = [];
  plain.forEach((slot) => {
    let pieces = [{ from: minutesOf(slot.from), to: minutesOf(slot.to) }];
    events.forEach((ev) => {
      pieces = pieces.reduce((acc, piece) => acc.concat(cutInterval(piece, ev)), []);
    });
    const startMin = minutesOf(slot.from);
    pieces.forEach((piece) => {
      if (piece.to <= piece.from) return;
      out.push({
        ...slot,
        from: namazHHMM(piece.from),
        to: namazHHMM(piece.to),
        cont: piece.from !== startMin,
      });
    });
  });

  events.forEach((ev) => {
    out.push({
      prayer: true,
      id: ev.id,
      from: namazHHMM(ev.from),
      to: namazHHMM(ev.to),
      prep: namazHHMM(ev.from),
      at: namazHHMM(ev.atMin),
      end: namazHHMM(ev.to),
      icon: ev.icon,
      label: ev.name,
      atMin: ev.atMin,
    });
  });

  out.sort((a, b) => minutesOf(a.from) - minutesOf(b.from));
  return out;
}

/* Какой сейчас интервал. Возвращает {slot, index, left, next} или null вне расписания. */
function slotNow(date, dateKey) {
  const timeline = currentTimeline(dateKey);
  const mins = date.getHours() * 60 + date.getMinutes();
  for (let i = 0; i < timeline.length; i++) {
    const from = minutesOf(timeline[i].from);
    const to = minutesOf(timeline[i].to);
    if (mins >= from && mins < to) {
      return { slot: timeline[i], index: i, left: to - mins, next: timeline[i + 1] || null };
    }
  }
  return null;
}

/* Что сейчас по графику с учётом намаза: либо обычный интервал, либо ступень намаза. */
function momentNow(date, dateKey) {
  const key = dateKey || keyOf(date);
  const mins = date.getHours() * 60 + date.getMinutes();
  const rows = dayTimeline(key);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const from = minutesOf(row.from);
    const to = minutesOf(row.to);
    if (mins < from || mins >= to) continue;
    if (row.prayer) {
      const phase = mins < row.atMin ? "prep" : mins < row.atMin + NAMAZ_PRAYER_MIN ? "prayer" : "done";
      return { row, next: rows[i + 1] || null, left: to - mins, phase, index: i, rows };
    }
    return { row, next: rows[i + 1] || null, left: to - mins, phase: null, index: i, rows };
  }
  return null;
}

/* Тренировка на конкретный день недели (0 = понедельник), с чередованием A/B по неделям. */
function workoutForWeekday(weekdayIdx) {
  const odd = state.week % 2 === 1;
  if (weekdayIdx === 0) return { kind: "workout", workout: odd ? "A" : "B" };
  if (weekdayIdx === 2) return { kind: "workout", workout: odd ? "B" : "A" };
  if (weekdayIdx === 4) return { kind: "workout", workout: odd ? "A" : "B" };
  if (weekdayIdx === 6) return { kind: "rest" };
  return { kind: "walk" };
}

function workoutText(info) {
  if (info.kind === "workout") {
    const list = WORKOUTS[info.workout].exercises.map((e) => `${e.name} ${e.reps[state.week - 1]}`);
    return { title: `💪 Тренировка ${info.workout}`, sub: list.join(" · "), tag: "силовая" };
  }
  if (info.kind === "walk") {
    return { title: "🚶 Восстановление", sub: "Прогулка 20–30 минут, лёгкая растяжка. Тяжёлая нагрузка сегодня не нужна.", tag: "прогулка" };
  }
  return { title: "🌿 Выходной", sub: "Спорт — только по желанию. Никакого чувства вины за отдых.", tag: "отдых" };
}

/* Уровень блока по текущему режиму дня. */
function targetLevelFor(dateKey) {
  const target = MODE_TARGET[modeFor(dateKey)];
  return target === 1 ? "min" : target === 2 ? "norm" : "max";
}

const LEVEL_TEXT = { min: "минимум", norm: "норма", max: "максимум" };

function renderNow() {
  const root = document.getElementById("nowCard");
  if (!root) return;

  const now = new Date();
  const nowKey = keyOf(now);
  const isToday = selectedDate === nowKey;
  const dow = (now.getDay() + 6) % 7;
  const timeStr = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const mode = modeFor(nowKey);
  const info = slotNow(now, nowKey);
  const workout = workoutForWeekday(dow);
  const wt = workoutText(workout);

  /* плохой день важнее расписания */
  if (mode === "bad") {
    root.className = "now-card now-bad";
    root.innerHTML = `
      <div class="now-head">
        <span class="now-pill now-pill-live"><span class="live-dot"></span> Сейчас · ${timeStr}</span>
        <span class="now-day">${WEEKDAY_NAMES[dow]}, ${DATE_FMT.format(now)}</span>
      </div>
      <div class="now-main">
        <div class="now-icon">🫥</div>
        <div class="now-text">
          <div class="now-title">Сегодня плохой день</div>
          <div class="now-sub">${BAD_DAY.total} по плану: ${BAD_DAY.items.map((i) => i.text.split(" — ")[0]).join(", ")}.</div>
        </div>
      </div>
      <div class="now-foot">
        <span class="now-note">Расписание сегодня не обязательно. Сделал минимум — день закрыт.</span>
      </div>`;
    return;
  }

  /* Ночь: сначала смотрим утренний намаз, и только потом «вне расписания» */
  const night = isToday ? nightNow(now) : null;
  if (night && night.phase === "wake") {
    const p = night.plan;
    root.className = "now-card now-namaz-card";
    root.innerHTML = `
      <div class="now-head">
        <span class="now-pill"><span class="live-dot"></span> Сейчас · ${timeStr}</span>
        <span class="now-day">${WEEKDAY_NAMES[dow]}, ${DATE_FMT.format(now)}</span>
      </div>
      <div class="now-main">
        <div class="now-icon">⏰</div>
        <div class="now-text">
          <div class="now-title">Подъём на фаджр</div>
          <div class="now-sub">Умыться и встать на намаз в ${p.fajrTime} · через ${fmtMinutes(p.fajr - (now.getHours() * 60 + now.getMinutes()))}</div>
        </div>
      </div>
      <div class="now-foot">
        <span class="now-next">После намаза — сон до ${p.sleepToTime}</span>
        <span class="now-workout">Восход ${p.sunriseTime} · фаджр закрывается восходом</span>
      </div>`;
    return;
  }

  if (night && night.phase === "fajr") {
    const p = night.plan;
    const left = p.sunrise - (now.getHours() * 60 + now.getMinutes());
    root.className = "now-card now-namaz-card";
    root.innerHTML = `
      <div class="now-head">
        <span class="now-pill"><span class="live-dot"></span> Сейчас · ${timeStr}</span>
        <span class="now-day">${WEEKDAY_NAMES[dow]}, ${DATE_FMT.format(now)}</span>
      </div>
      <div class="now-main">
        <div class="now-icon">🕌</div>
        <div class="now-text">
          <div class="now-title">Фаджр</div>
          <div class="now-sub">До восхода ${p.sunriseTime} · осталось ${fmtMinutes(left)}</div>
        </div>
      </div>
      <div class="now-foot">
        <span class="now-next">После намаза — досыпаем до ${p.sleepToTime}</span>
        <span class="now-workout">${wt.title} · ${wt.tag}</span>
      </div>`;
    return;
  }

  if (night && night.phase === "after") {
    const p = night.plan;
    root.className = "now-card now-off";
    root.innerHTML = `
      <div class="now-head">
        <span class="now-pill"><span class="live-dot"></span> Сейчас · ${timeStr}</span>
        <span class="now-day">${WEEKDAY_NAMES[dow]}, ${DATE_FMT.format(now)}</span>
      </div>
      <div class="now-main">
        <div class="now-icon">😴</div>
        <div class="now-text">
          <div class="now-title">Сон после фаджра</div>
          <div class="now-sub">До ${p.sleepToTime} · ещё ${fmtMinutes(p.sleepTo - (now.getHours() * 60 + now.getMinutes()))}. Намаз уже сделан — это не лень, это часть плана.</div>
        </div>
      </div>
      <div class="now-foot">
        <span class="now-workout">${wt.title} · ${wt.tag}</span>
        <span class="now-note">Расписание начнётся в 09:00</span>
      </div>`;
    return;
  }

  /* идёт ступень намаза — показываем её, а не рабочий блок */
  const moment = isToday ? momentNow(now, nowKey) : null;
  if (moment && moment.row.prayer) {
    const r = moment.row;
    const mark = namazDone(nowKey, r.id);
    const phaseText =
      moment.phase === "prep"
        ? `Подготовка · намаз в ${r.at}`
        : moment.phase === "prayer"
          ? `Намаз идёт · до ${r.end}`
          : `Намаз · вернись к делу в ${r.end}`;
    root.className = "now-card now-namaz-card";
    root.innerHTML = `
      <div class="now-head">
        <span class="now-pill"><span class="live-dot"></span> Сейчас · ${timeStr}</span>
        <span class="now-day">${WEEKDAY_NAMES[dow]}, ${DATE_FMT.format(now)}</span>
      </div>
      <div class="now-main">
        <div class="now-icon">${r.icon}</div>
        <div class="now-text">
          <div class="now-title">${r.label} · ${r.at}</div>
          <div class="now-sub">${phaseText} · осталось ${fmtMinutes(moment.left)}</div>
        </div>
      </div>
      <button class="now-done${mark ? " is-done" : ""}" ${mark ? "disabled" : ""}>${mark ? "✓ отмечен" : "Отметить намаз"}</button>
      <div class="now-foot">
        <span class="now-next">${moment.next ? `Дальше ${moment.next.from} · ${moment.next.label}` : "Дальше свободное время"}</span>
        <span class="now-workout">${wt.title} · ${wt.tag}</span>
      </div>`;
    const btn = root.querySelector(".now-done");
    if (btn && !mark) btn.addEventListener("click", () => toggleNamaz(nowKey, r.id));
    return;
  }

  if (!info) {
    const p = isToday ? nightPlan(nowKey) : null;
    root.className = "now-card now-off";
    root.innerHTML = `
      <div class="now-head">
        <span class="now-pill"><span class="live-dot"></span> Сейчас · ${timeStr}</span>
        <span class="now-day">${WEEKDAY_NAMES[dow]}, ${DATE_FMT.format(now)}</span>
      </div>
      <div class="now-main">
        <div class="now-icon">🌙</div>
        <div class="now-text">
          <div class="now-title">${p ? "Сон до утреннего намаза" : "Вне расписания"}</div>
          <div class="now-sub">${
            p
              ? `Расписание идёт с 09:00 до 23:00. Подъём на фаджр в ${p.wakeTime}, намаз в ${p.fajrTime}.`
              : "Расписание идёт с 09:00 до 23:00. Отдых — тоже часть плана."
          }</div>
        </div>
      </div>
      <div class="now-foot">
        <span class="now-workout">${wt.title} · ${wt.tag}</span>
        <span class="now-note">${wt.sub}</span>
      </div>`;
    return;
  }

  const { slot, left, next } = info;
  const total = minutesOf(slot.to) - minutesOf(slot.from);
  const pct = Math.min(100, Math.round(((total - left) / total) * 100));

  /* подпись для тренировки внутри её интервала */
  let workoutTitle = wt.title;
  if (slot.tag === "тело") {
    workoutTitle =
      workout.kind === "workout"
        ? `💪 Сегодня тренировка ${workout.workout}`
        : workout.kind === "walk"
          ? "🚶 Сегодня восстановление"
          : "🌿 Сегодня выходной";
  }

  /* статус блока, если интервал привязан к чек-листу */
  let blockLine = "";
  if (slot.block) {
    const block = BLOCKS.find((b) => b.id === slot.block);
    const done = levelOf(nowKey, slot.block);
    const target = targetLevelFor(nowKey);
    if (block) {
      blockLine = done
        ? `<button class="now-done is-done" disabled>✓ ${LEVEL_TEXT[done]} · ${fmtMinutes(hoursFor(nowKey, slot.block))}</button>`
        : `<button class="now-done" data-mark="${slot.block}" data-level="${target}">Отметить ${LEVEL_TEXT[target]} · ${block[target]}</button>`;
    }
  }

  /* намаз: что идёт сейчас и сколько осталось */
  let namazLine = "";
  if (typeof namazEnabled === "function" && namazEnabled() && isToday) {
    const t = namazTimes(nowKey);
    if (namazSkipToday()) {
      namazLine = `<div class="now-namaz">🕌 Намаз на сегодня пропущен — просто отметь время и живи дальше.</div>`;
    } else {
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const st = namazNow(nowKey, nowMin);
      const marks = namazMarks(nowKey);
      if (st.current) {
        const left = st.current.end - nowMin;
        const isDone = Boolean(marks[st.current.id]);
        namazLine = `<div class="now-namaz${isDone ? " is-done" : ""}">🕌 ${st.current.name} · ${st.current.time}${
          isDone ? " — отмечен ✓" : ` — до ${namazHHMM(st.current.end)}, осталось ${fmtMinutes(left)}`
        }</div>`;
      } else if (st.next) {
        const inMin = st.next.at - nowMin;
        namazLine = `<div class="now-namaz">🕌 Следующий намаз — ${st.next.name} в ${st.next.time}${
          inMin > 0 ? ` · через ${fmtMinutes(inMin)}` : ""
        }</div>`;
      }
    }
  }

  /* идущий таймер виден и здесь, даже если открыт другой интервал дня */
  const liveTimer = runningTimers()[0];
  if (liveTimer) {
    const live = hoursFor(liveTimer.date, liveTimer.block);
    blockLine += `<div class="now-timer">⏱ ${blockName(liveTimer.block)} — идёт с ${hhmm(liveTimer.startedAt)}, уже ${fmtMinutes(live)}</div>`;
  }

  const isBreak = slot.tag === "пауза" || slot.tag === "свободно" || slot.tag === "вечер";

  root.className = "now-card" + (isBreak ? " now-break" : "");
  root.innerHTML = `
    <div class="now-head">
      <span class="now-pill"><span class="live-dot"></span> Сейчас · ${timeStr}</span>
      <span class="now-day">${WEEKDAY_NAMES[dow]}, ${DATE_FMT.format(now)}</span>
    </div>
    <div class="now-main">
      <div class="now-icon">${slot.icon || "•"}</div>
      <div class="now-text">
        <div class="now-title">${slot.label}</div>
        <div class="now-sub">
          ${slot.from}–${slot.to} · осталось ${fmtMinutes(left)}
          ${slot.short ? `· <span class="now-tag">${slot.short}</span>` : ""}
        </div>
      </div>
    </div>
    <div class="now-progress"><span style="width:${pct}%"></span></div>
    ${namazLine}
    ${blockLine}
    <div class="now-foot">
      ${next ? `<span class="now-next">Дальше ${next.from} · ${next.label}</span>` : `<span class="now-next">Последний блок дня</span>`}
      <span class="now-workout">${workoutTitle}</span>
    </div>
    ${!isToday ? `<div class="now-hint">Открыт другой день — плашка показывает текущий момент.</div>` : ""}`;

  const btn = root.querySelector("[data-mark]");
  if (btn) {
    btn.addEventListener("click", () => {
      const id = btn.dataset.mark;
      const level = btn.dataset.level;
      /* Догоняем до порога, но никогда не отнимаем уже накопленное время. */
      const need = minutesForLevel(id, level);
      if (hoursFor(nowKey, id) < need) setBlockMinutes(nowKey, id, need);
      if (selectedDate !== nowKey) {
        selectedDate = nowKey;
        dateInput.value = selectedDate;
      }
      renderAll();
      play(level === "min" ? "mark" : "markGood");
      toast(`Отмечено: ${LEVEL_TEXT[level]}. Этого достаточно.`);
    });
  }
}

/* Полное расписание под чек-листом */
function renderTimeline() {
  const root = document.getElementById("timeline");
  if (!root) return;
  const timeline = dayTimeline(selectedDate);
  const now = new Date();
  const nowKey = keyOf(now);
  const moment = selectedDate === nowKey ? momentNow(now, nowKey) : null;
  const target = targetLevelFor(selectedDate);

  root.innerHTML = "";

  const switcher = el("div", "tl-switch");
  Object.entries(SCHEDULE_VIEWS).forEach(([key, v]) => {
    const b = el("button", "tl-switch-btn" + (state.scheduleView === key || (!state.scheduleView && key === "detail") ? " on" : ""), v.label);
    b.type = "button";
    b.addEventListener("click", () => {
      state.scheduleView = key;
      save();
      renderTimeline();
      renderNow();
    });
    switcher.appendChild(b);
  });

  /* День ещё не наступил — прямо в расписании говорим об этом, а не только в кольце. */
  if (isFutureDate(selectedDate)) {
    const badge = el("div", "future-note");
    badge.innerHTML =
      `⚠️ Это <b>будущий день</b> (${humanDate.format(dateOf(selectedDate))}). ` +
      `Расписание можно смотреть заранее, но отметки пойдут в статистику.`;
    badge.style.marginBottom = "10px";
    root.appendChild(badge);
  }

  root.appendChild(switcher);

  let prevMinutes = -1;

  timeline.forEach((row, i) => {
    const from = minutesOf(row.from);
    const to = minutesOf(row.to);
    const isNow = moment && moment.index === i;
    const isPast = selectedDate === nowKey && from < now.getHours() * 60 + now.getMinutes();

    /* ── намаз: три ступеньки ── */
    if (row.prayer) {
      const mark = (namazMarks(selectedDate) || {})[row.id];
      const step = el(
        "div",
        "tl-namaz" + (isNow ? " is-now" : "") + (mark ? " is-done" : "") + (isPast && !isNow ? " is-past" : "")
      );
      step.dataset.namaz = row.id;
      step.setAttribute("role", "button");
      step.tabIndex = 0;
      step.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggleNamaz(selectedDate, row.id);
        }
      });

      const prepMin = minutesOf(row.at) - minutesOf(row.prep);
      step.innerHTML = `
        <span class="tl-namaz-steps" aria-hidden="true">
          <i class="step step-1"></i><i class="step step-2"></i><i class="step step-3"></i>
        </span>
        <span class="tl-namaz-main">
          <span class="tl-namaz-title">${row.icon} ${row.label}</span>
          <span class="tl-namaz-times">
            <b>${row.at}</b>
            <small>${row.prep} подготовка · ${row.until || ""}</small>
          </span>
        </span>
        <span class="tl-namaz-scale">
          <span>${row.prep}</span>
          <span class="mid">${row.at}</span>
          <span>${row.end}</span>
        </span>
        ${isNow ? '<span class="tl-namaz-now">сейчас</span>' : ""}
        ${mark ? '<span class="tl-namaz-check">✓</span>' : ""}`;

      step.addEventListener("click", () => toggleNamaz(selectedDate, row.id));

      /* Позиция блика внутри стекла (--mx/--my читают glass.css и glass.js).
         Класс is-lit, форму и преломление ведёт glass.js: если ставить его
         и здесь, два обработчика mouseleave гасили друг друга. */
      const moveLight = (e) => {
        const box = step.getBoundingClientRect();
        if (!box.width || !box.height) return;
        const x = ((e.clientX - box.left) / box.width) * 100;
        const y = ((e.clientY - box.top) / box.height) * 100;
        step.style.setProperty("--mx", `${Math.max(0, Math.min(100, x))}%`);
        step.style.setProperty("--my", `${Math.max(0, Math.min(100, y))}%`);
      };
      step.addEventListener("pointermove", moveLight, { passive: true });
      step.addEventListener("pointerenter", moveLight, { passive: true });

      if (prepMin !== NAMAZ_PREP_MIN) step.classList.add("is-tight");
      root.appendChild(step);
      prevMinutes = to;
      return;
    }

    /* ── обычный интервал ── */
    const done = row.block ? levelOf(selectedDate, row.block) : null;
    const line = el(
      "div",
      "tl-row" +
        (isNow ? " is-now" : "") +
        (row.tag === "глубоко" ? " strong" : "") +
        (isPast && !isNow ? " is-past" : "") +
        (row.cont ? " is-cont" : "") +
        (from - prevMinutes <= 1 && prevMinutes > 0 ? " joins" : "")
    );
    line.innerHTML = `
      <span class="tl-time">${row.from}<small>–${row.to}</small></span>
      <span class="tl-label">${row.icon ? `<span class="tl-ico">${row.icon}</span>` : ""}${row.label}${
        row.cont ? ' <span class="tl-cont">продолжение</span>' : ""
      }${done ? ` <span class="tl-done">✓ ${LEVEL_TEXT[done]}</span>` : ""}</span>
      ${isNow ? '<span class="tl-now">сейчас</span>' : ""}`;
    root.appendChild(line);
    prevMinutes = to;
  });

  /* касание на телефоне тоже зажигает блок от точки нажатия */
  root.querySelectorAll(".tl-namaz").forEach((node) => {
    node.addEventListener("pointerdown", (e) => {
      const box = node.getBoundingClientRect();
      node.style.setProperty("--mx", `${((e.clientX - box.left) / box.width) * 100}%`);
      node.style.setProperty("--my", `${((e.clientY - box.top) / box.height) * 100}%`);
    });
  });

  if (moment && moment.row && !moment.row.prayer && moment.row.block && !hoursFor(nowKey, moment.row.block)) {
    /* подсказка под расписанием — что отметить прямо сейчас */
    const hint = el("p", "tl-hint", `Сейчас по плану <b>${LEVEL_TEXT[target]}</b> в блоке «${BLOCKS.find((b) => b.id === moment.row.block).name}».`);
    root.appendChild(hint);
  }
}

/* ─────────────── прогресс ─────────────── */

function renderProgress() {
  const cd = closedDays();
  const days30 = lastNKeys(30);
  const marked30 = days30.filter((k) => hoursFor(k) > 0).length;
  const gyms = Object.values(state.gym).reduce((s, w) => s + Object.values(w).filter(Boolean).length, 0);
  const minDays = days30.filter((k) => {
    const levels = BLOCKS.map((b) => levelOf(k, b.id)).filter(Boolean);
    return levels.length > 0 && levels.every((v) => v === "min");
  }).length;

  const todayMin = hoursFor(todayKey());
  const allMin = totalHoursAllTime();
  const weekMin = lastNKeys(7).reduce((sum, k) => sum + hoursFor(k), 0);

  document.getElementById("hoursGrid").innerHTML = `
    <div class="stat stat-hours">
      <div class="stat-val">${fmtShort(todayMin)}<small>ч</small></div>
      <div class="stat-label">сегодня на работу</div>
      <div class="stat-sub">${todayMin ? fmtMinutes(todayMin) : "пока ничего не отмечено"}</div>
    </div>
    <div class="stat stat-hours">
      <div class="stat-val">${fmtShort(allMin)}<small>ч</small></div>
      <div class="stat-label">всего за всё время</div>
      <div class="stat-sub">${allMin ? fmtMinutes(allMin) + " · за 7 дней " + fmtShort(weekMin) + " ч" : "счёт начнётся с первой отметки"}</div>
    </div>`;

  document.getElementById("statGrid").innerHTML = `
    <div class="stat"><div class="stat-val">${cd}</div><div class="stat-label">дней закрыто</div></div>
    <div class="stat"><div class="stat-val">${streak()}</div><div class="stat-label">текущая серия</div></div>
    <div class="stat"><div class="stat-val">${marked30}<small>/30</small></div><div class="stat-label">дней с работой</div></div>
    <div class="stat"><div class="stat-val">${gyms}<small>/24</small></div><div class="stat-label">тренировок</div></div>
    <div class="stat"><div class="stat-val">${state.leetcode.length}</div><div class="stat-label">задач в журнале</div></div>
    <div class="stat"><div class="stat-val">${minDays}</div><div class="stat-label">«минимум-дней»</div></div>`;

  renderHeatmap();
  renderBars();
  renderLeetcode();
}

/* Всего часов за всё время — по всем дням, что есть в state.hours */
function totalHoursAllTime() {
  return Object.keys(state.hours || {}).reduce((sum, k) => sum + hoursFor(k), 0);
}

/* Серия дней с реальной работой (часы > 0) — не путать с серией закрытых дней */
function hoursStreak() {
  let n = 0;
  let cursor = todayKey();
  if (!hoursFor(cursor)) cursor = shiftDay(cursor, -1);
  while (hoursFor(cursor) > 0) {
    n++;
    cursor = shiftDay(cursor, -1);
  }
  return n;
}

function lastNKeys(n) {
  const keys = [];
  let cursor = todayKey();
  for (let i = n - 1; i >= 0; i--) keys.push(shiftDay(cursor, -i));
  return keys;
}

function renderHeatmap() {
  const root = document.getElementById("heatmap");
  root.innerHTML = "";

  const today = todayKey();
  const todayIdx = weekdayIndex(today);
  const start = shiftDay(today, -(28 + todayIdx)); // 5 недель назад, с понедельника
  const total = 5 * 7;

  for (let i = 0; i < total; i++) {
    const key = shiftDay(start, i);
    const count = BLOCKS.filter((b) => hoursFor(key, b.id) > 0).length;
    const lvl = count === 0 ? 0 : count <= 2 ? 1 : count <= 4 ? 2 : 3;

    const cell = el("button", `heat l${lvl}` + (key === today ? " today" : ""));
    cell.type = "button";
    const dt = dateOf(key);
    cell.title = `${humanDate.format(dt)} — ${count ? count + " блоков" : "нет отметок"}`;
    cell.addEventListener("click", () => {
      selectedDate = key;
      document.getElementById("dateInput").value = key;
      switchTab("day");
      renderAll();
    });
    root.appendChild(cell);
  }
}

function renderBars() {
  const keys = lastNKeys(30);
  const root = document.getElementById("bars");
  root.innerHTML = BLOCKS.map((b) => {
    const n = keys.filter((k) => hoursFor(k, b.id) > 0).length;
    const pct = Math.round((n / 30) * 100);
    return `<div class="bar-row">
      <span class="bar-name">${b.icon} ${b.name}</span>
      <span class="bar-track"><span class="bar-fill" style="width:${pct}%"></span></span>
      <span class="bar-val">${n}/30</span>
    </div>`;
  }).join("");
}

/* ─────────────── LeetCode журнал ─────────────── */

function renderLeetcode() {
  const root = document.getElementById("lcList");
  if (!state.leetcode.length) {
    root.innerHTML = `<p class="muted small" style="margin:0">Пока пусто. Записывай каждую задачу — потом видно, какие темы проседают.</p>`;
    return;
  }
  root.innerHTML = "";
  [...state.leetcode].reverse().forEach((item) => {
    const row = el("div", "lc-item");
    row.innerHTML = `<div><div class="nm">${escapeHtml(item.name)}</div><div class="th">${escapeHtml(item.theme || "без темы")} · ${item.date}</div></div>
      <span class="df ${item.diff}">${item.diff}</span>`;
    const del = el("button", "lc-del", "✕");
    del.type = "button";
    del.title = "Удалить";
    del.addEventListener("click", () => {
      state.leetcode = state.leetcode.filter((x) => x.id !== item.id);
      save();
      renderProgress();
      renderHero();
    });
    row.appendChild(del);
    root.appendChild(row);
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ─────────────── правила ─────────────── */

const RULES = [
  ["Не пропускать два дня подряд.", " Сегодня не вышло — завтра возвращаешься хотя бы к минимуму."],
  ["Не навёрстывать пропущенные часы.", " Пропуск — это просто пропуск, а не долг."],
  ["Не увеличивать нагрузку резко.", " Сначала привыкни к норме, потом двигайся дальше."],
  ["YouTube — не обучение,", " если после него ты ничего не попробовал руками."],
  ["Оценивать результат,", " а не количество часов за компьютером."],
  ["Не сидеть в Shorts перед учебным блоком.", " Лучше отложить их до конца запланированного."],
  ["Максимум — не обязательство.", " Обычный день — это норма, а не провал."],
  ["Суббота — ревизия недели.", " Уроки, темы, задачи, отклики, тренировки."],
];

function renderRules() {
  document.getElementById("rules").innerHTML = RULES.map(
    ([a, b], i) => `<div class="rule"><span class="num">${i + 1}</span><div><b>${a}</b>${b}</div></div>`
  ).join("");

  document.getElementById("sources").innerHTML = SOURCES.map(
    (s) => `<li><a href="${s.url}" target="_blank" rel="noopener">${s.name}</a><span>${s.text}</span></li>`
  ).join("");
}

/* ─────────────── табы ─────────────── */

function switchTab(name) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "panel-" + name));
  /* Возврат на страницу — туда же, где остановился. Иначе после перезагрузки
     всегда открывается «День», даже если человек смотрел профиль. */
  try {
    localStorage.setItem(STORE_KEY + ":tab", name);
  } catch {}
  window.scrollTo({ top: 0, behavior: "smooth" });
}

/* последняя открытая вкладка */
(function restoreTab() {
  try {
    const saved = localStorage.getItem(STORE_KEY + ":tab");
    if (saved && document.getElementById("panel-" + saved)) switchTab(saved);
  } catch {}
})();

document.querySelectorAll(".tab").forEach((t) => {
  t.addEventListener("click", () => switchTab(t.dataset.tab));
});

/* ─────────────── дата ─────────────── */

const dateInput = document.getElementById("dateInput");
dateInput.value = selectedDate;

dateInput.addEventListener("change", () => {
  if (!dateInput.value) return;
  selectedDate = dateInput.value;
  renderAll();
});

document.getElementById("prevDay").addEventListener("click", () => {
  selectedDate = shiftDay(selectedDate, -1);
  dateInput.value = selectedDate;
  renderAll();
});

document.getElementById("nextDay").addEventListener("click", () => {
  selectedDate = shiftDay(selectedDate, 1);
  dateInput.value = selectedDate;
  renderAll();
});

/* ─────────────── LeetCode ─────────────── */

document.getElementById("lcAdd").addEventListener("click", () => {
  const name = document.getElementById("lcName").value.trim();
  if (!name) {
    play("nope");
    toast("Напиши название задачи");
    return;
  }
  state.leetcode.push({
    id: Date.now() + "-" + Math.random().toString(36).slice(2, 6),
    name,
    theme: document.getElementById("lcTheme").value.trim(),
    diff: document.getElementById("lcDiff").value,
    date: todayKey(),
  });
  document.getElementById("lcName").value = "";
  document.getElementById("lcTheme").value = "";
  save();
  renderProgress();
  renderHero();
  play("markGood");
  toast("Записано. Теперь задачу нужно повторить через несколько дней.");
});

/* ─────────────── сброс ─────────────── */

document.getElementById("resetBtn").addEventListener("click", () => {
  if (!confirm("Точно удалить все отметки, журнал и статистику?")) return;
  state = cloneDeep(DEFAULT_STATE);
  save();
  selectedDate = todayKey();
  dateInput.value = selectedDate;
  renderAll();
  toast("Всё сброшено. Чистый лист.");
});

/* ─────────────── рендер ─────────────── */


/* ─────────────── мысль дня ─────────────── */

/* Настройки — только в этом браузере: на сервер не уходят, синхронизацию
   и дневник не трогают. По умолчанию цитаты и аят включены, хадис — нет. */
const DAILY_KEY = "vp-tracker-daily";

function dailyPrefs() {
  const def = { quotes: true, ayat: true, hadith: false };
  try {
    const raw = JSON.parse(localStorage.getItem(DAILY_KEY) || "null");
    if (!raw || typeof raw !== "object") return def;
    return {
      quotes: raw.quotes !== false,
      ayat: raw.ayat !== false,
      hadith: raw.hadith === true,
    };
  } catch {
    return def;
  }
}

function setDailyPref(name, on) {
  if (!["quotes", "ayat", "hadith"].includes(name)) return;
  const next = dailyPrefs();
  next[name] = !!on;
  try {
    localStorage.setItem(DAILY_KEY, JSON.stringify(next));
  } catch {
    /* приватный режим — просто не запомнится */
  }
}

/* Карточка «Мысль дня». Считается от текущей даты, а не от выбранной:
   это мысль на сегодня, а не на день, который открыт в календаре. */
function renderDailyCard() {
  const root = document.getElementById("dailyCard");
  if (!root) return;

  const prefs = dailyPrefs();
  const data =
    typeof dailyForDate === "function" ? dailyForDate(new Date(), prefs) : null;
  const thought = data && data.thought;
  const ayah = data && data.ayah;
  const hadith = data && data.hadith;

  if (!thought && !ayah && !hadith) {
    root.hidden = true;
    root.innerHTML = "";
    return;
  }

  const parts = [];
  parts.push('<div class="daily-head"><span class="daily-pill">Мысль дня</span></div>');

  if (thought) {
    parts.push(`<p class="daily-thought">${escapeHtml(thought.text)}</p>`);
    if (thought.src) {
      parts.push(`<p class="daily-src">${escapeHtml(thought.src)}</p>`);
    }
  }

  /* tip — это не аят и не перевод: он идёт отдельной мелкой серой строкой
     и только тогда, когда в данных есть. */
  if (ayah) {
    const label = typeof ayahLabel === "function" ? ayahLabel(ayah) : `${ayah.s}:${ayah.from}`;
    const link = typeof ayahLink === "function" ? ayahLink(ayah) : "";
    parts.push('<div class="daily-ayah">');
    if (ayah.ar) {
      parts.push(
        `<p class="daily-ar" lang="ar" dir="rtl">${escapeHtml(ayah.ar)}</p>`
      );
    }
    parts.push(
      `<p class="daily-meaning">${escapeHtml(ayah.meaning)}</p>`
    );
    parts.push(
      `<p class="daily-caption">смысл аята · <a class="daily-link" href="${escapeHtml(
        link
      )}" target="_blank" rel="noopener">${escapeHtml(label)}</a></p>`
    );
    if (ayah.tip) {
      parts.push(`<p class="daily-tip">${escapeHtml(ayah.tip)}</p>`);
    }
    /* note — оговорка про спорное толкование (у 94:7–8 толкователи расходятся).
       Не показывать её нельзя: смысл подан как единственный, а это не так. */
    if (ayah.note) {
      parts.push(`<p class="daily-note">${escapeHtml(ayah.note)}</p>`);
    }
    parts.push("</div>");
  }

  if (hadith) {
    /* У хадиса поле называется meaning, а не text — в отличие от цитаты.
       Именно на этом карточка однажды показала «undefined». Берём первое
       непустое из обоих: данные могут прийти и в старом формате. */
    const hadithText = hadith.meaning || hadith.text || "";
    parts.push(`<div class="daily-hadith">`);
    if (hadithText) {
      parts.push(`<p class="daily-thought daily-thought-sm">${escapeHtml(hadithText)}</p>`);
    }
    if (hadith.src) {
      parts.push(`<p class="daily-src">${escapeHtml(hadith.src)}</p>`);
    }
    if (hadith.tip) {
      parts.push(`<p class="daily-tip">${escapeHtml(hadith.tip)}</p>`);
    }
    parts.push(`</div>`);
  }

  root.innerHTML = parts.join("");
  root.hidden = false;
}

/* Переключатели в профиле. */
function renderDailyBox() {
  const root = document.getElementById("dailyBox");
  if (!root) return;
  const p = dailyPrefs();
  const rows = [
    ["quotes", "Цитаты и советы", "Мысль дня: короткая цитата или совет."],
    ["ayat", "Аят дня", "Аят с арабским текстом и смыслом на русском."],
    ["hadith", "Хадис дня", "Короткий хадис с источником."],
  ];

  root.innerHTML = rows
    .map(
      ([name, title, sub]) => `
    <div class="daily-toggle">
      <div class="daily-toggle-head">
        <span class="acc-dot ${p[name] ? "on" : "off"}"></span>
        <div class="daily-toggle-title">
          <div class="acc-title">${title}</div>
          <div class="acc-sub">${p[name] ? "Включено." : "Выключено."}</div>
        </div>
      </div>
      <p class="daily-toggle-note">${sub}</p>
      <button class="ghost-btn acc-btn daily-toggle-btn" data-daily="${name}">${p[name] ? "Выключить" : "Включить"}</button>
    </div>`
    )
    .join("");

  root.querySelectorAll("[data-daily]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const name = btn.getAttribute("data-daily");
      setDailyPref(name, !dailyPrefs()[name]);
      renderDailyBox();
      renderDailyCard();
    });
  });
}

function renderAll() {
  if (typeof namazSync === "function" && namazEnabled()) namazSync(selectedDate);
  renderDailyCard();
  renderDayBanner();
  if (typeof renderNamaz === "function") renderNamaz();
  renderModes();
  renderBlocks();
  renderRing();
  renderHero();
  renderProgress();
  renderWeek();
  renderGym();
  renderNow();
  renderTimeline();
  renderAchievements();
}

renderBadDay();
renderRules();
renderAll();

/* ─────────────── новый слой: звук, достижения, офлайн, синк ─────────────── */

initAudioOnFirstGesture();
renderSfxBox();
renderDailyBox();
renderPushBox();

/* Достижения, заработанные до этой версии, отмечаем молча:
   звук и тост — только за то, что случилось при тебе. */
(function unlockExistingQuietly() {
  const fresh = checkAchievements();
  renderAchievements();
  return fresh;
})();

initServiceWorker().then(refreshPushState);
initSync();

/* идущие таймеры обновляем раз в секунду — только цифры, без полной перерисовки */
/* ─────────────── автостоп в конце дня ─────────────── */

/* Таймер, запущенный в дне D, живёт только до 00:00 этого дня. Забытый
   таймер не должен накручивать часы на следующий день, поэтому: как только
   видим в state таймер с датой раньше сегодняшней, закрываем его.
   Порядок такой же, как у ручного стопа:
   1) если в timers.js есть связь — просим сервер остановить: он вернёт
      минуты, уже ограниченные полуночью, и флаг auto_capped;
   2) сервер молчит (офлайн) — пишем локально, считая до 00:00 дня таймера;
   3) показываем один тост на таймер, с датой и числом минут.
   Повторный проход по уже закрытому таймеру ничего не делает: в state
   его больше нет, а на сервере строки уже нет — второй timer_stop вернёт
   stopped: false и ничего не запишет. */
const autoStoppedTimers = new Set();

function stopForgottenTimers() {
  const nowKey = todayKey();
  const forgotten = runningTimers().filter((t) => t.date < nowKey);
  if (!forgotten.length) return;

  forgotten.forEach((t) => {
    const key = t.date + "|" + t.block;
    /* один тост на таймер, даже если тик и focus пришли одновременно */
    if (autoStoppedTimers.has(key)) return;
    autoStoppedTimers.add(key);

    const end = dayEndMs(t.date);
    const started = t.startedAt;
    /* локальный потолок: сколько минут относится к тому дню */
    const cappedMin = Math.max(0, Math.floor((Math.min(Date.now(), end) - started) / 60000));
    const label = blockName(t.block);
    const dateText = DATE_FMT.format(dateOf(t.date));

    const finishLocal = () => {
      const already = savedMinutesFor(t.date, t.block);
      /* не прибавляем поверх того, что мог записать сервер */
      if (already < cappedMin) {
        setBlockTimer(t.date, t.block, null);
        writeMinutes(t.date, t.block, already + cappedMin);
      } else {
        setBlockTimer(t.date, t.block, null);
      }
      /* Полную перерисовку здесь звать нельзя: автостоп срабатывает и из тика,
         в том числе до initSync(). Достаточно обновить то, где видны минуты. */
      renderBlocks();
      renderProgress();
      renderHero();
      renderNow();
      toast(`Таймер за ${dateText} остановлен в 00:00 — записано ${fmtMinutes(cappedMin)}.`);
    };

    if (typeof timerStopRemote !== "function") return finishLocal();

    Promise.resolve(timerStopRemote())
      .then((res) => {
        if (res && res.stopped) {
          /* сервер вернул минуты, уже обрезанные полуночью */
          if (Number.isFinite(Number(res.min)) && res.date && res.block) {
            const at = Number(res.min_at) || Date.now();
            setBlockTimer(res.date, res.block, null);
            touchMinutes(res.date, res.block, at);
            writeMinutes(res.date, res.block, Number(res.min), { at });
          }
          renderBlocks();
          renderProgress();
          renderHero();
          renderNow();
          toast(`Таймер за ${dateText} остановлен в 00:00 — записано ${fmtMinutes(Number(res.min) || 0)}.`);
          return;
        }
        /* stopped: false значит «на сервере таймера уже нет» — тогда минуты
           пишем сами, но только до полуночи. */
        finishLocal();
      })
      .catch(finishLocal);
  });
}

function tickTimerLabel() {
  /* Забытый вчерашний таймер закрываем до отрисовки цифр: иначе человек
     увидит «1440 мин» и только потом тост. */
  stopForgottenTimers();
  const running = runningTimers();
  if (!running.length) return;

  running.forEach((t) => {
    if (t.date !== selectedDate) {
      /* таймер идёт в другом дне — цифры тут не наши, но плашки «сейчас» живут всегда */
      if (typeof renderNow === "function") renderNow();
      return;
    }
    const card = document.querySelector(`.block[data-id="${t.block}"]`);
    if (!card) return;

    const live = hoursFor(selectedDate, t.block);
    const label = card.querySelector(".time-value");
    if (label) {
      label.textContent = fmtMinutes(live);
      label.classList.add("has", "ticking");
    }
    /* Перешли порог по ходу таймера — плашка должна загореться сама. */
    applyLiveLevel(card, t.block, live);
  });
}

/* Плашки уровней и рамка карточки по «живому» времени (записанное + таймер). */
function applyLiveLevel(card, blockId, minutes) {
  const level = levelFromMinutes(blockId, minutes);
  const reached = level ? LEVEL_ORDER[level] : 0;
  const changed = (card.dataset.level || "") !== (level || "");
  card.dataset.level = level || "";
  card.classList.toggle("done", Boolean(level));

  card.querySelectorAll(".level-btn").forEach((btn) => {
    const lvl = btn.dataset.lvl;
    btn.classList.toggle("on", reached >= LEVEL_ORDER[lvl]);
    btn.classList.toggle("current", lvl === level);
  });

  /* Плашка «Сейчас» и полосы прогресса тоже не должны отставать. */
  if (changed) renderProgress();
}
setInterval(tickTimerLabel, 1000);

/* ─────────── напоминания на намаз: за 20 минут и в момент начала ───────────
   Работает, пока вкладка открыта. Пуш из сервис-воркера — отдельная история,
   здесь простые локальные уведомления и тост, чтобы не пропустить. */
const namazNotified = new Set();

/* Отметка «уже показано» — в localStorage, а не только в памяти вкладки.
   Иначе две открытые вкладки показывали одно и то же дважды, а перезагрузка
   в ту же минуту — ещё раз. Ключ = событие + минута (например «2026-11-19:fajr:0»),
   поэтому на следующий день и на следующее событие он другой. */
const NAMAZ_SHOWN_KEY = "vp-tracker-namaz-shown-v1";

function namazShownKey(key) {
  return "namaz:" + key;
}

function namazWasShown(key) {
  if (namazNotified.has(key)) return true;
  try {
    const raw = JSON.parse(localStorage.getItem(NAMAZ_SHOWN_KEY) || "{}");
    return Boolean(raw && raw[namazShownKey(key)]);
  } catch {
    return false;
  }
}

function namazMarkShown(key) {
  namazNotified.add(key);
  try {
    const nowMin = Math.floor(Date.now() / 60000);
    const raw = JSON.parse(localStorage.getItem(NAMAZ_SHOWN_KEY) || "{}");
    const next = {};
    /* старые записи (позавчерашние) не копим: храним только сегодняшние */
    Object.keys(raw || {}).forEach((k) => {
      if (raw[k] >= nowMin - 60 * 24) next[k] = raw[k];
    });
    next[namazShownKey(key)] = nowMin;
    localStorage.setItem(NAMAZ_SHOWN_KEY, JSON.stringify(next));
  } catch {
    /* приватный режим — остаётся защита в памяти */
  }
}

function namazTick() {
  if (typeof namazEnabled !== "function" || !namazEnabled()) return;
  const now = new Date();
  const nowKey = keyOf(now);
  if (namazSkipToday()) return;
  const nowMin = now.getHours() * 60 + now.getMinutes();

  /* подъём на фаджр: за 10 минут до него и в сам момент */
  const night = nightNow(now);
  if (night) {
    const p = night.plan;
    [[p.wake, `Подъём на фаджр — намаз в ${p.fajrTime}.`], [p.fajr, `Время фаджра — ${p.fajrTime}. До восхода ${p.sunriseTime}.`]].forEach(([at, text]) => {
      const key = `wake:${nowKey}:${at}`;
      if (nowMin !== at || namazWasShown(key)) return;
      namazMarkShown(key);
      toast(text);
      if (typeof Notification !== "undefined" && Notification.permission === "granted" && document.hidden) {
        try {
          new Notification("🕌 Фаджр", { body: text, icon: "./icon-192.png", tag: "namaz-wake" });
        } catch {
          /* молча */
        }
      }
      if (typeof play === "function") play("tick");
    });
    return;
  }

  namazDay(nowKey).forEach((p) => {
    [20, 0].forEach((ahead) => {
      const key = `${nowKey}:${p.id}:${ahead}`;
      if (nowMin !== p.at - ahead || namazWasShown(key)) return;
      namazMarkShown(key);
      const text =
        ahead === 0
          ? `Время ${p.name} — ${p.time}.`
          : `${p.name} через 20 минут — в ${p.time}.`;
      toast(text);
      if (typeof Notification !== "undefined" && Notification.permission === "granted" && document.hidden) {
        try {
          new Notification("🕌 " + p.name, { body: text, icon: "./icon-192.png", tag: "namaz-" + p.id });
        } catch {
          /* браузер может запретить — молча живём дальше */
        }
      }
      if (typeof play === "function") play("tick");
    });
  });
}
setInterval(namazTick, 20000);

/* ─────────── расписание намаза из API ───────────
   Один раз при загрузке, дальше — при смене месяца/даты и по таймеру.
   Всё кешируется в localStorage, поэтому офлайн ничего не ломается. */
var namazFetching = false;

function namazSync(dateKey) {
  if (typeof namazRefresh !== "function") return;
  if (!namazEnabled()) return;
  if (namazFetching) return;
  /* месяц уже в кеше и свежий — сеть не дёргаем */
  if (typeof namazApiFresh === "function" && namazApiFresh((dateKey || todayKey()).slice(0, 7))) return;
  namazFetching = true;
  namazRefresh(dateKey || todayKey(), {
    onUpdate: () => {
      renderNamaz();
      renderNow();
      renderTimeline();
    },
  })
    .catch(() => null)
    .then(() => {
      namazFetching = false;
    });
}

/* плашка «Сейчас» живёт сама: раз в 30 секунд и при возврате во вкладку */
setInterval(() => {
  renderNow();
  const panel = document.getElementById("panel-day");
  if (panel && panel.classList.contains("active")) renderTimeline();
  /* идущий таймер мог пересечь порог — перерисовываем блоки, даже без клика */
  if (runningTimers().length) renderBlocks();
}, 30000);

/* Вернулись в окно — сразу проверяем забытые таймеры, не дожидаясь тика. */
window.addEventListener("focus", () => stopForgottenTimers());
window.addEventListener("pageshow", () => stopForgottenTimers());

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    stopForgottenTimers();
    renderNow();
    if (typeof namazSync === "function") namazSync(selectedDate);
    if (selectedDate !== todayKey()) return;
    renderTimeline();
  }
});

/* версия сборки — чтобы при жалобе «не работает» было видно, что открыто */
(function showBuild() {
  const root = document.getElementById("profileBuild");
  if (!root) return;
  root.textContent = "Трекер · " + BUILD_LABEL + " · данные локально и в аккаунте";
})();

/* подсказка при первом визите */
if (!localStorage.getItem(STORE_KEY + ":seen")) {
  localStorage.setItem(STORE_KEY + ":seen", "1");
  setTimeout(() => toast("Начни с одного блока. Даже 20 минут считаются."), 900);
}

/* ─────────────── настройки звука ─────────────── */

function renderNamazBox() {
  const root = document.getElementById("namazBox");
  if (!root) return;
  const on = namazEnabled();
  const nowKey = todayKey();
  const t = namazTimes(nowKey);
  const skipped = namazSkipToday();

  root.innerHTML = `
    <div class="acc-row">
      <span class="acc-dot ${on ? "on" : "off"}"></span>
      <div>
        <div class="acc-title">Намаз · ${NAMAZ_CITY.name}</div>
        <div class="acc-sub">${
          on
            ? `${t.source}. Восход ${t.sunrise || "—"}, фаджр ${t.fajr} — подъём в это время. Отметки намазов и напоминание за 20 минут до и в момент начала.`
            : "Блок намаза скрыт."
        }</div>
      </div>
    </div>
    <div class="sfx-actions">
      <button class="ghost-btn acc-btn" id="namazToggle">${on ? "Выключить" : "Включить"}</button>
      ${on ? `<button class="ghost-btn acc-btn" id="namazRefreshBtn">Обновить из API</button>` : ""}
      ${on ? `<button class="ghost-btn acc-btn" id="namazSkipBtn">${skipped ? "Вернуть намаз на сегодня" : "Пропустить сегодня"}</button>` : ""}
    </div>`;

  document.getElementById("namazToggle").addEventListener("click", () => {
    state.namazOn = !on;
    save();
    renderNamazBox();
    renderNamaz();
    renderNow();
  });

  const refreshBtn = document.getElementById("namazRefreshBtn");
  if (refreshBtn) {
    refreshBtn.addEventListener("click", async () => {
      refreshBtn.disabled = true;
      refreshBtn.textContent = "Обновляю…";
      const ok = await namazRefresh(selectedDate, { force: true });
      renderNamazBox();
      renderNamaz();
      renderNow();
      renderTimeline();
      toast(ok ? "Расписание обновлено из API" : "API недоступен — остаёмся на кеше");
    });
  }

  const skipBtn = document.getElementById("namazSkipBtn");
  if (skipBtn) {
    skipBtn.addEventListener("click", () => {
      setNamazSkipToday(!skipped);
      renderNamazBox();
      renderNamaz();
      renderNow();
    });
  }
}

renderNamazBox();

function renderSfxBox() {
  const root = document.getElementById("sfxBox");
  if (!root) return;
  const on = sfxEnabled();

  root.innerHTML = `
    <div class="acc-row">
      <span class="acc-dot ${on ? "on" : "off"}"></span>
      <div>
        <div class="acc-title">Звуки достижений</div>
        <div class="acc-sub">${on ? "Короткий приятный сигнал при отметке, закрытии дня и новых достижениях." : "Выключены — тишина."}</div>
      </div>
    </div>
    <div class="sfx-actions">
      <button class="ghost-btn acc-btn" id="sfxToggle">${on ? "Выключить" : "Включить"}</button>
      <button class="ghost-btn acc-btn" id="sfxTest">Проверить звук</button>
    </div>`;

  document.getElementById("sfxToggle").addEventListener("click", () => {
    setSfxEnabled(!on);
    renderSfxBox();
    if (!on) play("markGood");
  });

  document.getElementById("sfxTest").addEventListener("click", () => {
    const wasOn = sfxEnabled();
    if (!wasOn) setSfxEnabled(true);
    SFX.achievement();
    if (!wasOn) setTimeout(() => setSfxEnabled(false), 100);
  });
}

renderSfxBox();

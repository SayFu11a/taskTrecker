/* ── Стена прогресса ─────────────────────────────────────────────────
   Год работы одной картинкой и календарь недель жизни.

   1. Тепловая карта года: 53 недели × 7 дней, неделя с понедельника.
      Цвет клетки — XP дня относительно цели дня (DAILY_GOAL по режиму
      ТОГО дня, а не сегодняшнего):
        нет XP       — серый;
        меньше 50 %  — синий;
        50 %…цель    — фиолетовый;
        цель и выше  — золотой.
      Дни из будущего остаются пустыми. XP по дням не пересчитываем:
      levels.js уже считает его в byDay, берём оттуда через __vpLevels.

   2. Строка итогов: всего часов, дней в золоте, текущая серия —
      всё из существующих функций (totalHoursAllTime, streak).

   3. Календарь недель жизни: 90 лет × 52 недели, клетка = неделя.
      Прожитые закрашены, текущая подсвечена. Без «осталось жить»:
      только «Прожито недель: N». Дата рождения — в профиле.

   Ленивая отрисовка: карта года считается всегда (это дёшево — обход
   byDay), а календарь жизни рисуется только на «Прогрессе» и «Профиле»
   и только когда вкладка реально открыта.

   Своих todayKey / shiftDay / saveLocalOnly нет — берём из app.js. */

/* ─────────── состояние ─────────── */

/* Время по серверным часам: дата рождения должна быть помечена одинаково
   на всех устройствах, а часы телефона могут врать. srvNowMs() из app.js
   делает ровно это. */
function lifeNow() {
  return typeof srvNowMs === "function" ? srvNowMs() : Date.now();
}

/* Жизнь хранится тремя независимыми частями:
     birth — "YYYY-MM-DD", at — время правки даты рождения;
     epochs — { items: [{ id, name, start, color }], at };
     marks  — { items: [{ id, date, text }], at }.
   У каждой части своё at: правка эпох не должна перебивать более свежую
   дату рождения с другого устройства. Старые данные без epochs и marks
   остаются рабочими — здесь они дополняются пустыми списками. */
function lifeState() {
  if (!state.life || typeof state.life !== "object") state.life = {};
  const l = state.life;
  if (typeof l.birth !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(l.birth)) {
    if (l.birth !== undefined) delete l.birth;
  }
  if (!Number.isFinite(Number(l.at))) l.at = 0;
  /* Горизонт: сколько лет в календаре. Отдельное поле со своим временем
     правки — у каждого решения в жизни своя метка. */
  if (!Number.isFinite(Number(l.yearsAt))) l.yearsAt = 0;
  l.years = clampYears(l.years);
  partState(l, "epochs");
  partState(l, "marks");
  return l;
}

/* Границы горизонта. По умолчанию — 74 года: средняя продолжительность
   жизни мужчин по Росстату за 2023 год. Это среднее, а не прогноз, поэтому
   поле можно двигать в обе стороны от 60 до 100. */
const LIFE_YEARS_DEFAULT = 74;
const LIFE_YEARS_MIN = 60;
const LIFE_YEARS_MAX = 100;

function clampYears(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return LIFE_YEARS_DEFAULT;
  return Math.min(LIFE_YEARS_MAX, Math.max(LIFE_YEARS_MIN, Math.round(n)));
}

/* Сколько лет в календаре прямо сейчас — из настроек. */
function lifeYears() {
  return lifeState().years;
}

/* Часть жизни со списком: { items: [], at: 0 }. Чинит мусор в данных. */
function partState(l, name) {
  const cur = l[name];
  if (!cur || typeof cur !== "object" || Array.isArray(cur)) {
    l[name] = { items: [], at: 0 };
    return l[name];
  }
  if (!Array.isArray(cur.items)) cur.items = [];
  if (!Number.isFinite(Number(cur.at))) cur.at = 0;
  cur.items = cur.items.filter((it) => it && typeof it === "object");
  return cur;
}

/* Список эпох и вех — только валидные записи, без мусора. */
function lifeEpochs() {
  return lifeState().epochs.items.filter((e) => isIsoDate(e.start) && String(e.name || "").trim());
}

function lifeMarks() {
  return lifeState().marks.items.filter((m) => isIsoDate(m.date) && String(m.text || "").trim());
}

/* Общая запись: меняем одну часть, отмечаем время, сохраняем, шлём.
   Как writeRewards: сохранение и сброс снимка отправки не забываются. */
function writeLifePart(name, mutate) {
  const l = lifeState();
  const part = partState(l, name);
  mutate(part);
  part.at = lifeNow();
  saveLocalOnly();
  if (typeof settingsPushedSnapshot !== "undefined") settingsPushedSnapshot = null;
  if (typeof syncSoon === "function") syncSoon();
  return part;
}

/* Своя метка времени для новой записи: нужна стабильная, а не Date.now(),
   иначе две правки в одну миллисекунду не различить. */
let lifeSeq = 0;
function lifeId(prefix) {
  lifeSeq++;
  return `${prefix}-${lifeNow().toString(36)}-${lifeSeq.toString(36)}`;
}

/* ─────────── эпохи ─────────── */

/* Палитра из восьми цветов. Порядок — от спокойных к ярким; цвет хранится
   в записи эпохи (color: "c3"), поэтому тема может его перекрашивать. */
const LIFE_PALETTE = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"];
const LIFE_COLOR_NAMES = {
  c1: "лазурь", c2: "бирюза", c3: "зелёный", c4: "олива",
  c5: "янтарь", c6: "коралл", c7: "роза", c8: "лиловый",
};

function addEpoch(name, start, color) {
  const cleanName = String(name || "").trim().slice(0, 60);
  if (!cleanName) return null;
  if (!isIsoDate(start)) return null;
  const c = LIFE_PALETTE.includes(color) ? color : LIFE_PALETTE[0];
  return writeLifePart("epochs", (part) => {
    part.items.push({ id: lifeId("e"), name: cleanName, start, color: c });
  });
}

function removeEpoch(id) {
  return writeLifePart("epochs", (part) => {
    part.items = part.items.filter((e) => e.id !== id);
  });
}

/* Эпохи по порядку начала: следующая эпоха «закрывает» предыдущую. */
function sortedEpochs() {
  return lifeEpochs().slice().sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

/* Какая эпоха действует в этот день. Эпоха покрывает дни от своего начала
   до начала следующей по порядку (не включая). Если эпохи начинаются в один
   день — побеждает та, что раньше в списке после сортировки (устойчиво).
   Возвращает { epoch, index } или null. */
function epochAt(dateKey, epochs) {
  const list = epochs || sortedEpochs();
  if (!isIsoDate(dateKey)) return null;
  let found = null;
  list.forEach((e, i) => {
    if (e.start <= dateKey) found = { epoch: e, index: i };
  });
  return found;
}

/* Цвет дня по эпохам: прожитые — полным цветом, будущие — бледным.
   Эпоха, начавшаяся в будущем, не красит ничего (иначе весь «хвост»
   календаря был бы закрашен ещё не наступившим цветом). */
function epochCell(dateKey, today, epochs) {
  const hit = epochAt(dateKey, epochs);
  if (!hit) return null;
  /* id эпохи нужен наведению: по нему подсвечиваются все её недели. */
  return { color: hit.epoch.color, id: hit.epoch.id, future: dateKey > today };
}

/* ─────────── вехи ─────────── */

function addMark(date, text) {
  const clean = String(text || "").trim().slice(0, 60);
  if (!clean) return null;
  if (!isIsoDate(date)) return null;
  return writeLifePart("marks", (part) => {
    /* Две вехи на одну дату — нормально, но точный дубль не плодим:
       чаще это двойной клик, чем осмысленный повтор. */
    if (part.items.some((m) => m.date === date && m.text === clean)) return;
    part.items.push({ id: lifeId("m"), date, text: clean });
  });
}

function removeMark(id) {
  return writeLifePart("marks", (part) => {
    part.items = part.items.filter((m) => m.id !== id);
  });
}

/* Вехи по дате: без этого порядок в списке зависит от порядка добавления. */
function sortedMarks() {
  return lifeMarks().slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/* Номер недели жизни для даты: сколько недель прошло от рождения.
   null — если дата раньше рождения или даты рождения нет. */
function markWeekIndex(dateKey, birth) {
  /* birth проверяем явно: isIsoDate(undefined) вернёт false, но вызов
     с датой рождения без аргумента не должен давать «нулевую неделю». */
  if (!isIsoDate(dateKey) || !isIsoDate(birth)) return null;
  if (!String(birth || "").trim()) return null;
  const b = isoToUtc(birth);
  const d = isoToUtc(dateKey);
  if (b === null || d === null || d < b) return null;
  const week = Math.floor((d - b) / (7 * 86_400_000));
  if (week >= lifeYears() * LIFE_WEEKS_PER_YEAR) return null;
  return week;
}

/* Единственное место, где пишется дата рождения: как writeRewards и
   writeDayPlan — сохранение и сброс снимка отправки не забываются. */
function writeLife(birth) {
  const l = lifeState();
  const clean = String(birth || "").trim();
  /* Дата > неверная: браузер молча оставляет поле пустым (30 февраля в
     <input type="date"> не вводится), поэтому пустое поле при уже сохранённой
     дате — это ошибка ввода, а не «стереть». Ничего не меняем и говорим. */
  if (!clean && l.birth) return { invalid: true };
  if (!clean) {
    l.birth = "";
    l.at = lifeNow();
  } else {
    if (!isIsoDate(clean)) return { invalid: true };
    l.birth = clean;
    l.at = lifeNow();
  }
  saveLocalOnly();
  if (typeof settingsPushedSnapshot !== "undefined") settingsPushedSnapshot = null;
  if (typeof syncSoon === "function") syncSoon();
  return l;
}

/* Горизонт: то же самое, что writeLife, но своё поле и своя метка времени.
   Вне 60…100 — ошибка ввода, а не «зажми в границы»: человек должен
   видеть, что не так, а не молча получить другое число. */
function writeLifeYears(years) {
  const n = Number(years);
  if (!Number.isFinite(n) || n < LIFE_YEARS_MIN || n > LIFE_YEARS_MAX) return { invalid: true };
  const l = lifeState();
  l.years = Math.round(n);
  l.yearsAt = lifeNow();
  /* Кэш разметки в карточке сбрасываем здесь: горизонт меняет и сетку, и
     счётчик, а renderAll может прийти раньше, чем кто-то нажмёт «открыть».
     Без сброса карточка показывала бы старый горизонт до полной перерисовки. */
  invalidateLifeCard();
  saveLocalOnly();
  if (typeof settingsPushedSnapshot !== "undefined") settingsPushedSnapshot = null;
  if (typeof syncSoon === "function") syncSoon();
  return l;
}

/* Сбросить кэш разметки карточки: следующая отрисовка соберёт её заново. */
function invalidateLifeCard() {
  const root = typeof document !== "undefined" ? document.getElementById(LIFE_CARD_ID) : null;
  if (root) root.dataset.html = "";
}

/* «2026-12-05» и правда существует: 2026-02-30 не пройдёт. */
function isIsoDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ""))) return false;
  const [y, m, d] = String(s).split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/* ─────────── карта года ─────────── */

/* XP за день и цель этого дня. XP берём из levels.js (byDay), ничего не
   пересчитываем: там уже учтены бонусы, план и закрытые блоки. */
function wallDayXp(key, byDay) {
  const xp = Number((byDay || {})[key]) || 0;
  const goals = (window.__vpLevels && window.__vpLevels.DAILY_GOAL) || { bad: 60, norm: 150, good: 250 };
  const goal = goals[modeFor(key)] || goals.norm;
  return { xp, goal, share: goal > 0 ? xp / goal : 0 };
}

/* Цвет клетки по XP относительно цели дня:
   0 — пусто, <50 % — «мало», 50 %…цель — «половина», цель и выше — «цель».
   Пороги строгие, чтобы ровно 50 % и ровно цель попадали в старшую группу:
   человек, дошедший до цели, не должен видеть «почти». */
function wallLevel(xp, goal) {
  if (!(xp > 0)) return "wall-0";
  if (!(goal > 0)) return "wall-1";
  if (xp >= goal) return "wall-3";
  if (xp * 2 >= goal) return "wall-2";
  return "wall-1";
}

/* Начало недели (понедельник) для ключа даты. */
function weekStartKey(key) {
  const [y, m, d] = String(key).split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const wd = (dt.getDay() + 6) % 7; // понедельник = 0
  dt.setDate(dt.getDate() - wd);
  return keyOf(dt);
}

/* Сетка года: 53 колонки (недели) × 7 строк (дни с понедельника).
   Заканчивается текущей неделей, то есть последняя колонка — эта неделя. */
function wallWeeks(today) {
  const lastMonday = weekStartKey(today || todayKey());
  const weeks = [];
  for (let w = 52; w >= 0; w--) {
    const monday = shiftDay(lastMonday, -7 * w);
    const days = [];
    for (let d = 0; d < 7; d++) {
      const key = shiftDay(monday, d);
      days.push({ key, future: key > (today || todayKey()) });
    }
    weeks.push({ monday, days, current: w === 0 });
  }
  return weeks;
}

/* Месяцы над картой: подпись ставим на первой полной неделе месяца. */
function wallMonthMarks(weeks) {
  const marks = [];
  let seen = "";
  weeks.forEach((week, i) => {
    const first = week.days[0].key;
    const month = first.slice(0, 7);
    if (month !== seen) {
      seen = month;
      marks.push({ index: i, label: MONTH_SHORT[Number(first.slice(5, 7)) - 1] });
    }
  });
  return marks;
}

const MONTH_SHORT = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const WEEKDAY_SHORT = ["пн", "", "ср", "", "пт", "", "вс"];

/* Сводка над картой: часы, дни в золоте, серия. Всё из существующих функций. */
function wallSummary(today) {
  const model = typeof window !== "undefined" && window.__vpLevels ? window.__vpLevels.computeXp() : { byDay: {} };
  const byDay = model.byDay || {};
  const weeks = wallWeeks(today);
  let gold = 0;
  weeks.forEach((week) => {
    week.days.forEach((day) => {
      if (day.future) return;
      const { xp, goal } = wallDayXp(day.key, byDay);
      if (wallLevel(xp, goal) === "wall-3") gold++;
    });
  });
  return {
    hours: typeof totalHoursAllTime === "function" ? totalHoursAllTime() : 0,
    gold,
    streak: typeof streak === "function" ? streak() : 0,
  };
}

/* ─────────── календарь недель жизни ─────────── */

const LIFE_WEEKS_PER_YEAR = 52;

/* Сколько недель прожито к сегодняшнему дню. Считаем по календарным
   неделям от даты рождения: целые годы дают 52 недели, остаток — по дням.
   Ограничиваем сверху горизонтом (years × 52), чтобы сетка не переполнялась. */
function lifeWeeksLived(birth, today, years) {
  if (!isIsoDate(birth)) return 0;
  const b = isoToUtc(birth);
  const t = isoToUtc(today || todayKey());
  if (!b || !t || t < b) return 0;
  const days = Math.floor((t - b) / 86_400_000);
  const weeks = Math.floor(days / 7);
  const limit = clampYears(years || lifeYears()) * LIFE_WEEKS_PER_YEAR;
  return Math.max(0, Math.min(limit, weeks));
}

function isoToUtc(key) {
  if (!isIsoDate(key)) return null;
  const [y, m, d] = String(key).split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/* Сетка жизни: массив лет, в каждом 52 клетки. Прожито — закрашено,
   текущая неделя — подсвечена.
   У каждой клетки есть дата начала недели (born + n × 7 дней) — по ней
   красятся эпохи и ставятся вехи; без неё пришлось бы считать обратно
   от «сегодня» и путаться на краях. */
function lifeGrid(birth, today, horizon) {
  const yearsCount = clampYears(horizon || lifeYears());
  const lived = lifeWeeksLived(birth, today, yearsCount);
  const total = yearsCount * LIFE_WEEKS_PER_YEAR;
  const born = isoToUtc(birth);
  const epochs = sortedEpochs();
  const years = [];
  for (let y = 0; y < yearsCount; y++) {
    const cells = [];
    for (let w = 0; w < LIFE_WEEKS_PER_YEAR; w++) {
      const n = y * LIFE_WEEKS_PER_YEAR + w;
      const key = born === null ? null : isoFromUtc(born + n * 7 * 86_400_000);
      /* Цвет эпохи считаем здесь же: клетка сама знает, в какой цвет её
         красить и полным или бледным. Иначе пришлось бы ещё раз проходить
         по эпохам в шаблоне и держать две копии правил. */
      const ep = key ? epochCell(key, today, epochs) : null;
      cells.push({
        n,
        key,
        lived: n < lived,
        current: n === lived && lived < total,
        epoch: ep ? ep.color : null,
        epochBand: ep ? ep.id : null,
        future: ep ? ep.future : false,
      });
    }
    years.push(cells);
  }
  return { lived, total, years };
}

/* Обратно из миллисекунд UTC в ключ «YYYY-MM-DD». */
function isoFromUtc(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/* ─────────── геометрия графика и раскладка выносок ───────────

   Отдельный слой, потому что это чистая арифметика: её можно проверить
   тестами, не открывая браузер, и она одна на карточку и на развёрнутый
   режим. */

/* Расстояние между осями: клетка, зазор между клетками, зазор между
   строками. Одинаково для карточки и для полного экрана — иначе
   раскладка выносок считалась бы по одной арифметике, а рисовалась по
   другой. */
const LIFE_GAP = 2;

function lifePitch(cell) {
  const c = Math.max(1, Number(cell) || 0);
  return { cell: c, gap: LIFE_GAP, pitch: c + LIFE_GAP };
}

/* Пересекаются ли два отрезка по-настоящему: касание краем и общий конец
   пересечением не считаются, иначе выноска, выходящая из угла подписи,
   вечно «наезжала» бы сама на себя. */
/* Пересекаются ли отрезки p1–p2 и p3–p4. Всегда четыре точки {x,y}:
   перегрузки «то ли линия, то ли точка» путались в аргументах (линия,
   переданная вторым аргументом, читалась как точка). Линию из записи
   выноски разворачивают в две точки на месте вызова. */
function segsCross(p1, p2, p3, p4) {
  if (!p1 || !p2 || !p3 || !p4) return false;
  const rx = p2.x - p1.x;
  const ry = p2.y - p1.y;
  const sx = p4.x - p3.x;
  const sy = p4.y - p3.y;
  const qx = p3.x - p1.x;
  const qy = p3.y - p1.y;
  const den = rx * sy - ry * sx;
  const EPS = 1e-9;
  if (Math.abs(den) < EPS) {
    /* Параллельны: либо не пересекаются, либо лежат на одной прямой —
       тогда проверяем перекрытие по параметру. */
    const len2 = rx * rx + ry * ry;
    if (len2 < EPS) return false;
    if (Math.abs(qx * ry - qy * rx) > EPS) return false;
    const t0 = (qx * rx + qy * ry) / len2;
    const t1 = ((p4.x - p1.x) * rx + (p4.y - p1.y) * ry) / len2;
    const lo = Math.max(0, Math.min(t0, t1));
    const hi = Math.min(1, Math.max(t0, t1));
    return hi - lo > 1e-6;
  }
  /* t и u — доли вдоль каждого отрезка; строгие границы: касание углом
     или общий конец пересечением не считаем. */
  const t = (qx * sy - qy * sx) / den;
  const u = (qx * ry - qy * rx) / den;
  return t > EPS && t < 1 - EPS && u > EPS && u < 1 - EPS;
}

/* Пересекает ли линия {x1,y1,x2,y2} прямоугольник подписи: проверяются
   четыре стороны. */
function segHitsRect(line, p) {
  const a = { x: line.x1, y: line.y1 };
  const b = { x: line.x2, y: line.y2 };
  const c = [
    { x: p.x, y: p.y },
    { x: p.x + p.w, y: p.y },
    { x: p.x + p.w, y: p.y + p.h },
    { x: p.x, y: p.y + p.h },
  ];
  for (let i = 0; i < 4; i++) {
    if (segsCross(a, b, c[i], c[(i + 1) % 4])) return true;
  }
  return false;
}

/* Раскладка подписей вех слева от графика.

   items — [{ id, week, text }], week — номер недели жизни (0 = первая).
   rowsTop — Y каждой строки в координатах SVG, cellSize — сторона клетки.
   Возвращает подписи с координатами и выносками к клеткам:
     { id, week, text, lines, x, y, w, h, cx, cy, ring, line: {x1,y1,x2,y2} }
   x — левый край подписи, текст прижат к правому краю (text-anchor: end),
   x + w — её правый край, оттуда и выходит выноска.

   Подпись стремится встать по центру своей строки. Если место занято,
   она сдвигается вниз с шагом minGap (по умолчанию 6 px). Отдельно
   проверяются выноски: диагональ может пройти через чужую подпись, и
   тогда подпись тоже уезжает ниже — иначе текст не прочитать.

   Порядок — по неделе, от прошлого к будущему: так выноски не путаются,
   а подписи не перескакивают местами при добавлении новой вехи. */
function calloutLayout(items, cellSize, rowsTop, opts) {
  const o = opts || {};
  const { cell, pitch } = lifePitch(cellSize);
  const gap = o.minGap === undefined ? 6 : Number(o.minGap);
  const w = Number(o.width) || 170;
  const lineH = Number(o.lineHeight) || 14;
  const xRight = Number(o.xRight) || w;
  /* Сетка начинается не от нуля SVG: слева колонка возраста и зона
     выносок. Без сдвига линии уходили бы левее своих клеток. */
  const gridX = Number(o.gridX) || 0;
  const ring = Number(o.ring) || Math.max(2, Math.round(cell * 0.55));
  const rows = Array.isArray(rowsTop) ? rowsTop : [];
  const rowTop = (i) => (i >= 0 && i < rows.length && Number.isFinite(rows[i]) ? rows[i] : null);

  /* Ширина подписи до 170 px, шрифт 11 px: в строку влезает ~30 знаков.
     Всегда 2–3 строки, как в макете: одна строка выноску не оправдывает. */
  const countLines = (text) => {
    const t = String(text || "").trim();
    if (!t) return 2;
    return Math.max(2, Math.min(3, Math.ceil(t.length / 30)));
  };

  /* Перенос по словам; слово длиннее строки режем принудительно. */
  const wrap = (text, max) => {
    const words = String(text || "").trim().split(/\s+/).filter(Boolean);
    const out = [];
    let cur = "";
    for (const word of words) {
      if (word.length > max) {
        if (cur) {
          out.push(cur);
          cur = "";
        }
        for (let i = 0; i < word.length; i += max) out.push(word.slice(i, i + max));
        continue;
      }
      const next = cur ? cur + " " + word : word;
      if (next.length > max && cur) {
        out.push(cur);
        cur = word;
      } else cur = next;
    }
    if (cur) out.push(cur);
    if (!out.length) out.push("");
    return out.slice(0, 3);
  };

  const rectOf = (p) => ({ x: p.x, y: p.y, w: p.w, h: p.h });

  /* Сталкивается ли подпись с уже поставленными: прямоугольником или
     своей выноской. */
  const clashes = (rec, others) =>
    others.some((p) => {
      if (hitsRect(rectOf(rec), p)) return true;
      /* Подпись уже стоит, а её выноска может пройти сквозь эту. */
      return rec.line ? segHitsRect(rec.line, p) : false;
    });

  const list = (Array.isArray(items) ? items : [])
    .filter((it) => it && Number.isFinite(Number(it.week)) && Number(it.week) >= 0)
    .slice()
    .sort((a, b) => Number(a.week) - Number(b.week));

  const placed = [];
  list.forEach((it) => {
    const week = Math.floor(Number(it.week));
    const row = Math.floor(week / LIFE_WEEKS_PER_YEAR);
    const top = rowTop(row);
    if (top === null) return;

    const h = countLines(it.text) * lineH;
    const yCenter = top + cell / 2;
    const cellX = gridX + (week % LIFE_WEEKS_PER_YEAR) * pitch + cell / 2;

    /* Целимся по центру своей строки, дальше — только вниз. */
    let y = yCenter - h / 2;
    let rec = null;
    for (let guard = 0; guard < 400; guard++) {
      rec = {
        id: it.id,
        week,
        text: String(it.text || ""),
        lines: wrap(it.text, 30),
        x: xRight - w,
        y,
        w,
        h,
        cx: cellX,
        cy: yCenter,
        ring,
        line: { x1: xRight, y1: y + h / 2, x2: cellX, y2: yCenter },
      };
      if (!clashes(rec, placed)) break;
      /* Сдвигаем сразу под самую нижнюю из тех, с кем столкнулись, — иначе
         на каждые 6 px приходился бы новый проход. */
      const blockers = placed.filter((p) => hitsRect(rectOf(rec), p) || clashes(rec, [p]));
      const bottom = blockers.length ? Math.max(...blockers.map((p) => p.y + p.h)) : y + h;
      y = Math.max(y + 1, bottom + gap);
    }
    placed.push(rec);
  });

  return placed;
}

/* Прямоугольник подписи против уже поставленной: касание краями — не
   наложение, поэтому сравнения строгие. */
function hitsRect(a, b) {
  return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
}

/* ─────────── интерфейс ─────────── */

const WALL_CARD_ID = "wallCard";

/* Карточка на «Прогрессе», сразу после «Последних 5 недель». */
function wallCardRoot() {
  let root = document.getElementById(WALL_CARD_ID);
  if (root) return root;
  const anchor = document.getElementById("heatmap") ? document.getElementById("heatmap").closest(".card") : null;
  const panel = document.getElementById("panel-progress");
  if (!panel) return null;
  root = document.createElement("div");
  root.id = WALL_CARD_ID;
  root.className = "card wall-card";
  if (anchor && anchor.parentNode === panel) anchor.parentNode.insertBefore(root, anchor.nextSibling);
  else panel.appendChild(root);

  /* Клик по клетке — что за день. Делегирование: клеток 371. */
  root.addEventListener("click", (e) => {
    const cell = e.target.closest("[data-wall-day]");
    if (!cell) return;
    const key = cell.dataset.wallDay;
    const model = window.__vpLevels ? window.__vpLevels.computeXp() : { byDay: {} };
    const { xp, goal } = wallDayXp(key, model.byDay || {});
    const minutes = typeof hoursFor === "function" ? hoursFor(key) : 0;
    const title = typeof fmtMinutes === "function" ? fmtMinutes(minutes) : minutes + " мин";
    if (typeof toast === "function") toast(`${ruDate(key)} · ${title} · ${xp} / ${goal} XP`);
  });
  return root;
}

/* «2026-12-05» → «5 декабря 2026». */
function ruDate(key) {
  if (!isIsoDate(key)) return String(key || "");
  const [y, m, d] = key.split("-").map(Number);
  const months = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  return `${d} ${months[m - 1]} ${y}`;
}

function wallCardHTML(today) {
  const weeks = wallWeeks(today);
  const model = window.__vpLevels ? window.__vpLevels.computeXp() : { byDay: {} };
  const byDay = model.byDay || {};
  const sum = wallSummary(today);
  const marks = wallMonthMarks(weeks);

  /* Месяцы: подпись над первой неделей месяца. */
  const monthRow = weeks
    .map((_, i) => {
      const m = marks.find((x) => x.index === i);
      return `<span class="wall-month">${m ? m.label : ""}</span>`;
    })
    .join("");

  /* Дни недели слева: пн, ср, пт, вс. */
  const dayLabels = WEEKDAY_SHORT.map((d) => `<span class="wall-wd">${d}</span>`).join("");

  /* Колонки — недели. Внутри 7 клеток сверху вниз: пн…вс. */
  const grid = weeks
    .map((week) => {
      const cells = week.days
        .map((day) => {
          if (day.future) return `<i class="wall-cell wall-future"></i>`;
          const { xp, goal } = wallDayXp(day.key, byDay);
          const lvl = wallLevel(xp, goal);
          const label = `${ruDate(day.key)}: ${xp} XP из ${goal}`;
          return `<i class="wall-cell ${lvl}" data-wall-day="${day.key}" title="${escapeHtml(label)}"></i>`;
        })
        .join("");
      return `<div class="wall-week${week.current ? " wall-week-now" : ""}" data-week="${week.monday}">${cells}</div>`;
    })
    .join("");

  return `
    <h3>Стена прогресса</h3>
    <p class="muted small">Год по дням: цвет — сколько XP от цели того дня. Нажми на клетку, чтобы увидеть дату.</p>
    <div class="wall-summary">
      <span><b>${fmtShort(sum.hours)}</b> ч всего</span>
      <span><b>${sum.gold}</b> дней в золоте</span>
      <span>серия <b>${sum.streak}</b></span>
    </div>
    <div class="wall-scroll">
      <div class="wall-inner">
        <div class="wall-months"><span class="wall-months-pad"></span>${monthRow}</div>
        <div class="wall-body">
          <div class="wall-weekdays">${dayLabels}</div>
          <div class="wall-grid">${grid}</div>
        </div>
      </div>
    </div>
    <div class="wall-legend">
      <span class="muted small">ничего</span>
      <i class="wall-cell wall-0"></i><i class="wall-cell wall-1"></i><i class="wall-cell wall-2"></i><i class="wall-cell wall-3"></i>
      <span class="muted small">цель дня</span>
    </div>`;
}

/* ─────────── карточка «Недели жизни» ───────────

   Один и тот же график рисуется и в карточке профиля, и на весь экран:
   lifeGraphHTML(mode, cell) собирает разметку, различаются только размер
   клетки, режим и ширина выносок. Двух копий разметки нет. */

const LIFE_CARD_ID = "lifeCard";
const LIFE_OVERLAY_ID = "lifeOverlay";
const LIFE_FULL_CELL_DEFAULT = 16;
const LIFE_FULL_CELL_MIN = 10;
const LIFE_FULL_CELL_MAX = 28;
const LIFE_NARROW_CELL = 6; /* меньше — включается узкий режим без выносок */

/* Выбранный на время размер клетки в полном режиме: только в памяти,
   никуда не сохраняется и не синхронизируется. */
let lifeFullCell = LIFE_FULL_CELL_DEFAULT;

function lifeCardRoot() {
  let root = document.getElementById(LIFE_CARD_ID);
  if (root) return root;
  const panel = document.getElementById("panel-profile");
  if (!panel) return null;
  root = document.createElement("div");
  root.id = LIFE_CARD_ID;
  root.className = "card profile-card life-card";
  const grid = panel.querySelector(".profile-grid");
  if (grid) grid.appendChild(root);
  else panel.appendChild(root);
  bindLifeCard(root);
  bindLifeHover(root);
  return root;
}

/* Ширина, по которой считается сетка в карточке. В jsdom раскладки нет
   (все размеры нулевые), поэтому если ширина неизвестна — берём запасной
   вариант, чтобы карточка всё равно нарисовалась. */
function lifeCardWidth(root) {
  const w = root && root.clientWidth ? root.clientWidth : 0;
  if (w > 0) return w;
  const panel = typeof document !== "undefined" ? document.getElementById("panel-profile") : null;
  const pw = panel && panel.clientWidth ? panel.clientWidth : 0;
  return pw > 0 ? pw : 900;
}

function lifeCardLayout(root) {
  const width = lifeCardWidth(root);
  const inner = Math.max(220, width - 40);
  const isWide = width >= 760;
  /* В узкой карточке выносок нет: на телефоне под сеткой включается
     нумерованный список. Если и клетки выходят мельче 6 px — тоже. */
  const mode = isWide ? "card" : "narrow";
  const room = width - 56; /* поля карточки */
  const byWidth = mode === "narrow" ? Math.floor((room - 6) / LIFE_WEEKS_PER_YEAR) : Math.floor((room - 170 - 24) / LIFE_WEEKS_PER_YEAR);
  /* 12 px — это про размер «приятно смотреть», а не про читаемость:
     в полном режиме клетка по умолчанию 16 px, в карточке столько не нужно. */
  const cell = clampCell(Math.min(12, byWidth), mode);
  return { width, inner, mode, cell, narrow: mode === "narrow" || cell <= LIFE_NARROW_CELL };
}

function clampCell(n, mode) {
  const min = mode === "full" ? LIFE_FULL_CELL_MIN : 4;
  const max = mode === "full" ? LIFE_FULL_CELL_MAX : 16;
  return Math.min(max, Math.max(min, Math.round(Number(n) || min)));
}

/* Цвет вехи из палитры эпох — по хешу id. Один и тот же id всегда даёт
   один и тот же цвет, поэтому линия, кольцо и точка в списке совпадают. */
function lifeColorFor(id) {
  const s = String(id || "");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  const idx = Math.abs(h) % LIFE_PALETTE.length;
  return LIFE_PALETTE[idx];
}

/* Данные графика: строки недель, эпохи с диапазоном, вехи с неделями.
   Всё считается здесь один раз — и для карточки, и для полного режима. */
function lifeGraphModel(birth, today, horizon) {
  const grid = lifeGrid(birth, today, horizon);
  const epochs = sortedEpochs();
  const colorOf = (e) => (LIFE_PALETTE.includes(e.color) ? e.color : LIFE_PALETTE[0]);
  const todayWeek = markWeekIndex(today, birth);

  /* Диапазон эпохи — полуинтервал [from, to): to — первая неделя, которая
     уже не эта эпоха. У школы это неделя начала универа, у последней эпохи —
     сегодняшняя неделя (дальше будущее, его не подписываем). Так диапазоны
     стыкуются без арифметики ±1, а рисование вычитает единицу там, где
     нужна последняя клетка. */
  const bands = epochs
    .map((e, i) => {
      const from = markWeekIndex(e.start, birth);
      if (from === null) return null;
      const next = epochs[i + 1];
      /* У следующей эпохи to — неделя её начала, у последней — неделя
         после сегодняшней: обе величины уже «до, не включая». */
      let to = next ? markWeekIndex(next.start, birth) : todayWeek === null ? null : todayWeek + 1;
      if (to === null) to = grid.total;
      /* Нулевой и отрицательный диапазон не рисуем: эпоха началась позже
         сегодняшнего дня, её недель на сетке ещё нет. */
      if (to <= from) return null;
      return { id: e.id, name: e.name, color: colorOf(e), from, to: Math.min(to, grid.total) };
    })
    .filter(Boolean);

  /* Вехи: неделя жизни, цвет по id. За горизонтом не рисуем — их недель
     на сетке просто нет. */
  const marks = lifeMarks()
    .map((m) => {
      const week = markWeekIndex(m.date, birth);
      if (week === null || week >= grid.total) return null;
      return { id: m.id, date: m.date, text: m.text, week, color: lifeColorFor(m.id) };
    })
    .filter(Boolean)
    .sort((a, b) => a.week - b.week);

  return { grid, bands, marks, todayWeek };
}

/* Живой размер клетки в полном режиме: кнопки «+» и «−» меняют lifeFullCell
   и перерисовывают оверлей. */
function lifeFullGraphHTML() {
  const l = lifeState();
  const today = todayKey();
  if (!l.birth) return `<p class="muted small">Сначала введи дату рождения в профиле.</p>`;
  return lifeGraphHTML({ mode: "full", cell: lifeFullCell, today, root: null });
}

/*
   Разметка графика.

   mode = "card"   — то, что видно в профиле: оси, сетка, подписи эпох
                     справа и выноски вех слева. Клетка считается от
                     ширины карточки.
   mode = "narrow" — телефон: без выносок, у вехи кружок с номером, список
                     под сеткой.
   mode = "full"   — оверлей на весь экран: крупная клетка, те же выноски
                     и подписи на любой ширине, прокрутка в обе стороны.

   Геометрия общая: SVG-слой поверх левой зоны, строк сетки и правой зоны.
   Ничего не дублируется — различаются только параметры раскладки.
*/
function lifeGraphHTML(opts) {
  const o = opts || {};
  const mode = o.mode === "full" ? "full" : o.mode === "narrow" ? "narrow" : "card";
  const l = lifeState();
  const today = o.today || todayKey();
  if (!isIsoDate(l.birth)) {
    return `<p class="muted small">Введи дату рождения — покажем календарь недель.</p>`;
  }
  const { grid, bands, marks } = lifeGraphModel(l.birth, today, l.years);
  const { cell, pitch, gap } = lifePitch(o.cell);
  const callouts = mode !== "narrow";
  const calloutWidth = mode === "full" ? 190 : 170;
  const leftPad = callouts ? calloutWidth + 24 : 0;
  const rightPad = callouts ? 120 : 0;
  const ageW = 24;
  const numH = 12;
  const rowH = pitch;
  const gridW = LIFE_WEEKS_PER_YEAR * pitch - gap;
  const gridH = grid.years.length * rowH - gap;
  /* Ширина SVG — зона выносок + колонка возраста + сетка + подписи эпох.
     Возраст стоит ВПЛОТНУЮ к клеткам (как в «Жизни в неделях»), а зона
     выносок — левее него: иначе подписи возраста уезжали от сетки на всю
     ширину выносок и читались как чужие. */
  const width = leftPad + ageW + gridW + rightPad;
  const height = numH + gridH;

  /* Y каждой строки в координатах SVG и в координатах сетки. */
  /* Y строк в координатах SVG: сверху строка номеров недель (numH),
     дальше по pitch. Раскладка выносок считает от этих же чисел — тогда
     кольцо попадает ровно в центр клетки. */
  const rowsTopSvg = grid.years.map((_, y) => numH + y * rowH);
  /* Левый край сетки внутри SVG: сначала зона выносок, потом возраст. */
  const gridX = leftPad + ageW;

  const colorOfWeek = {};
  grid.years.forEach((cells, y) => {
    cells.forEach((c) => {
      colorOfWeek[c.n] = c;
    });
  });

  const rows = grid.years
    .map((cells, y) => {
      const body = cells
        .map((c) => {
          /* Цвет эпохи важнее «прожито/не прожито»: он и есть содержание.
             Уже посчитан в lifeGrid по началу недели — второй копии правил
             здесь нет. Прожитые недели — полным цветом, будущие бледным. */
          const cls = ["life-cell"];
          if (c.current) cls.push("life-now");
          else if (c.lived) cls.push("life-lived");
          if (c.epoch) cls.push(`life-ep-${c.epoch}`, c.future ? "life-ep-future" : "life-ep-past");
          const hits = marks.filter((m) => m.week === c.n);
          let badge = "";
          if (hits.length && mode === "narrow") {
            /* Телефон: кружок с номером, текст — в списке под сеткой. */
            const n = marks.indexOf(hits[0]) + 1;
            badge = `<span class="life-mark life-mark-num" data-mark-week="${c.n}" style="--mk: var(--life-${hits[0].color})">${n}</span>`;
          } else if (hits.length) {
            const m = hits[0];
            badge = `<span class="life-mark" data-mark-week="${c.n}" style="--mk: var(--life-${m.color})" title="${escapeHtml(hits.map((x) => x.text).join(" · "))}"></span>`;
          }
          const title = `${y} лет, ${(c.n % LIFE_WEEKS_PER_YEAR) + 1}-я неделя${c.key ? ": " + c.key : ""}`;
          /* data-ep — чтобы наведение на подпись эпохи подсвечивало её недели. */
          const epAttr = c.epochBand ? ` data-ep="${escapeHtml(c.epochBand)}"` : "";
          return `<i class="${cls.join(" ")}"${epAttr} style="width:${cell}px;height:${cell}px" title="${escapeHtml(title)}">${badge}</i>`;
        })
        .join("");
      const yearsLeft = callouts ? "" : "";
      return `<div class="life-row" style="height:${cell}px;gap:${gap}px">${yearsLeft}<div class="life-week-cells" style="gap:${gap}px">${body}</div></div>`;
    })
    .join("");

  /* Возраст слева: подпись на первой строке каждого пятого года. */
  const ages = grid.years
    .map((_, y) => `<b class="life-age" data-age="${y}" style="height:${cell}px;line-height:${cell}px;font-size:${Math.min(10, Math.max(7, cell))}px">${y % 5 === 0 ? y : ""}</b>`)
    .join("");

  /* Номера недель года сверху: 1, 5, 10 … 50. */
  const weekNums = Array.from({ length: LIFE_WEEKS_PER_YEAR }, (_, i) => {
    const n = i + 1;
    const label = n === 1 || n % 5 === 0 ? String(n) : "";
    return `<span class="life-wnum" style="width:${cell}px;font-size:${Math.min(9, Math.max(6, cell - 1))}px">${label}</span>`;
  }).join("");

  /* Подписи эпох справа: название по вертикали посередине диапазона. */
  const bandLabels = callouts
    ? bands
        .map((b) => {
          const top = (Math.floor(b.from / LIFE_WEEKS_PER_YEAR)) * rowH;
          /* to — «до, не включая», поэтому последняя строка считается по
             to - 1: иначе подпись эпохи уезжает на строку ниже. */
          const bottom = Math.floor((b.to - 1) / LIFE_WEEKS_PER_YEAR) * rowH + cell;
          const midY = (top + bottom) / 2;
          const x = gridX + gridW;
          return `<g class="life-band" data-band="${escapeHtml(b.id)}" data-color="${escapeHtml(b.color)}">
            <line x1="${x}" y1="${midY}" x2="${x + 16}" y2="${midY}" stroke="var(--life-${b.color})" stroke-width="1.5" />
            <text x="${x + 22}" y="${midY}" class="life-band-name" style="--mk: var(--life-${b.color})" transform="rotate(-90 ${x + 22} ${midY})" text-anchor="middle" dominant-baseline="middle">${escapeHtml(b.name)}</text>
          </g>`;
        })
        .join("")
    : "";

  /* Выноски вех слева. Раскладка — чистая функция, проверяется тестами. */
  const calloutItems = marks.map((m) => ({ id: m.id, week: m.week, text: m.text }));
  const layout = callouts
    ? calloutLayout(calloutItems, cell, rowsTopSvg, {
        xRight: leftPad - 18,
        width: calloutWidth,
        gridX,
        ring: Math.max(2.5, cell * 0.55),
      })
    : [];
  const markColor = {};
  marks.forEach((m) => {
    markColor[m.id] = m.color;
  });

  /* ── интерактивный слой: выноска и подсветка эпохи появляются по наведению ──

     Постоянных выносок больше нет: подпись вехи — это текст на прозрачном
     прямоугольнике, он виден всегда, а линия и кольцо появляются, когда на
     него (или на его кружок на сетке) навели мышь или палец. Так сетка не
     зарастает диагоналями, а связь «подпись → неделя» не теряется. */
  const calloutGroups = layout
    .map((p) => {
      const color = `var(--life-${markColor[p.id] || "c1"})`;
      const ringR = p.ring;
      const textY = p.y + 11;
      const lines = p.lines
        .map((ln, i) => `<tspan x="${p.x + p.w}" dy="${i === 0 ? 0 : 13}">${escapeHtml(ln)}</tspan>`)
        .join("");
      return `<g class="life-callout" data-callout="${escapeHtml(p.id)}" data-week="${p.week}">
        <rect class="life-callout-hit" x="${p.x - 4}" y="${p.y - 2}" width="${p.w + 8}" height="${p.h + 4}" rx="4" />
        <text class="life-callout-text" x="${p.x + p.w}" y="${textY}" text-anchor="end">${lines}</text>
        <line class="life-callout-line" x1="${p.line.x1}" y1="${p.line.y1}" x2="${p.line.x2}" y2="${p.line.y2}" stroke="${color}" />
        <circle class="life-callout-ring" cx="${p.cx}" cy="${p.cy}" r="${ringR}" fill="none" stroke="${color}" />
        <circle class="life-callout-dot" cx="${p.cx}" cy="${p.cy}" r="${Math.max(1, ringR / 3)}" fill="${color}" />
      </g>`;
    })
    .join("");

  /* Невидимые мишени для наведения прямо на клетку: у каждой вехи —
     прямоугольник вокруг её недели. По ним же ловит и тач, и мышь. */
  const markTargets = layout
    .map(
      (p) =>
        `<rect class="life-mark-hit" data-callout-target="${escapeHtml(p.id)}" x="${p.cx - cell / 2 - 1}" y="${p.cy - cell / 2 - 1}" width="${cell + 2}" height="${cell + 2}" />`
    )
    .join("");

  const svg = callouts
    ? `<svg class="life-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">
        ${bandLabels}
        ${markTargets}
        ${calloutGroups}
      </svg>`
    : "";

  /* Телефон: нумерованный список «1 — 12.03.2024 — текст» под сеткой. */
  const narrowList = mode === "narrow" && marks.length
    ? `<ol class="life-mark-list">${marks
        .map(
          (m) => `<li value="${marks.indexOf(m) + 1}"><span class="life-mark-num" style="--mk: var(--life-${m.color})">${marks.indexOf(m) + 1}</span>
            <span class="muted small">${m.date.split("-").reverse().join(".")}</span>
            <span>${escapeHtml(m.text)}</span></li>`
        )
        .join("")}</ol>`
    : "";

  /* Легенда эпох — она нужна во всех режимах, это подписи цветов. */
  const legend = bands.length
    ? `<div class="life-legend">${bands
        .map((b) => `<span class="life-legend-item" style="--mk: var(--life-${b.color})"><i class="life-chip life-ep-${b.color} life-ep-past"></i>${escapeHtml(b.name)}</span>`)
        .join("")}</div>`
    : "";

  /* Раскладка: SVG лежит ПОВЕРХ зоны сетки и едет вместе с ней при
     горизонтальной прокрутке — иначе выноски и подписи эпох отрывались бы
     от клеток. Поэтому SVG внутри того же скроллера, что и сетка, а
     колонка возраста идёт отдельно и прилипает слева.
     Слой сетки: [возраст 24][выноски 194][сетка][эпохи 120] — координаты
     SVG считаются от левого края зоны выносок, то есть от 0. */
  return `
    <div class="life-graph life-graph-${mode}" data-mode="${mode}" style="--life-cell:${cell}px;--life-gap:${gap}px;--life-pitch:${pitch}px;--life-left:${leftPad}px;--life-right:${rightPad}px">
      <div class="life-grid-wrap" style="padding-left:${leftPad}px">
        <div class="life-age-col" style="flex-basis:${ageW}px;gap:${gap}px;padding-top:${numH}px">${ages}</div>
        <div class="life-grid-scroll">
          <div class="life-grid-layer" style="min-width:${width - leftPad}px">
            ${svg}
            <div class="life-week-nums" style="gap:${gap}px;padding-left:${ageW}px">${weekNums}</div>
            <div class="life-grid" style="gap:${gap}px;padding-left:${ageW}px;padding-right:${rightPad}px">${rows}</div>
          </div>
        </div>
      </div>
      ${narrowList}
      ${legend}
    </div>`;
}

function lifeCardHTML(today) {
  const l = lifeState();
  const root = typeof document !== "undefined" ? document.getElementById(LIFE_CARD_ID) : null;
  const lay = lifeCardLayout(root);

  const form = `
    <div class="life-form">
      <input type="date" id="lifeBirth" value="${l.birth || ""}" max="${today}" />
      <button class="primary-btn" type="button" data-life-save>Сохранить</button>
    </div>
    ${l.birth ? `<p class="muted small">Чтобы убрать дату, очисти поле и сохрани ещё раз.</p>` : ""}`;

  if (!l.birth) {
    return `
      <div class="life-head"><div class="profile-label">Недели жизни</div></div>
      <p class="muted small">Введи дату рождения — покажем календарь недель. Ничего не уходит наружу: только твои данные.</p>
      ${form}
      ${yearsForm(l.years)}`;
  }

  const grid = lifeGrid(l.birth, today, l.years);
  const marks = lifeGraphModel(l.birth, today, l.years).marks;

  return `
    <div class="life-head">
      <div class="profile-label">Недели жизни</div>
      <button class="link-btn life-expand" type="button" data-life-expand aria-haspopup="dialog">⤢ Развернуть</button>
    </div>
    <p class="muted small">Каждая клетка — неделя. Прожито недель: <b>${grid.lived}</b> из ${grid.total}.</p>
    ${form}
    ${yearsForm(l.years)}
    <div class="life-plot" data-life-plot>${lifeGraphHTML({ mode: lay.mode, cell: lay.cell, today, root })}</div>
    ${epochsForm(today)}
    ${marksForm(today, l.birth)}`;
}

/* Поле «Горизонт, лет»: 60…100, по умолчанию 74. */
function yearsForm(years) {
  const v = clampYears(years);
  return `
    <div class="life-form life-form-years">
      <label class="life-years-label" for="lifeYears">Горизонт, лет</label>
      <input type="number" id="lifeYears" min="${LIFE_YEARS_MIN}" max="${LIFE_YEARS_MAX}" step="1" value="${v}" />
      <button class="primary-btn" type="button" data-years-save>Сохранить</button>
    </div>
    <p class="muted small">По умолчанию ${LIFE_YEARS_DEFAULT} года: средняя продолжительность жизни мужчин по данным Росстата за 2023 год. Это среднее, а не прогноз.</p>`;
}

/* Форма эпохи: название, дата начала, цвет из палитры.
   Дата по умолчанию пустая, цвет не выбран: иначе случайное нажатие
   «Добавить» создавало эпоху «на сегодня» из первого цвета. */
function epochsForm(today) {
  const chips = LIFE_PALETTE.map(
    (c) => `<label class="life-color-pick" title="${LIFE_COLOR_NAMES[c]}"><input type="radio" name="lifeColor" value="${c}" /><i class="life-chip life-ep-${c} life-ep-past"></i></label>`
  ).join("");
  const list = sortedEpochs()
    .map(
      (e) => `<li class="life-item"><i class="life-chip life-ep-${e.color} life-ep-past"></i>
        <span class="life-item-name">${escapeHtml(e.name)}</span>
        <span class="muted small">${e.start}</span>
        <button class="link-btn" type="button" data-epoch-del="${escapeHtml(e.id)}" title="Удалить эпоху">✕</button></li>`
    )
    .join("");
  return `
    <div class="life-block">
      <div class="profile-label">Эпохи</div>
      <p class="muted small">Клетки недель от начала эпохи до начала следующей окрашиваются её цветом.</p>
      <ul class="life-list" data-epoch-list>${list || `<li class="muted small">Пока нет ни одной эпохи.</li>`}</ul>
      <div class="life-form life-form-epoch">
        <input id="epochName" maxlength="60" placeholder="Название (учёба, первая работа…)" />
        <input type="date" id="epochStart" value="" max="${today}" />
        <button class="primary-btn" type="button" data-epoch-add>Добавить эпоху</button>
      </div>
      <div class="life-colors" role="radiogroup" aria-label="Цвет эпохи">${chips}</div>
    </div>`;
}

/* Форма вехи: дата и короткий текст до 60 символов. */
function marksForm(today, birth) {
  const list = sortedMarks()
    .map(
      (m) => `<li class="life-item"><span class="life-dot" style="--mk: var(--life-${lifeColorFor(m.id)})"></span>
        <span class="life-item-name">${escapeHtml(m.text)}</span>
        <span class="muted small">${m.date}</span>
        <button class="link-btn" type="button" data-mark-del="${escapeHtml(m.id)}" title="Удалить веху">✕</button></li>`
    )
    .join("");
  const noBirth = !isIsoDate(birth);
  return `
    <div class="life-block">
      <div class="profile-label">Вехи</div>
      <p class="muted small">Дата и короткий текст. На сетке веха отмечается кружком на своей неделе — нажми, чтобы прочитать.${noBirth ? " Сначала введи дату рождения." : ""}</p>
      <ul class="life-list" data-mark-list>${list || `<li class="muted small">Пока нет ни одной вехи.</li>`}</ul>
      <div class="life-form life-form-mark">
        <input type="date" id="markDate" value="${today}" max="${today}" />
        <input id="markText" maxlength="60" placeholder="Что случилось (до 60 символов)" />
        <button class="primary-btn" type="button" data-mark-add${noBirth ? " disabled" : ""}>Добавить веху</button>
      </div>
    </div>`;
}

/* ─────────── полный экран ───────────

   Оверлей создаётся при открытии и удаляется при закрытии: на странице
   всегда не больше одного, id не дублируются. Размер клетки живёт в
   памяти страницы (lifeFullCell), никуда не пишется. */

let lifeOverlayPrevFocus = null;
let lifeOverlayPrevOverflow = "";

function lifeOverlayHTML() {
  return `
    <div class="life-overlay-backdrop" data-life-backdrop></div>
    <div class="life-overlay-panel" role="dialog" aria-modal="true" aria-label="Недели жизни">
      <div class="life-overlay-head">
        <div class="life-overlay-title">
          <b>Недели жизни</b>
          <span class="muted small" data-life-overlay-count></span>
        </div>
        <div class="life-overlay-tools">
          <button class="acc-btn" type="button" data-life-zoom="-1" title="Мельче">−</button>
          <span class="muted small" data-life-zoom-label>${lifeFullCell} px</span>
          <button class="acc-btn" type="button" data-life-zoom="1" title="Крупнее">+</button>
          <button class="link-btn life-overlay-close" type="button" data-life-close aria-label="Закрыть">✕</button>
        </div>
      </div>
      <p class="life-overlay-hint muted small">Поверни телефон: так график виден целиком.</p>
      <div class="life-overlay-body" data-life-overlay-body></div>
    </div>`;
}

function lifeOverlayCount() {
  const l = lifeState();
  const grid = lifeGrid(l.birth, todayKey(), l.years);
  return `Прожито недель: ${grid.lived} из ${grid.total}`;
}

function lifeOverlayRedraw() {
  const overlay = document.getElementById(LIFE_OVERLAY_ID);
  if (!overlay) return;
  const body = overlay.querySelector("[data-life-overlay-body]");
  if (body) body.innerHTML = lifeFullGraphHTML();
  const count = overlay.querySelector("[data-life-overlay-count]");
  if (count) count.textContent = lifeOverlayCount();
  const label = overlay.querySelector("[data-life-zoom-label]");
  if (label) label.textContent = `${lifeFullCell} px`;
  const minus = overlay.querySelector('[data-life-zoom="-1"]');
  const plus = overlay.querySelector('[data-life-zoom="1"]');
  if (minus) minus.disabled = lifeFullCell <= LIFE_FULL_CELL_MIN;
  if (plus) plus.disabled = lifeFullCell >= LIFE_FULL_CELL_MAX;
}

/* ─────────── наведение: выноска и подсветка эпохи ───────────

   Один делегированный обработчик на весь график: наведение на подпись вехи,
   на её кружок на сетке или на любую клетку эпохи. Мышь и перо — mouseover,
   палец — pointerdown (на тачфоне наведения нет, поэтому короткое касание
   работает как наведение). Состояние снимается при уходе за пределы
   графика и при перерисовке. */
function bindLifeHover(root) {
  if (!root || root.__vpHover) return;
  root.__vpHover = true;

  /* Подсветка — ОДНИМ классом на графике, а не классами на тысячах клеток.
     Раньше на каждое движение мыши 961 клетке добавлялся класс, и наведение
     стоило ~70 мс; в браузере это заметные рывки. Теперь CSS сам красит
     недели нужной эпохи по data-ep: .life-graph[data-lit="a"] …
     Снять/поставить два атрибута — доли миллисекунды. */
  let litBand = null;
  let litMark = null;

  const graphOf = (el) => {
    const g = el.closest ? el.closest(".life-graph") : null;
    return g || root.querySelector(".life-graph");
  };

  const clear = () => {
    root.querySelectorAll(".life-graph").forEach((g) => {
      g.removeAttribute("data-lit");
      g.removeAttribute("data-lit-mark");
    });
    root.querySelectorAll(".life-band-hover").forEach((n) => n.classList.remove("life-band-hover"));
    root.querySelectorAll(".life-callout.life-hover").forEach((n) => n.classList.remove("life-hover"));
    litBand = null;
    litMark = null;
  };

  const highlightBand = (el) => {
    const g = el.closest("[data-band]");
    const cell = el.closest("[data-ep]");
    const id = g ? g.dataset.band : cell ? cell.dataset.ep : null;
    if (!id) return false;
    if (litBand === id) return true;
    if (litMark) clear();
    litBand = id;
    /* CSS красит по ЦВЕТУ эпохи: клетки уже размечены life-ep-cN, и
       отдельный список id для них не нужен. Цвет берём у самой подписи. */
    const bandEl = root.querySelector(`[data-band="${id}"]`);
    const chip = bandEl ? bandEl.querySelector(".life-band-name") : null;
    const color = bandEl && bandEl.dataset.color ? bandEl.dataset.color : "";
    const host = graphOf(el);
    if (host) host.setAttribute("data-lit", color || "");
    if (bandEl) bandEl.classList.add("life-band-hover");
    return true;
  };

  const highlightCallout = (el) => {
    const g = el.closest("[data-callout]");
    const hit = el.closest("[data-callout-target]");
    const id = g ? g.dataset.callout : hit ? hit.dataset.calloutTarget : null;
    if (!id) return false;
    if (litMark === id) return true;
    const wasBand = litBand;
    if (wasBand) clear();
    litMark = id;
    const host = graphOf(el);
    if (host && g) host.setAttribute("data-lit-mark", g.dataset.week);
    if (g) g.classList.add("life-hover");
    return true;
  };

  const onMove = (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    /* Сначала веха, потом эпоха: подпись вехи лежит поверх пустого места и
       может пересекаться с зоной эпохи. */
    if (highlightCallout(t)) return;
    if (highlightBand(t)) return;
    clear();
  };

  root.addEventListener("mouseover", (e) => {
    onMove(e);
  });
  root.addEventListener("mouseleave", clear);
  root.addEventListener("pointerdown", (e) => {
    onMove(e);
  });
  root.addEventListener("focusin", onMove);
  root.addEventListener("focusout", clear);
}

function openLifeOverlay() {
  if (typeof document === "undefined" || !lifeState().birth) return null;
  /* Второй оверлей не плодим: если он уже открыт — просто перерисовываем. */
  const existing = document.getElementById(LIFE_OVERLAY_ID);
  if (existing) {
    lifeOverlayRedraw();
    return existing;
  }
  lifeOverlayPrevFocus = document.activeElement && document.activeElement.focus ? document.activeElement : null;
  lifeOverlayPrevOverflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";

  const overlay = document.createElement("div");
  overlay.id = LIFE_OVERLAY_ID;
  overlay.className = "life-overlay";
  overlay.innerHTML = lifeOverlayHTML();
  document.body.appendChild(overlay);
  lifeOverlayRedraw();
  bindLifeHover(overlay);

  overlay.addEventListener("click", (e) => {
    const t = e.target;
    if (!t.closest) return;
    if (t.closest("[data-life-close]") || t.closest("[data-life-backdrop]")) {
      closeLifeOverlay();
      return;
    }
    const zoom = t.closest("[data-life-zoom]");
    if (zoom) {
      const dir = Number(zoom.dataset.lifeZoom) > 0 ? 1 : -1;
      lifeFullCell = clampCell(lifeFullCell + dir * 2, "full");
      lifeOverlayRedraw();
      return;
    }
    /* Нажатие по вехе показывает текст и оверлей не закрывает. */
    const mark = t.closest("[data-mark-week]");
    if (mark) {
      const week = Number(mark.dataset.markWeek);
      const l = lifeState();
      const hits = lifeMarks().filter((m) => markWeekIndex(m.date, l.birth) === week);
      if (hits.length && typeof toast === "function") toast(hits.map((m) => `${m.date}: ${m.text}`).join(" · "));
    }
  });

  /* Esc ловим на document: после клика по фону фокус может уехать из
     диалога, и обработчик на самом оверлее уже не сработает. */
  if (lifeOverlayEsc) document.removeEventListener("keydown", lifeOverlayEsc, true);
  lifeOverlayEsc = (e) => {
    if (e.key === "Escape" || e.key === "Esc") {
      e.stopPropagation();
      closeLifeOverlay();
    }
  };
  document.addEventListener("keydown", lifeOverlayEsc, true);

  /* Фокус — в диалог, чтобы Esc работал без клика мышью. */
  const closeBtn = overlay.querySelector("[data-life-close]");
  if (closeBtn && closeBtn.focus) closeBtn.focus();
  return overlay;
}

function closeLifeOverlay() {
  const overlay = typeof document !== "undefined" ? document.getElementById(LIFE_OVERLAY_ID) : null;
  if (overlay) {
    /* Снимаем обработчик с document, иначе он переживёт оверлей. */
    if (lifeOverlayEsc) document.removeEventListener("keydown", lifeOverlayEsc, true);
    lifeOverlayEsc = null;
    overlay.remove();
  }
  if (typeof document !== "undefined") document.body.style.overflow = lifeOverlayPrevOverflow || "";
  if (lifeOverlayPrevFocus && lifeOverlayPrevFocus.focus) {
    try {
      lifeOverlayPrevFocus.focus();
    } catch (e) {
      /* фокус — не повод падать */
    }
  }
  lifeOverlayPrevFocus = null;
  return Boolean(overlay);
}

/* Esc ловим на document: фокус может уехать из диалога кликом по фону. */
let lifeOverlayEsc = null;

function lifeOverlayOpen() {
  return typeof document !== "undefined" && Boolean(document.getElementById(LIFE_OVERLAY_ID));
}

/* ─────────── отрисовка ─────────── */

/* Перерисовать карту года. Вызывается из renderAll — это дёшево. */
function renderWall(today) {
  const root = wallCardRoot();
  if (!root) return;
  const html = wallCardHTML(today || todayKey());
  /* Не перерисовываем без нужды: иначе 371 клетка пересобирается
     на каждый renderAll, а он бывает каждые 20 секунд. */
  if (root.dataset.html === html) return;
  root.dataset.html = html;
  root.innerHTML = html;
  /* Текущая неделя должна быть видна сразу: прокручиваем вправо. */
  const scroller = root.querySelector(".wall-scroll");
  if (scroller) scroller.scrollLeft = scroller.scrollWidth;
}

/* Календарь жизни — только когда его вкладка открыта (ленивая отрисовка). */
function renderLife(today) {
  const root = lifeCardRoot();
  if (!root) return;
  const html = lifeCardHTML(today || todayKey());
  if (root.dataset.html === html) return;
  root.dataset.html = html;
  root.innerHTML = html;
  prepareLifeCard(root);
  /* Сетку в полном размере смотрим сразу после открытия — так же, как
     стену года. */
  if (lifeOverlayOpen()) lifeOverlayRedraw();
}

/* Прокрутка сетки в карточке: сейчас — вправо, к сегодняшней неделе. */
function prepareLifeCard(root) {
  const scroller = root.querySelector(".life-grid-scroll");
  if (scroller && scroller.scrollWidth > scroller.clientWidth) scroller.scrollLeft = scroller.scrollWidth;
}

/* Перерисовать карточку, заново повесив обработчики. */
function redrawLife(root) {
  root.dataset.html = "";
  renderLife();
}

/* Обработчики карточки — делегированием: список меняется, и вешать заново
   на каждый элемент пришлось бы на каждой перерисовке. Ставится один раз
   при создании карточки. */
function bindLifeCard(root) {
  if (root.__vpLife) return;
  root.__vpLife = true;

  root.addEventListener("click", (e) => {
    const t = e.target;
    if (!t.closest) return;

    /* Развернуть: кнопка в шапке или нажатие по свободному месту сетки. */
    if (t.closest("[data-life-expand]") || t.closest(".life-svg")) {
      openLifeOverlay();
      return;
    }

    /* Кружок вехи на сетке: показываем текст и график не разворачиваем. */
    const markDot = t.closest("[data-mark-week]");
    if (markDot) {
      const week = Number(markDot.dataset.markWeek);
      const hits = lifeMarks().filter((m) => markWeekIndex(m.date, lifeState().birth) === week);
      if (hits.length && typeof toast === "function") {
        toast(hits.map((m) => `${m.date}: ${m.text}`).join(" · "));
      }
      return;
    }

    const epochDel = t.closest("[data-epoch-del]");
    if (epochDel) {
      removeEpoch(epochDel.dataset.epochDel);
      redrawLife(root);
      return;
    }

    const epochAdd = t.closest("[data-epoch-add]");
    if (epochAdd) {
      const name = root.querySelector("#epochName");
      const start = root.querySelector("#epochStart");
      const picked = root.querySelector('input[name="lifeColor"]:checked');
      if (!start || !start.value) {
        if (typeof toast === "function") toast("Укажи дату начала эпохи");
        return;
      }
      if (!picked) {
        if (typeof toast === "function") toast("Выбери цвет эпохи");
        return;
      }
      const rec = addEpoch(name ? name.value : "", start.value, picked.value);
      if (!rec) {
        if (typeof toast === "function") toast("Эпохе нужны название и дата начала");
        return;
      }
      redrawLife(root);
      if (typeof toast === "function") toast("Эпоха добавлена");
      return;
    }

    const markDel = t.closest("[data-mark-del]");
    if (markDel) {
      removeMark(markDel.dataset.markDel);
      redrawLife(root);
      return;
    }

    const markAdd = t.closest("[data-mark-add]");
    if (markAdd) {
      const date = root.querySelector("#markDate");
      const text = root.querySelector("#markText");
      const rec = addMark(date ? date.value : "", text ? text.value : "");
      if (!rec) {
        if (typeof toast === "function") toast("Вехе нужны дата и текст");
        return;
      }
      redrawLife(root);
      if (typeof toast === "function") toast("Веха добавлена");
      return;
    }

    const yearsSave = t.closest("[data-years-save]");
    if (yearsSave) {
      const input = root.querySelector("#lifeYears");
      const rec = writeLifeYears(input ? input.value : "");
      if (rec && rec.invalid) {
        if (typeof toast === "function") toast(`Горизонт — от ${LIFE_YEARS_MIN} до ${LIFE_YEARS_MAX} лет`);
        return;
      }
      redrawLife(root);
      if (typeof toast === "function") toast("Горизонт сохранён");
      return;
    }

    const save = t.closest("[data-life-save]");
    if (save) {
      const input = root.querySelector("#lifeBirth");
      const rec = writeLife(input ? input.value : "");
      if (rec && rec.invalid) {
        if (typeof toast === "function") toast("Такой даты нет — проверь день и месяц");
        return;
      }
      redrawLife(root);
      if (typeof toast === "function") toast(rec.birth ? "Дата рождения сохранена" : "Дата рождения убрана");
    }
  });
}

/* Какая вкладка открыта прямо сейчас. */
function activeTabName() {
  const active = document.querySelector(".tab.active");
  if (active && active.dataset && active.dataset.tab) return active.dataset.tab;
  const panel = document.querySelector(".panel.active");
  return panel ? String(panel.id).replace(/^panel-/, "") : "day";
}

/* Ленивый вход: не рисуем календарь жизни, пока не открыта «Прогресс»
   или «Профиль». Вызывается из renderAll и из switchTab. */
function renderWallLazy() {
  const tab = activeTabName();
  if (tab === "progress") renderWall();
  if (tab === "progress" || tab === "profile") renderLife();
}

/* После переключения вкладки дорисовываем — но только в следующем кадре,
   чтобы не тормозить сам клик. Ловим и клик по табу, и сам switchTab:
   вкладку могут открыть не только мышью (восстановление последней вкладки,
   возврат из истории), и renderAll при этом не зовётся. */
document.addEventListener("click", (e) => {
  const tab = e.target && e.target.closest ? e.target.closest(".tab") : null;
  if (!tab) return;
  setTimeout(renderWallLazy, 0);
});

/* Обёртка вокруг switchTab: именно она переключает панели, а renderAll
   в ней не вызывается. Без этого карточка появлялась бы только после
   какого-нибудь другого пересчёта. */
function hookWallTabSwitch() {
  if (typeof switchTab !== "function" || switchTab.__vpWall) return;
  const base = switchTab;
  switchTab = function (name) {
    const out = base.apply(this, arguments);
    setTimeout(() => {
      try {
        renderWallLazy();
      } catch (e) {
        console.warn("Стена прогресса", e);
      }
    }, 0);
    return out;
  };
  switchTab.__vpWall = true;
}
hookWallTabSwitch();

/* ─────────── подключение ─────────── */

(function hookWallRender() {
  /* Обёртка вокруг renderAll, как у evening.js: сама карточка не должна
     зависеть от правок app.js. */
  if (typeof renderAll === "function") {
    const base = renderAll;
    renderAll = function () {
      const out = base.apply(this, arguments);
      try {
        renderWallLazy();
      } catch (e) {
        console.warn("Стена прогресса", e);
      }
      return out;
    };
  }
  /* Первый проход — после того, как app.js всё отрисовал. */
  setTimeout(() => {
    try {
      renderWallLazy();
    } catch (e) {
      console.warn("Стена прогресса", e);
    }
  }, 0);
})();

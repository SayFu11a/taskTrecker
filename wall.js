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
/* Двенадцать цветов, а не восемь: у реального человека эпох бывает 11, и
   при восьми «Чил» совпадал с «Ранними годами», «HR» — с «Начальной
   школой». Старые данные с c1–c8 остаются валидными — набор только
   расширился, ничего не переименовано. */
const LIFE_PALETTE = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", "c10", "c11", "c12"];
const LIFE_COLOR_NAMES = {
  c1: "лазурь", c2: "бирюза", c3: "зелёный", c4: "олива",
  c5: "янтарь", c6: "коралл", c7: "роза", c8: "лиловый",
  c9: "индиго", c10: "шалфей", c11: "терракота", c12: "сирень",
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

/* Какая эпоха действует в этот ДЕНЬ — вопрос отдельный от «какая эпоха
   у этой недели на сетке». Нужен форме, списку и легенде: там человек
   вводит дату и ждёт, что она попадёт в эпоху по календарю. Для сетки
   есть lifeBandAtWeek: неделя — не день, и правило у неё своё (from ≤ n
   < to). Смешивать их нельзя: именно из смешения и выросло расхождение
   «чужая клетка в рамке».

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

/* Цвет ДНЯ по эпохам. Для сетки не используется — там lifeGrid спрашивает
   полосы по номеру недели. Оставлен как обёртка для тех, кто работает с
   датами (формы, легенда), чтобы у дня было ровно одно правило. */
function epochCell(dateKey, today, epochs) {
  const hit = epochAt(dateKey, epochs);
  if (!hit) return null;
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
/* ─────────── полосы эпох: единственное правило ───────────

   Раньше правил было два, и они расходились на одну клетку на каждой
   границе: цвет клетки брался по ДАТЕ начала недели (epochAt: e.start <= key),
   а рамка и затемнение — по НОМЕРУ недели, содержащей дату начала. Если
   эпоха начиналась в середине недели (а это почти всегда), клетка на
   границе красилась цветом прошлой эпохи, но входила в диапазон новой:
   чужая клетка внутри рамки, а у прошлой эпохи цветная клетка вне её
   рамки. Ховер по сетке (lifeBandAtWeek) работал по второму правилу и
   подсвечивал не ту эпоху, чей цвет у клетки.

   Теперь правило одно: неделя n принадлежит эпохе, если from ≤ n < to,
   где from/to — номера недель из lifeGraphBands(). И раскраска, и рамка,
   и ховер спрашивают одно и то же: lifeBandAtWeek. */

/* Какая эпоха действует в эту неделю: from ≤ n < to. */
function lifeBandAtWeek(bands, week) {
  if (week === null || week === undefined) return null;
  for (const b of bands || []) {
    if (week >= b.from && week < b.to) return b;
  }
  return null;
}

/* Полосы эпох в номерах недель: полуинтервал [from, to).

   to — первая неделя, которая уже не эта эпоха: у очередной эпохи это её
   from, у последней — неделя после сегодняшней (дальше будущее, его
   подписывать нечем). Эпоха, начавшаяся до рождения, прижимается к 0:
   иначе markWeekIndex вернул бы null и она пропала бы вовсе. */
function lifeGraphBands(birth, total, today, epochs) {
  if (!isIsoDate(birth) || !(total > 0)) return [];
  const list = epochs || sortedEpochs();
  const todayWeek = markWeekIndex(today, birth);
  const colorOf = (e) => (LIFE_PALETTE.includes(e.color) ? e.color : LIFE_PALETTE[0]);
  return list
    .map((e, i) => {
      const startWeek = markWeekIndex(e.start, birth);
      /* Дата до рождения (или битая) — начало эпохи не влезает в сетку по
         номеру недели, но сама эпоха действует с нулевой недели. */
      const from = startWeek === null ? (isIsoDate(e.start) && isoToUtc(e.start) !== null && isoToUtc(e.start) < isoToUtc(birth) ? 0 : null) : startWeek;
      if (from === null || from >= total) return null;
      const next = list[i + 1];
      /* Последняя эпоха тянется до конца сетки, а НЕ до сегодняшнего дня:
         иначе весь «хвост» жизни остался бы без цвета, хотя это ровно те
         недели, которые уже размечены последней начавшейся эпохой. Бледным
         их делает флаг future у клетки, а не обрезка диапазона. */
      let to = next ? markWeekIndex(next.start, birth) : total;
      if (to === null) to = total;
      if (to <= from) return null;
      return { id: e.id, name: e.name, color: colorOf(e), from, to: Math.min(to, total) };
    })
    .filter(Boolean);
}

function lifeGrid(birth, today, horizon, bandsIn) {
  const yearsCount = clampYears(horizon || lifeYears());
  const lived = lifeWeeksLived(birth, today, yearsCount);
  const total = yearsCount * LIFE_WEEKS_PER_YEAR;
  const born = isoToUtc(birth);
  /* Полосы считаем ЗДЕСЬ, если их не передали: цвет клетки и её рамка
     обязаны считаться по одному правилу. Передача параметром — чтобы
     lifeGraphModel не считал то же самое второй раз. */
  const bands = bandsIn || lifeGraphBands(birth, total, today);
  const todayUtc = isoToUtc(today || todayKey());
  const years = [];
  for (let y = 0; y < yearsCount; y++) {
    const cells = [];
    for (let w = 0; w < LIFE_WEEKS_PER_YEAR; w++) {
      const n = y * LIFE_WEEKS_PER_YEAR + w;
      const key = born === null ? null : isoFromUtc(born + n * 7 * 86_400_000);
      /* Неделя → эпоха по номеру недели, тем же, которым нарисована рамка.
         Никаких сравнений дат: они и давали расхождение на границе. */
      const band = lifeBandAtWeek(bands, n);
      /* Бледным рисуем только будущее. Неделя после сегодняшней, но до
         начала следующей эпохи, остаётся цветом последней начавшейся. */
      const future = band !== null && todayUtc !== null && born !== null && born + n * 7 * 86_400_000 > todayUtc;
      cells.push({
        n,
        key,
        lived: n < lived,
        current: n === lived && lived < total,
        epoch: band ? band.color : null,
        epochBand: band ? band.id : null,
        future,
      });
    }
    years.push(cells);
  }
  return { lived, total, years, bands };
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

/* ─────────── метрики графика: единственный источник координат ───────────

   Раньше числа (ширина выносок, возраст, отступы) были размазаны по
   отрисовке и по подсчёту клетки. Стоило одной копии разойтись — и SVG,
   посчитанный от одного края, оказывался сдвинут относительно сетки,
   разложенной от другого. Здесь все координаты считаются ОДИН раз и
   используются и разметкой, и подгонкой размера клетки, и тестами.

   Сцена (общий контейнер) шириной width: [выноски][возраст][сетка][эпохи]
   Возраст — самый правый элемент левой зоны, его правый край вплотную к
   первой клетке. Номера недель сверху — в той же колонке координат, что и
   сетка. */
const LIFE_AGE_W = 24; /* колонка возраста */
const LIFE_NUM_H = 12; /* строка номеров недель */
/* Ширина подписи вехи. В полном режиме подпись шире, но если из-за неё
   клетка перестаёт влезать в окно — берётся обычная, а не наоборот:
   подпись может быть уже, клетки — нет. */
const LIFE_CALLOUT_W = { card: 170, full: 190 };
const LIFE_CALLOUT_W_TIGHT = 170;
/* Зона подписей эпох справа. 150, а не 120: подпись теперь горизонтальная
   и должна читаться в одну-две строки, а на 120 px влезало 18 знаков и
   «Свободное плавание» резалось до невнятного. */
const LIFE_BAND_W = 150;
const LIFE_SCENE_PAD = 4; /* поле сцены, чтобы подписи не липли к краю */

function lifeMetrics(opts) {
  const o = opts || {};
  const mode = o.mode === "full" ? "full" : o.mode === "narrow" ? "narrow" : "card";
  const callouts = mode !== "narrow";
  const { cell, gap, pitch } = lifePitch(o.cell);
  const calloutW = callouts ? (o.calloutW ? Number(o.calloutW) : LIFE_CALLOUT_W[mode] || LIFE_CALLOUT_W.card) : 0;
  const leftPad = callouts ? calloutW + 16 : 0;
  const ageW = callouts ? LIFE_AGE_W : 0;
  const rightPad = callouts ? LIFE_BAND_W : 0;
  const numH = LIFE_NUM_H;
  const gridW = LIFE_WEEKS_PER_YEAR * pitch - gap;
  const gridX = leftPad + ageW;
  const width = leftPad + ageW + gridW + rightPad + LIFE_SCENE_PAD;
  return {
    mode,
    callouts,
    cell,
    gap,
    pitch,
    calloutW,
    leftPad,
    ageW,
    rightPad,
    numH,
    gridW,
    gridX,
    /** правый край сетки */
    gridRight: gridX + gridW,
    width,
    rowH: pitch,
    /* Высота сцены от числа строк: одна функция на ширину и высоту, чтобы
       SVG и сетка не могли разойтись по вертикали. */
    heightFor: (years) => numH + Math.max(0, Number(years) || 0) * pitch,
  };
}

/* Размер клетки от ширины карточки. Одна функция на карточку: и режим, и
   клетка, и место под выноски с эпохами считаются здесь, поэтому разметка
   и подгонка не могут разойтись. */
function lifeCardLayout(root) {
  const width = lifeCardWidth(root);
  /* Поля карточки: 18 px с каждой стороны (см. .profile-card padding). */
  const room = Math.max(220, width - 36);
  /* Режим — по тому, влезает ли сцена с выносками при минимальной клетке.
     Порог не «красивое число»: он выведен из lifeMetrics, поэтому если
     завтра поменяется ширина выносок или зоны эпох, режим переключится
     сам и сцена не начнёт обрезаться. */
  const fits = (mode, cell) => lifeMetrics({ mode, cell }).width <= room;
  /* Выноски занимают ~190 px слева и 120 справа. Если из-за них клетка
     падает до 4–5 px, подписи вех уже не читаются, а сетка превращается в
     кашу, — тогда лучше узкий режим без выносок: там клетка крупная, а
     вехи идут списком под сеткой. Поэтому порог не «влезает хоть как-то»,
     а «влезает с клеткой не мельче 6 px». */
  const mode = fits("card", 6) ? "card" : "narrow";
  /* Клетка — самая крупная, при которой сцена с выносками влезает в
     карточку. Одна функция на всё: и режим, и размер подобраны из метрик,
     поэтому разметка не может вылезти за край. */
  let cell = 4;
  for (let c = 12; c >= 4; c--) {
    if (fits(mode, c)) {
      cell = c;
      break;
    }
  }
  return { width, mode, cell, narrow: mode === "narrow" || cell <= LIFE_NARROW_CELL };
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

/* ─────────── раскладка подписей эпох справа ───────────

   Раньше подпись каждой эпохи ставилась в середину её полосы, и никакой
   раскладки не было — в отличие от подписей вех слева, где есть
   calloutLayout. Короткие эпохи («Доставка», «Чил», «HR», «Поиск работы»)
   цепляются за одну-две строки сетки, поэтому получали одинаковый midY и
   ложились друг на друга. Теперь подписи горизонтальные и разводятся по
   вертикали тем же приёмом, что и слева: целимся в середину своей полосы,
   а при столкновении уезжаем вниз. Места хватает — справа пустое будущее.

   Как и calloutLayout, функция чистая: получает полосы и метрики, отдаёт
   готовые прямоугольники. Это позволяет проверять раскладку тестами —
   вёрстку jsdom всё равно не считает. */
function bandLabelLayout(bands, metrics, opts) {
  const o = opts || {};
  const m = metrics || {};
  const gap = o.minGap === undefined ? 4 : Number(o.minGap);
  const lineH = Number(o.lineHeight) || 13;
  const maxLines = Math.min(2, Number(o.maxLines) || 2);
  /* Знаков в строке: шрифт 11 px, кириллица шире латиницы. Оценка 6.6 px
     на знак — по ней и переносим; неточность в пару знаков не страшна,
     потому что подписи разведены и не перекрываются. */
  const perChar = Number(o.charWidth) || 6.6;
  const width = Number(o.width) || 140;
  const maxChars = Math.max(6, Math.floor((width - 14) / perChar));
  const padX = 4;
  const padY = 3;

  const greedy = (words, budget) => {
    const out = [];
    let cur = "";
    for (const word of words) {
      const next = cur ? cur + " " + word : word;
      if (next.length > budget && cur) {
        out.push(cur);
        cur = word;
      } else cur = next;
    }
    if (cur) out.push(cur);
    if (!out.length) out.push("");
    return out;
  };

  /* Перенос названия. now — пометка «· сейчас» для эпохи, в которой мы
     живём сейчас: она не должна обрезаться раньше названия, поэтому место
     под неё резервируется на последней строке, а при нехватке места режется
     НАЗВАНИЕ, а не пометка. */
  const wrap = (text, now) => {
    const words = String(text || "").trim().split(/\s+/).filter(Boolean);
    const suffix = now ? " · сейчас" : "";
    let out = greedy(words, maxChars);

    if (suffix) {
      const room = maxChars - suffix.length;
      const last = out.length - 1;
      if (out[last].length + suffix.length <= maxChars) {
        /* Пометка влезает в последнюю строку как есть. */
        out[last] += suffix;
      } else if (last + 1 < maxLines && room >= 4) {
        /* Отдаём пометке отдельную строку, а слово, которое в ней не
           поместилось, переносим на неё. */
        const tail = out[last];
        const cut = tail.lastIndexOf(" ");
        if (cut > 0) {
          out[last] = tail.slice(0, cut);
          out.push(tail.slice(cut + 1) + suffix);
        } else {
          out.push(suffix.trimStart());
        }
      } else if (room >= 3) {
        /* Строк больше нет — режем название, пометку оставляем целиком. */
        out[last] = out[last].slice(0, Math.max(1, room - 1)).replace(/[\s.,]+$/, "") + "…" + suffix;
      } else {
        out[last] = suffix.trimStart();
      }
    }

    if (out.length > maxLines) {
      const kept = out.slice(0, maxLines);
      kept[maxLines - 1] = kept[maxLines - 1].replace(/[\s.,]+$/, "") + "…";
      return kept;
    }
    return out;
  };

  /* Сегодняшняя неделя: по ней решается, где якорить подпись эпохи, в
     которой мы сейчас живём, и нужна ли пометка «· сейчас». */
  const todayWeek = Number.isFinite(Number(o.todayWeek)) ? Number(o.todayWeek) : null;

  const list = (Array.isArray(bands) ? bands : [])
    .map((b) => {
      const from = Number(b.from);
      const to = Number(b.to);
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
      /* Эпоха, в которую попадает сегодня, тянется до конца сетки: её
         «хвост» — будущее, закрашенное бледным. Якорить подпись по всей
         полосе нельзя — она уезжает к 50-й строке, далеко от остальных.
         Поэтому якорь считаем по ПРОЖИТОЙ части [from, todayWeek + 1).
         У прошлых и будущих эпох отрезок — вся их полоса. */
      const now = todayWeek !== null && from <= todayWeek && todayWeek < to;
      const anchorTo = now ? Math.min(to, todayWeek + 1) : to;
      const firstRow = Math.floor(from / LIFE_WEEKS_PER_YEAR);
      const lastRow = Math.floor((anchorTo - 1) / LIFE_WEEKS_PER_YEAR);
      const anchorY = m.numH + ((firstRow + lastRow + 1) / 2) * m.rowH - m.rowH / 2;
      const lines = wrap(b.name, now);
      const h = lines.length * lineH + padY * 2;
      return { id: b.id, name: b.name, color: b.color, from, to, anchorY, lines, h, now, anchorTo };
    })
    .filter(Boolean)
    .sort((a, b) => a.anchorY - b.anchorY || a.from - b.from);

  /* Проход сверху вниз: подпись не может начинаться выше конца предыдущей.
     Так гарантируется, что прямоугольники не пересекаются никогда — это
     свойство самого алгоритма, а не надежда на удачные числа. */
  const placed = [];
  let cursor = m.numH;
  list.forEach((it) => {
    const y = Math.max(it.anchorY - it.h / 2, cursor);
    placed.push({ ...it, y });
    cursor = y + it.h + gap;
  });

  /* Если низ вылез за сцену — приподнимаем весь столбец, а не ломаем
     порядок. Опуститься ниже сетки подписи всё равно некуда. */
  const sceneH = Number(o.sceneH) || 0;
  if (sceneH > 0 && placed.length) {
    const overflow = placed[placed.length - 1].y + placed[placed.length - 1].h - sceneH;
    if (overflow > 0) {
      const shift = Math.min(overflow, Math.max(0, placed[0].y - m.numH));
      if (shift > 0) placed.forEach((p) => (p.y -= shift));
    }
  }

  /* x — от правого края сетки: плашка подписи начинается сразу за ним. */
  const x = Number(o.x) || m.gridRight || 0;
  return placed.map((p) => ({
    id: p.id,
    name: p.name,
    color: p.color,
    from: p.from,
    to: p.to,
    lines: p.lines,
    x,
    y: p.y,
    w: width,
    h: p.h,
    anchorY: p.anchorY,
    anchorTo: p.anchorTo,
    now: p.now,
    /* Выноска: от правого края сетки на уровне середины полосы к левому
       краю плашки. Если подпись сдвинута вниз, это диагональ — она и
       объясняет, к какой полосе относится подпись. */
    leader: {
      x1: x,
      y1: p.anchorY,
      x2: x,
      y2: p.y + p.h / 2,
    },
  }));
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
  /* bands живут в сетке: она уже посчитала их тем же вызовом, которым
     красит клетки. Вторая копия здесь и была источником расхождения. */
  const grid = lifeGrid(birth, today, horizon);
  const bands = grid.bands || [];
  const todayWeek = markWeekIndex(today, birth);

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

/* Самая крупная клетка, при которой сцена ещё влезает в ширину окна.
   Подгоняем ТОЛЬКО по ширине: сетка тянется вниз на десятки строк, и
   загонять её в высоту окна бессмысленно — тогда «Развернуть» показывало
   бы клетки мельче карточки. По вертикали панель прокручивается, а по
   горизонтали обрезки быть не должно: подписи эпох справа как раз и
   задуманы так, чтобы читаться целиком. */
function lifeOverlayRoom() {
  const win = typeof window !== "undefined" ? window : null;
  /* Панель оверлея уже окна на 24 px и тратит 32 px на боковые поля. */
  return (win && win.innerWidth ? win.innerWidth : 1280) - 24 - 32;
}

/* Пара «клетка + ширина выноски», при которой сцена влезает в окно.
   Сначала пробуем широкую подпись, потом узкую, и только потом уменьшаем
   клетку: клетка важнее ширины подписи. */
function lifeFullFit(cap) {
  const roomW = lifeOverlayRoom();
  const top = Math.max(4, Math.min(Number(cap) || LIFE_FULL_CELL_MAX, LIFE_FULL_CELL_MAX));
  for (const cw of [LIFE_CALLOUT_W.full, LIFE_CALLOUT_W_TIGHT]) {
    for (let c = top; c >= 4; c--) {
      if (lifeMetrics({ mode: "full", cell: c, calloutW: cw }).width <= roomW) return { cell: c, calloutW: cw };
    }
  }
  return { cell: 4, calloutW: LIFE_CALLOUT_W_TIGHT };
}

/* Самая крупная клетка, которая ещё влезает: потолок для кнопки «+». */
function lifeFullCellCap() {
  return lifeFullFit(LIFE_FULL_CELL_MAX).cell;
}

/* Живой размер клетки в полном режиме: кнопки «+» и «−» меняют lifeFullCell
   и перерисовывают оверлей. */
function lifeFullGraphHTML() {
  const l = lifeState();
  const today = todayKey();
  if (!l.birth) return `<p class="muted small">Сначала введи дату рождения в профиле.</p>`;
  const fit = lifeFullFit(lifeFullCell);
  return lifeGraphHTML({ mode: "full", cell: fit.cell, calloutW: fit.calloutW, today, root: null });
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
/* Лесенка недель эпохи для слоя подсветки: прямоугольниками по строкам.
   Нужна для заливки — каждая строка отдельным замкнутым контуром. */
function lifeBandPath(from, to, m, numH) {
  const colOf = (n) => n % LIFE_WEEKS_PER_YEAR;
  const rowOf = (n) => Math.floor(n / LIFE_WEEKS_PER_YEAR);
  const x0 = (col) => m.gridX + col * m.pitch;
  const y0 = (row) => numH + row * m.rowH;
  const parts = [];
  const r1 = rowOf(from);
  const r2 = rowOf(Math.max(from, to - 1));
  for (let row = r1; row <= r2; row++) {
    const c1 = row === r1 ? colOf(from) : 0;
    const c2 = row === r2 ? colOf(to - 1) : LIFE_WEEKS_PER_YEAR - 1;
    if (c2 < c1) continue;
    const x = x0(c1);
    const y = y0(row);
    const w = x0(c2) + m.cell - x;
    const h = m.cell;
    parts.push(`M${x} ${y}h${w}v${h}h${-w}z`);
  }
  return parts.join("");
}

/* Один многоугольник по ВНЕШНЕМУ контуру эпохи — для обводки и для
   дырки в затемнении.

   Отдельные прямоугольники на каждую строку обводились каждый сам по
   себе: получалась рамка вокруг каждой строки — те самые «штуки» на
   экране, а не контур эпохи. Здесь граница обходится один раз: верх
   первой строки, ступеньки по правому краю, низ последней, ступеньки по
   левому. Границы проходят по середине зазора между клетками, поэтому
   контур не липнет к клеткам и не залезает в соседнюю эпоху. */
function lifeBandOutline(from, to, m, numH) {
  const colOf = (n) => n % LIFE_WEEKS_PER_YEAR;
  const rowOf = (n) => Math.floor(n / LIFE_WEEKS_PER_YEAR);
  /* Граница по c-й колонке: середина зазора, а по краям — край сетки. */
  const X = (c) => (c <= 0 ? m.gridX : c >= LIFE_WEEKS_PER_YEAR ? m.gridRight : m.gridX + c * m.pitch - m.gap / 2);
  const Y = (r) => (r <= 0 ? numH : numH + r * m.pitch - m.gap / 2);
  const r1 = rowOf(from);
  const r2 = rowOf(Math.max(from, to - 1));
  const L1 = colOf(from);
  const R2 = colOf(to - 1);
  const pts = [];
  if (r1 === r2) {
    pts.push([X(L1), Y(r1)], [X(R2 + 1), Y(r1)], [X(R2 + 1), Y(r2 + 1)], [X(L1), Y(r2 + 1)]);
  } else {
    pts.push(
      [X(L1), Y(r1)],
      [X(LIFE_WEEKS_PER_YEAR), Y(r1)],
      [X(LIFE_WEEKS_PER_YEAR), Y(r2)],
      [X(R2 + 1), Y(r2)],
      [X(R2 + 1), Y(r2 + 1)],
      [X(0), Y(r2 + 1)],
      [X(0), Y(r1 + 1)],
      [X(L1), Y(r1 + 1)],
    );
  }
  const n = (v) => Math.round(v * 100) / 100;
  return pts.map((p, i) => `${i ? "L" : "M"}${n(p[0])} ${n(p[1])}`).join("") + "Z";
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
/* Лесенка недель эпохи для слоя подсветки: путь по клеткам from..to-1,
   прямоугольниками по строкам. Первая строка — с колонки from%52 до конца
   (или до to, если эпоха кончается в той же строке), средние — целиком,
   последняя — до колонки (to-1)%52 включительно.
   Возвращает SVG-путь в координатах сцены. */

/*
   Разметка графика.

   ОДНА СЦЕНА (.life-scene, position: relative, width из lifeMetrics)
   держит всё: SVG-слой, колонку возраста и сетку. Координаты в SVG и в
   разметке берутся из одного lifeMetrics — поэтому они не могут разойтись.
   Сетка и номера недель сдвинуты на gridX (выноски + возраст); у самих
   .life-grid и .life-week-nums никаких своих отступов нет.

   SVG лежит ПОВЕРХ сетки (z-index выше, pointer-events: none), иначе
   линии и кольца прячутся под клетками. Наведение ловят только подписи
   (в своей левой зоне) и бейджи вех (у них расширена область попадания).

   mode = "card" | "narrow" | "full" — различаются только метрики: размер
   клетки и наличие выносок. Двух копий разметки нет.
*/
function lifeGraphHTML(opts) {
  const o = opts || {};
  const l = lifeState();
  const today = o.today || todayKey();
  if (!isIsoDate(l.birth)) {
    return `<p class="muted small">Введи дату рождения — покажем календарь недель.</p>`;
  }
  const { grid, bands, marks } = lifeGraphModel(l.birth, today, l.years);
  const m = lifeMetrics({ mode: o.mode, cell: o.cell });
  const { cell, gap, pitch, gridX, numH, rowH } = m;
  const height = m.heightFor(grid.years.length);

  /* Y строк в координатах SVG: сверху строка номеров недель, дальше pitch. */
  const rowsTopSvg = grid.years.map((_, y) => numH + y * rowH);

  const rows = grid.years
    .map((cells) => {
      const body = cells
        .map((c) => {
          /* Цвет эпохи важнее «прожито/не прожито»: он и есть содержание.
             Уже посчитан в lifeGrid по началу недели. */
          const cls = ["life-cell"];
          if (c.current) cls.push("life-now");
          else if (c.lived) cls.push("life-lived");
          if (c.epoch) cls.push(`life-ep-${c.epoch}`, c.future ? "life-ep-future" : "life-ep-past");
          const hits = marks.filter((mk) => mk.week === c.n);
          let badge = "";
          if (hits.length && m.mode === "narrow") {
            const n = marks.indexOf(hits[0]) + 1;
            badge = `<span class="life-mark life-mark-num" data-mark-week="${c.n}" data-mark-id="${escapeHtml(hits[0].id)}" style="--mk: var(--life-${hits[0].color})">${n}</span>`;
          } else if (hits.length) {
            const mk = hits[0];
            badge = `<span class="life-mark" data-mark-week="${c.n}" data-mark-id="${escapeHtml(mk.id)}" style="--mk: var(--life-${mk.color})" title="${escapeHtml(hits.map((x) => x.text).join(" · "))}"></span>`;
          }
          const title = `${c.n % LIFE_WEEKS_PER_YEAR === 0 ? c.n / LIFE_WEEKS_PER_YEAR : Math.floor(c.n / LIFE_WEEKS_PER_YEAR)} лет, ${(c.n % LIFE_WEEKS_PER_YEAR) + 1}-я неделя${c.key ? ": " + c.key : ""}`;
          return `<i class="${cls.join(" ")}" style="width:${cell}px;height:${cell}px" title="${escapeHtml(title)}">${badge}</i>`;
        })
        .join("");
      /* Высота строки — pitch, то есть клетка вместе с зазором: тогда
         строка i начинается ровно на i*pitch, как и считает lifeMetrics.
         Если оставить высоту по клетке и добавить gap у контейнера, сетка
         становится выше SVG и кольца уезжают вверх. */
      return `<div class="life-row" style="height:${pitch}px;gap:${gap}px"><div class="life-week-cells" style="gap:${gap}px">${body}</div></div>`;
    })
    .join("");

  /* Возраст: подпись на первой строке каждого пятого года. Высота строки
     равна шагу сетки, поэтому подпись «25» стоит у 25-й строки. */
  const ages = grid.years
    .map((_, y) => `<b class="life-age" data-age="${y}" style="height:${pitch}px;line-height:${pitch}px;font-size:${Math.min(10, Math.max(7, cell))}px">${y % 5 === 0 ? y : ""}</b>`)
    .join("");

  /* Номера недель года сверху: 1, 5, 10 … 50. */
  const weekNums = Array.from({ length: LIFE_WEEKS_PER_YEAR }, (_, i) => {
    const n = i + 1;
    const label = n === 1 || n % 5 === 0 ? String(n) : "";
    return `<span class="life-wnum" style="width:${cell}px;font-size:${Math.min(9, Math.max(6, cell - 1))}px">${label}</span>`;
  }).join("");

  /* Подписи эпох справа: название по вертикали посередине диапазона и
     короткая черта к сетке. */
  /* Подписи эпох справа: горизонтальные плашки с выноской к своей полосе.
     Раскладка — bandLabelLayout: она разводит подписи по вертикали, чтобы
     короткие эпохи, попавшие в одну строку сетки, не ложились друг на
     друга (раньше у всех был один midY). */
  const bandPlaced = m.callouts
    ? bandLabelLayout(bands, m, {
        x: m.gridRight,
        width: m.rightPad - 6,
        lineHeight: 13,
        minGap: 4,
        sceneH: height,
        /* Сегодняшняя неделя: по ней якорится подпись текущей эпохи и
           ставится пометка «· сейчас». */
        todayWeek: markWeekIndex(today, l.birth),
      })
    : [];
  const bandLabels = bandPlaced
    .map((p) => {
      const lines = p.lines
        .map((ln, i) => `<tspan x="${p.x + 12}" y="${p.y + 3 + 10 + i * 13}">${escapeHtml(ln)}</tspan>`)
        .join("");
      return `<g class="life-band" data-band="${escapeHtml(p.id)}" data-color="${escapeHtml(p.color)}" style="--mk: var(--life-${p.color})" title="${escapeHtml(p.name)}">
        <line class="life-band-leader" x1="${p.leader.x1}" y1="${p.leader.y1}" x2="${p.leader.x2}" y2="${p.leader.y2}" />
        <rect class="life-band-chip" x="${p.x + 4}" y="${p.y + 3 + 4}" width="5" height="5" rx="1" />
        <text class="life-band-name" text-anchor="start">${lines}</text>
        <rect class="life-band-hit" x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="4" />
      </g>`;
    })
    .join("");

  /* Слой подсветки эпохи: на каждую эпоху свой путь-лесенка. Внешний
     прямоугольник минус контур — это и есть затемнение через fill-rule:
     evenodd; контур обводим цветом эпохи. Слои скрыты и включаются одним
     классом на контейнере — сетку не трогаем, тысячи клеток не перекрашиваем. */
  const bandLayers = m.callouts
    ? `<g class="life-band-layers">
        ${bands
          .map((b) => {
            const toWeek = Math.min(b.to, grid.total);
            const outline = lifeBandOutline(b.from, toWeek, m, numH);
            if (!outline) return "";
            /* Дырка в затемнении — по тому же контуру, что и обводка: тогда
               тёмными остаются только недели вне эпохи, а зазоры внутри неё
               не превращаются в тёмные полоски. */
            const full = `M0 0H${m.width}V${height}H0z`;
            return `<g class="life-band-layer" data-band-layer="${escapeHtml(b.id)}" style="--mk: var(--life-${b.color})">
              <path class="life-band-shade" d="${full}${outline}" fill-rule="evenodd" />
              <path class="life-band-outline" d="${outline}" />
            </g>`;
          })
          .join("")}
      </g>`
    : "";

  /* Подписи вех слева. Раскладка — чистая функция, проверяется тестами.
     Сама подпись видна всегда, а линия и кольцо — только у наведённой. */
  const calloutItems = marks.map((mk) => ({ id: mk.id, week: mk.week, text: mk.text }));
  const layout = m.callouts
    ? calloutLayout(calloutItems, cell, rowsTopSvg, {
        xRight: m.leftPad - 12,
        width: m.calloutW,
        gridX,
        ring: Math.max(3, Math.round(cell * 0.62)),
      })
    : [];
  const markColor = {};
  marks.forEach((mk) => {
    markColor[mk.id] = mk.color;
  });

  const calloutGroups = layout
    .map((p) => {
      /* lifeColorFor отдаёт уже готовое имя палитры («c3»), поэтому здесь
         одна подстановка, а не «var(--life-var(--life-c3))». */
      const color = `var(--life-${String(markColor[p.id] || "c1").replace(/^var\(--life-(.+)\)$/, "$1")})`;
      /* Строки подписи идут сверху вниз от её верхнего края, а не от
         «y + 11»: иначе повисшая вторая строка уезжает за низ плашки. */
      const lines = p.lines
        .map((ln, i) => `<tspan x="${p.x + p.w}" y="${p.y + 11 + i * 13}">${escapeHtml(ln)}</tspan>`)
        .join("");
      /* Линия: тёмная подложка шире и сам цвет поверх — читается и на
         яркой сетке, и на тёмной. */
      return `<g class="life-callout" data-callout="${escapeHtml(p.id)}" data-week="${p.week}" style="--mk: ${color}">
        <rect class="life-callout-hit" x="${p.x - 6}" y="${p.y - 3}" width="${p.w + 12}" height="${p.h + 6}" rx="5" />
        <text class="life-callout-text" text-anchor="end">${lines}</text>
        <g class="life-callout-leader">
          <line class="life-callout-back" x1="${p.line.x1}" y1="${p.line.y1}" x2="${p.line.x2}" y2="${p.line.y2}" />
          <line class="life-callout-line" x1="${p.line.x1}" y1="${p.line.y1}" x2="${p.line.x2}" y2="${p.line.y2}" />
          <circle class="life-callout-ring" cx="${p.cx}" cy="${p.cy}" r="${p.ring}" />
          <circle class="life-callout-dot" cx="${p.cx}" cy="${p.cy}" r="${Math.max(1.5, p.ring / 3)}" />
        </g>
      </g>`;
    })
    .join("");

  const svg = m.callouts
    ? `<svg class="life-svg" width="${m.width}" height="${height}" viewBox="0 0 ${m.width} ${height}" aria-hidden="true">
        ${bandLayers}
        ${bandLabels}
        ${calloutGroups}
      </svg>`
    : "";

  /* Телефон: нумерованный список «1 — 12.03.2024 — текст» под сеткой. */
  const narrowList =
    m.mode === "narrow" && marks.length
      ? `<ol class="life-mark-list">${marks
          .map(
            (mk) => `<li value="${marks.indexOf(mk) + 1}"><span class="life-mark-num" style="--mk: var(--life-${mk.color})">${marks.indexOf(mk) + 1}</span>
            <span class="muted small">${mk.date.split("-").reverse().join(".")}</span>
            <span>${escapeHtml(mk.text)}</span></li>`
          )
          .join("")}</ol>`
      : "";

  const legend = bands.length
    ? `<div class="life-legend">${bands
        .map((b) => `<span class="life-legend-item" data-legend-band="${escapeHtml(b.id)}" style="--mk: var(--life-${b.color})"><i class="life-chip life-ep-${b.color} life-ep-past"></i>${escapeHtml(b.name)}</span>`)
        .join("")}</div>`
    : "";

  return `
    <div class="life-graph life-graph-${m.mode}" data-mode="${m.mode}" data-cell="${cell}" data-callout-w="${m.calloutW}"
         style="--life-cell:${cell}px;--life-gap:${gap}px;--life-pitch:${pitch}px;--life-left:${m.leftPad}px;--life-age:${m.ageW}px;--life-num:${numH}px">
      <div class="life-scroll">
        <div class="life-scene" data-life-scene style="width:${m.width}px;height:${height}px">
          ${svg}
          <div class="life-age-col" style="left:${m.leftPad}px;top:${numH}px;width:${m.ageW}px">${ages}</div>
          <div class="life-grid-body" style="left:${gridX}px;top:0">
            <div class="life-week-nums" style="gap:${gap}px;height:${numH}px">${weekNums}</div>
            <div class="life-grid">${rows}</div>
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
  /* Подпись и границы кнопок — по РЕАЛЬНО нарисованной клетке, а не по
     желаемой: иначе в нешироком окне подпись обещала бы 16 px, а клетки
     были бы 9. */
  const shown = lifeFullFit(lifeFullCell).cell;
  const cap = lifeFullCellCap();
  const label = overlay.querySelector("[data-life-zoom-label]");
  if (label) label.textContent = `${shown} px`;
  const minus = overlay.querySelector('[data-life-zoom="-1"]');
  const plus = overlay.querySelector('[data-life-zoom="1"]');
  if (minus) minus.disabled = shown <= 4;
  if (plus) plus.disabled = shown >= cap;
}

/* Экранирование для querySelector: id вида «e-1a2b» безопасны, но вехи
   могут прийти с сервера с чем угодно — лучше не падать на кавычке. */
function cssEsc(s) {
  const v = String(s == null ? "" : s);
  if (typeof CSS !== "undefined" && CSS && typeof CSS.escape === "function") return CSS.escape(v);
  return v.replace(/[^a-zA-Z0-9_-]/g, (c) => "\\" + c);
}

/* ─────────── наведение ───────────

   Правила, из которых собран обработчик:

   1. Наведение реагирует ТОЛЬКО на цели: подпись вехи [data-callout],
      бейдж вехи на клетке [data-mark-id], подпись эпохи [data-band].
      Над клетками, зазорами и пустым местом обработчик ничего не делает и
      ничего не сбрасывает — раньше сброс на каждой границе клетки и был
      тем морганием.
   2. Состояние меняется только когда оно реально меняется: лишних записей
      в DOM нет.
   3. Подсветка эпохи — один класс на слой в SVG. Сетка при этом не
      перекрашивается: ни filter, ни box-shadow на клетках.
   4. Подсветка эпохи при движении мыши по сетке — по координатам, не по
      клеткам: pointermove на сетке переводится в номер недели арифметикой,
      и меняется только подпись эпохи справа. rAF-ограничение, чтобы
      движение мыши не вызывало больше одного пересчёта за кадр.
*/

/* Номер недели по координатам внутри сетки. Зазор между клетками
   относится к ближайшей клетке — иначе на границе клетки номер «прыгает». */
function lifeWeekAtPoint(x, y, m, total) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (y < 0) return null;
  const col = Math.floor((x + m.gap / 2) / m.pitch);
  const row = Math.floor(y / m.pitch);
  if (col < 0 || col >= LIFE_WEEKS_PER_YEAR) return null;
  const week = row * LIFE_WEEKS_PER_YEAR + col;
  if (!Number.isFinite(total) || week >= total) return null;
  return week;
}

function bindLifeHover(root) {
  if (!root || root.__vpHover) return;
  root.__vpHover = true;

  /* Текущее состояние: какая веха наведена и какая эпоха подсвечена.
     Держим в памяти, чтобы не читать DOM на каждое движение. */
  let markId = null;
  let bandId = null;

  const graphs = () => root.querySelectorAll(".life-graph");

  const setMark = (id) => {
    if (markId === id) return;
    graphs().forEach((g) => {
      if (id) g.setAttribute("data-lit-mark", id);
      else g.removeAttribute("data-lit-mark");
    });
    root.querySelectorAll(".life-callout.life-hover, .life-mark.life-hover").forEach((n) => n.classList.remove("life-hover"));
    if (id) {
      const g = root.querySelector(`[data-callout="${cssEsc(id)}"]`);
      if (g) g.classList.add("life-hover");
      /* Бейдж на клетке — вторая половина той же вехи: подсвечиваем и его. */
      root.querySelectorAll(`[data-mark-id="${cssEsc(id)}"]`).forEach((n) => n.classList.add("life-hover"));
    }
    markId = id;
  };

  const setBand = (id) => {
    if (bandId === id) return;
    graphs().forEach((g) => {
      if (id) g.setAttribute("data-lit-band", id);
      else g.removeAttribute("data-lit-band");
    });
    root.querySelectorAll(".life-band-hover").forEach((n) => n.classList.remove("life-band-hover"));
    /* Слой подсветки снимаем СО ВСЕХ эпох, а не только добавляем новой.
       Без этого каждый переход накапливал включённые слои: затемнение по
       66 % ложилось друг на друга, сетка чернела, а контур старой эпохи
       оставался — и всё это не гасло даже после ухода с графика. */
    root.querySelectorAll(".life-band-layer-on").forEach((n) => n.classList.remove("life-band-layer-on"));
    if (id) {
      const b = root.querySelector(`[data-band="${cssEsc(id)}"]`);
      if (b) b.classList.add("life-band-hover");
      const lay = root.querySelector(`[data-band-layer="${cssEsc(id)}"]`);
      if (lay) lay.classList.add("life-band-layer-on");
    }
    bandId = id;
  };

  /* Найти цель среди предков узла: только три разрешённых вида. */
  const targetOf = (el) => {
    if (!el || !el.closest) return null;
    const mark = el.closest("[data-callout]");
    if (mark) return { kind: "mark", id: mark.dataset.callout };
    const badge = el.closest("[data-mark-id]");
    if (badge) return { kind: "mark", id: badge.dataset.markId };
    const band = el.closest("[data-band]");
    if (band) return { kind: "band", id: band.dataset.band };
    return null;
  };

  const apply = (t) => {
    if (!t) return;
    if (t.kind === "mark") {
      setBand(null);
      setMark(t.id);
    } else {
      setMark(null);
      setBand(t.id);
    }
  };

  /* Наведение мышью и пером. Слушаем over/out на корне: реагируем только
     на разрешённые цели, всё остальное — не наше дело. */
  root.addEventListener("pointerover", (e) => {
    const t = targetOf(e.target);
    if (!t) return;
    apply(t);
  });
  root.addEventListener("pointerout", (e) => {
    const from = targetOf(e.target);
    if (!from) return;
    const to = targetOf(e.relatedTarget);
    if (to) {
      /* Перешли с одной цели на другую — просто переключаем. */
      apply(to);
      return;
    }
    /* Ушли из цели в пустоту. Если это подпись вехи — снимаем её; если
       эпоха — снимаем эпоху, но только когда ушли с её подписи, а не
       просто проехали по клетке (клетки целями не считаются). */
    if (from.kind === "mark") setMark(null);
    else setBand(null);
  });
  root.addEventListener("pointerleave", () => {
    setMark(null);
    setBand(null);
  });

  /* Касание: короткое касание подписи или бейджа включает то же состояние,
     касание вне целей — сбрасывает. */
  root.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    const t = targetOf(e.target);
    if (t) apply(t);
    else {
      setMark(null);
      setBand(null);
    }
  });

  /* ── движение по сетке: какая эпоха под курсором ──

     Считаем по координатам, а не по клеткам: 3848 элементов не участвуют.
     Результат — только подпись эпохи справа (setBand), сетка не меняется. */
  const bandModel = () => {
    const l = lifeState();
    if (!isIsoDate(l.birth)) return { bands: [], total: 0 };
    const model = lifeGraphModel(l.birth, todayKey(), l.years);
    return { bands: model.bands, total: model.grid.total };
  };

  let raf = 0;
  let pending = null;
  const flush = () => {
    raf = 0;
    const p = pending;
    pending = null;
    if (!p) return;
    const { bands, total } = bandModel();
    const week = lifeWeekAtPoint(p.x, p.y, p.m, total);
    const band = lifeBandAtWeek(bands, week);
    if (band) setBand(band.id);
    else if (markId === null) setBand(null);
  };

  root.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    /* Пока курсор на подписи вехи или эпохи, координатный ховер не работает:
       у этих целей своё состояние, и перебивать его нельзя. */
    if (targetOf(e.target)) return;
    const gridBody = e.target && e.target.closest ? e.target.closest(".life-grid-body") : null;
    if (!gridBody) return;
    const graph = gridBody.closest(".life-graph");
    const scene = gridBody.closest(".life-scene");
    if (!graph || !scene || !scene.getBoundingClientRect || !gridBody.getBoundingClientRect) return;
    const box = scene.getBoundingClientRect();
    const gb = gridBody.getBoundingClientRect();
    /* Размеры берём из метрик — тех же, из которых построена разметка.
       Читать пиксели из CSS-переменных было бы хрупко: строка вида «12px»
       легко превращается в NaN, и тогда весь ховер молчит. */
    const m = lifeMetrics({
      mode: graph.dataset.mode,
      cell: Number(graph.dataset.cell) || 12,
      calloutW: Number(graph.dataset.calloutW) || undefined,
    });
    /* Координаты внутри сетки. Начало сетки знаем из метрик, но на случай
       масштабирования браузера берём реальную ширину сетки и растягиваем
       шаг: так ховер не разъедется при зуме. */
    const scale = gb.width && m.gridW ? gb.width / m.gridW : 1;
    pending = {
      x: (e.clientX - box.left - m.gridX * scale) / (scale || 1),
      y: (e.clientY - box.top - m.numH * scale) / (scale || 1),
      m,
    };
    if (!raf) raf = (typeof requestAnimationFrame === "function" ? requestAnimationFrame : (fn) => setTimeout(fn, 16))(flush);
  });

  root.addEventListener("pointerleave", () => {
    if (raf) {
      (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : clearTimeout)(raf);
      raf = 0;
    }
    pending = null;
  });
}

function openLifeOverlay() {
  if (typeof document === "undefined" || !lifeState().birth) return null;
  /* Второй оверлей не плодим: если он уже открыт — просто перерисовываем. */
  const existing = document.getElementById(LIFE_OVERLAY_ID);
  if (existing) {
    lifeOverlayRedraw();
    return existing;
  }
  /* Потолок окна: если запомненная клетка больше влезающей, «+» была бы
     активна и ничего не делала. Подтягиваем к потолку. */
  lifeFullCell = Math.min(lifeFullCell, lifeFullCellCap());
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
      /* Считаем от ЖЕЛАЕМОЙ клетки, а не от показанной: в узком окне
         показанная уже урезана потолком, и «−» от неё не сдвинул бы ничего.
         Нижняя граница здесь 4, а не «минимум полного режима» (10):
         в окне 1024 px потолок влезания — 9 px, и с минимумом 10 кнопка
         «−» упиралась в него, не уменьшая ничего. */
      lifeFullCell = Math.min(LIFE_FULL_CELL_MAX, Math.max(4, lifeFullCell + dir * 2));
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

/* Прокрутка сетки в карточке: сейчас — так, чтобы сегодняшняя неделя была
   в поле зрения. Раньше здесь искался .life-grid-scroll, но прокрутку
   переименовали в .life-scroll, и функция молча перестала что-либо делать:
   карточка открывалась на 0-й неделе, хотя живёшь ты на 1341-й. */
function prepareLifeCard(root) {
  const scroller = root.querySelector(".life-scroll");
  if (!scroller) return;
  if (scroller.scrollWidth <= scroller.clientWidth) return;
  const now = root.querySelector(".life-cell.life-now");
  if (now && now.offsetLeft) {
    /* Ставим текущую неделю примерно в середину окна — так видно и то, что
       перед ней, и немного будущего. */
    scroller.scrollLeft = Math.max(0, now.offsetLeft - scroller.clientWidth / 2);
    return;
  }
  scroller.scrollLeft = scroller.scrollWidth;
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

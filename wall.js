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
  partState(l, "epochs");
  partState(l, "marks");
  return l;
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
  return { color: hit.epoch.color, future: dateKey > today };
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
  if (week >= LIFE_YEARS * LIFE_WEEKS_PER_YEAR) return null;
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

const LIFE_YEARS = 90;
const LIFE_WEEKS_PER_YEAR = 52;

/* Сколько недель прожито к сегодняшнему дню. Считаем по календарным
   неделям от даты рождения: целые годы дают 52 недели, остаток — по дням.
   Ограничиваем сверху 90 × 52, чтобы сетка не переполнялась. */
function lifeWeeksLived(birth, today) {
  if (!isIsoDate(birth)) return 0;
  const b = isoToUtc(birth);
  const t = isoToUtc(today || todayKey());
  if (!b || !t || t < b) return 0;
  const days = Math.floor((t - b) / 86_400_000);
  const weeks = Math.floor(days / 7);
  return Math.max(0, Math.min(LIFE_YEARS * LIFE_WEEKS_PER_YEAR, weeks));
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
function lifeGrid(birth, today) {
  const lived = lifeWeeksLived(birth, today);
  const total = LIFE_YEARS * LIFE_WEEKS_PER_YEAR;
  const born = isoToUtc(birth);
  const epochs = sortedEpochs();
  const years = [];
  for (let y = 0; y < LIFE_YEARS; y++) {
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

/* Вехи по номеру недели: { "128": [mark, ...] }. */
function marksByWeek(birth) {
  const byWeek = {};
  lifeMarks().forEach((m) => {
    const week = markWeekIndex(m.date, birth);
    if (week === null) return;
    (byWeek[week] = byWeek[week] || []).push(m);
  });
  return byWeek;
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

/* Карточка «Дата рождения» в профиле. */
const LIFE_CARD_ID = "lifeCard";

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
  return root;
}

function lifeCardHTML(today) {
  const l = lifeState();
  const grid = l.birth ? lifeGrid(l.birth, today) : null;

  const form = `
    <div class="life-form">
      <input type="date" id="lifeBirth" value="${l.birth || ""}" max="${today}" />
      <button class="primary-btn" type="button" data-life-save>Сохранить</button>
    </div>
    ${l.birth ? `<p class="muted small">Чтобы убрать дату, очисти поле и сохрани ещё раз.</p>` : ""}`;

  if (!grid) {
    return `
      <div class="profile-label">Недели жизни</div>
      <p class="muted small">Введи дату рождения — покажем календарь недель. Ничего не уходит наружу: только твои данные.</p>
      ${form}`;
  }

  /* Оси: слева возраст каждые 5 лет, сверху номера недель года. */
  const epochs = sortedEpochs();
  const weeks = marksByWeek(l.birth);

  /* Возраст слева: подпись ставится на первой строке каждого пятого года,
     остальные строки получают пустую клетку той же высоты — сетка не
     съезжает, а подписи «прилипают» к левому краю при прокрутке. */
  const rows = grid.years
    .map((cells, y) => {
      const body = cells
        .map((c) => {
          /* Цвет эпохи важнее «прожито/не прожито»: он и есть содержание.
             Он уже посчитан в lifeGrid по началу недели — второй копии
             правил здесь нет. Прожитые недели — полным цветом, будущие бледным. */
          const cls = ["life-cell"];
          if (c.current) cls.push("life-now");
          else if (c.lived) cls.push("life-lived");
          if (c.epoch) cls.push(`life-ep-${c.epoch}`, c.future ? "life-ep-future" : "life-ep-past");
          const hits = weeks[c.n];
          const mark = hits && hits.length
            ? `<span class="life-mark" data-mark-week="${c.n}" title="${escapeHtml(hits.map((m) => m.text).join(" · "))}"></span>`
            : "";
          const title = `${y} лет, ${c.n % 52 + 1}-я неделя${hits && hits.length ? ": " + hits.map((m) => m.text).join(" · ") : ""}`;
          return `<i class="${cls.join(" ")}" title="${escapeHtml(title)}">${mark}</i>`;
        })
        .join("");
      return `<div class="life-row"><div class="life-week-cells">${body}</div></div>`;
    })
    .join("");

  /* Номера недель года сверху: 1, 5, 10 … 50. */
  const weekNums = Array.from({ length: LIFE_WEEKS_PER_YEAR }, (_, i) => {
    const n = i + 1;
    const label = n === 1 || n % 5 === 0 ? String(n) : "";
    return `<span class="life-wnum">${label}</span>`;
  }).join("");

  /* Легенда эпох под сеткой — только если они есть. */
  const legend = epochs.length
    ? `<div class="life-legend">${epochs
        .map((e) => `<span class="life-legend-item"><i class="life-chip life-ep-${e.color} life-ep-past"></i>${escapeHtml(e.name)}</span>`)
        .join("")}</div>`
    : "";

  return `
    <div class="profile-label">Недели жизни</div>
    <p class="muted small">Каждая клетка — неделя. Прожито недель: <b>${grid.lived}</b> из ${grid.total}.</p>
    ${form}
    <div class="life-grid-wrap">
      <div class="life-age-col">${grid.years.map((_, y) => `<b class="life-age">${y % 5 === 0 ? y : ""}</b>`).join("")}</div>
      <div class="life-grid-scroll">
        <div class="life-week-nums"><span class="life-wnum-pad"></span>${weekNums}</div>
        <div class="life-grid">${rows}</div>
      </div>
    </div>
    ${legend}
    ${epochsForm(today)}
    ${marksForm(today, l.birth)}`;
}

/* Форма эпохи: название, дата начала, цвет из палитры. */
function epochsForm(today) {
  const chips = LIFE_PALETTE.map(
    (c) => `<label class="life-color-pick" title="${LIFE_COLOR_NAMES[c]}"><input type="radio" name="lifeColor" value="${c}"${c === LIFE_PALETTE[0] ? " checked" : ""} /><i class="life-chip life-ep-${c} life-ep-past"></i></label>`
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
        <input type="date" id="epochStart" value="${today}" max="${today}" />
        <button class="primary-btn" type="button" data-epoch-add>Добавить эпоху</button>
      </div>
      <div class="life-colors" role="radiogroup" aria-label="Цвет эпохи">${chips}</div>
    </div>`;
}

/* Форма вехи: дата и короткий текст до 60 символов. */
function marksForm(today, birth) {
  const list = sortedMarks()
    .map(
      (m) => `<li class="life-item"><span class="life-dot"></span>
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

  const input = root.querySelector("#lifeBirth");
  const save = root.querySelector("[data-life-save]");
  if (save) {
    save.addEventListener("click", () => {
      const value = input ? input.value : "";
      const rec = writeLife(value);
      if (rec && rec.invalid) {
        if (typeof toast === "function") toast("Такой даты нет — проверь день и месяц");
        return;
      }
      redrawLife(root);
      if (typeof toast === "function") toast(rec.birth ? "Дата рождения сохранена" : "Дата рождения убрана");
    });
  }
}

/* Перерисовать карточку, заново повесив обработчики. */
function redrawLife(root) {
  root.dataset.html = "";
  renderLife();
}

/* Обработчики эпох и вех — делегированием от карточки: список меняется,
   и вешать заново на каждый элемент пришлось бы на каждой перерисовке.
   Ставится один раз при создании карточки. */
function bindLifeCard(root) {
  if (root.__vpLife) return;
  root.__vpLife = true;

  root.addEventListener("click", (e) => {
    const t = e.target;

    /* Кружок вехи на сетке: показываем текст. */
    const markDot = t.closest ? t.closest("[data-mark-week]") : null;
    if (markDot) {
      const week = Number(markDot.dataset.markWeek);
      const birth = lifeState().birth;
      const hits = marksByWeek(birth)[week] || [];
      if (hits.length && typeof toast === "function") {
        toast(hits.map((m) => `${m.date}: ${m.text}`).join(" · "));
      }
      return;
    }

    const epochDel = t.closest ? t.closest("[data-epoch-del]") : null;
    if (epochDel) {
      removeEpoch(epochDel.dataset.epochDel);
      redrawLife(root);
      return;
    }

    const epochAdd = t.closest ? t.closest("[data-epoch-add]") : null;
    if (epochAdd) {
      const name = root.querySelector("#epochName");
      const start = root.querySelector("#epochStart");
      const picked = root.querySelector('input[name="lifeColor"]:checked');
      const rec = addEpoch(name ? name.value : "", start ? start.value : "", picked ? picked.value : "");
      if (!rec) {
        if (typeof toast === "function") toast("Эпохе нужны название и дата начала");
        return;
      }
      redrawLife(root);
      if (typeof toast === "function") toast("Эпоха добавлена");
      return;
    }

    const markDel = t.closest ? t.closest("[data-mark-del]") : null;
    if (markDel) {
      removeMark(markDel.dataset.markDel);
      redrawLife(root);
      return;
    }

    const markAdd = t.closest ? t.closest("[data-mark-add]") : null;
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

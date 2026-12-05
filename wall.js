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

/* Дата рождения хранится как { birth: "YYYY-MM-DD", at: <ms> }.
   Пустой объект — не введена. Старые данные без поля тоже пустые. */
function lifeState() {
  if (!state.life || typeof state.life !== "object") state.life = {};
  const l = state.life;
  if (typeof l.birth !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(l.birth)) {
    if (l.birth !== undefined) delete l.birth;
  }
  if (!Number.isFinite(Number(l.at))) l.at = 0;
  return l;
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
   текущая неделя — подсвечена. */
function lifeGrid(birth, today) {
  const lived = lifeWeeksLived(birth, today);
  const total = LIFE_YEARS * LIFE_WEEKS_PER_YEAR;
  const years = [];
  for (let y = 0; y < LIFE_YEARS; y++) {
    const cells = [];
    for (let w = 0; w < LIFE_WEEKS_PER_YEAR; w++) {
      const n = y * LIFE_WEEKS_PER_YEAR + w;
      cells.push({ n, lived: n < lived, current: n === lived && lived < total });
    }
    years.push(cells);
  }
  return { lived, total, years };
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

  /* 90 строк, в каждой 52 клетки. Прожито — закрашено, текущая — подсвечена. */
  const rows = grid.years
    .map((cells, y) => {
      const body = cells
        .map((c) => {
          const cls = c.current ? "life-cell life-now" : c.lived ? "life-cell life-lived" : "life-cell";
          /* Возраст строки виден по номеру года: без подписей «осталось». */
          return `<i class="${cls}"></i>`;
        })
        .join("");
      return `<div class="life-row" title="${y + 1}-й год жизни">${body}</div>`;
    })
    .join("");

  return `
    <div class="profile-label">Недели жизни</div>
    <p class="muted small">Каждая клетка — неделя. Прожито недель: <b>${grid.lived}</b> из ${grid.total}.</p>
    ${form}
    <div class="life-grid">${rows}</div>`;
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
      root.dataset.html = "";
      renderLife();
      if (typeof toast === "function") toast(rec.birth ? "Дата рождения сохранена" : "Дата рождения убрана");
    });
  }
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

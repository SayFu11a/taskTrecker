/* ── Старт дня ───────────────────────────────────────────────────────
   Первое рабочее действие дня ставит метку времени: минуты любого блока
   или запуск таймера. Метка одна на день и не перезаписывается, старые
   не удаляются. XP за неё не хранится — его считает levels.js по
   START_WINDOWS / startBonusFor из data.js: до 10:00 +15, до 12:00 +8.

   Здесь только запись метки и карточка на главной с обратным отсчётом
   до закрытия окна и кнопкой таймера. Своих todayKey / hoursFor /
   runningTimers нет — берём из app.js. */

/* Сколько минут осталось до конца бонусного окна. null — окна уже нет. */
function startWindowLeft(now) {
  const mins = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  for (const w of START_WINDOWS) {
    const [h, m] = w.until.split(":").map(Number);
    const until = h * 60 + m;
    if (mins < until) return { until: w.until, xp: w.xp, leftMin: Math.ceil(until - mins) };
  }
  return null;
}

/* За сегодня уже была работа: записанные минуты или идущий таймер.
   Просто открыть сайт — не старт. */
function dayWorkStarted(key) {
  if (savedMinutesFor(key) > 0) return true;
  return runningTimers().some((t) => t.date === key);
}

/* Когда за день случилось первое рабочее действие. Самый ранний из
   известных следов: отметки минут, старты и стопы таймеров. Нужен для
   случая «минуты уже есть, а метки ещё нет» — после обновления сайта
   утренняя работа не должна превращаться в вечерний старт. */
function dayStartMoment(key) {
  const day = (state.hours || {})[key] || {};
  const marks = [];
  const pushIso = (iso) => {
    const t = new Date(iso).getTime();
    if (Number.isFinite(t)) marks.push(t);
  };
  Object.keys(day).forEach((id) => {
    const rec = blockRecord(key, id);
    if (rec.timer && rec.timer.startedAt) pushIso(rec.timer.startedAt);
    if (rec.stoppedAt) pushIso(rec.stoppedAt);
    if (rec.minAt) marks.push(Number(rec.minAt));
  });
  const now = Date.now();
  /* Отметки с сервера бывают впереди — в будущее метку не пускаем. */
  const past = marks.filter((t) => Number.isFinite(t) && t <= now);
  if (!past.length) return null;
  return new Date(Math.min(...past)).toISOString();
}

/* Поставить метку «старт дня». Одна на день: если уже стоит — не трогаем
   и просто возвращаем бонус, который за неё положен. */
function noteDayStart() {
  if (typeof state === "undefined") return null;
  const key = todayKey();
  if (!state.dayStartAt) state.dayStartAt = {};
  const saved = state.dayStartAt[key];
  if (saved) return startBonusFor(saved);
  if (!dayWorkStarted(key)) return null;
  const moment = dayStartMoment(key) || new Date().toISOString();
  state.dayStartAt[key] = moment;
  if (typeof renderStartCard === "function") renderStartCard();
  return startBonusFor(moment);
}

/* ── карточка на главной ── */

const START_CARD_ID = "startCard";

/* Куда встать: на вкладке «День» перед плашкой «Сейчас». */
function startCardRoot() {
  let root = document.getElementById(START_CARD_ID);
  if (root) return root;
  const nowCard = document.getElementById("nowCard");
  if (!nowCard || !nowCard.parentNode) return null;
  root = document.createElement("div");
  root.id = START_CARD_ID;
  root.className = "start-card card";
  nowCard.parentNode.insertBefore(root, nowCard);
  /* один обработчик на всю карточку: кнопка перерисовывается, а слушатель живёт */
  root.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-start-timer]");
    if (!btn) return;
    startTimer(btn.dataset.startTimer);
  });
  return root;
}

/* Блок для кнопки таймера: то, что сейчас по расписанию, иначе первый блок. */
function startCardBlock(key) {
  const info = typeof slotNow === "function" ? slotNow(new Date(), key) : null;
  const id = info && info.slot && info.slot.block;
  return id || (typeof BLOCKS !== "undefined" && BLOCKS[0] ? BLOCKS[0].id : null);
}

function renderStartCard() {
  const root = startCardRoot();
  if (!root) return;
  const key = todayKey();
  /* карточка про сегодня: в прошлых днях смотреть нечего */
  if (typeof selectedDate === "string" && selectedDate !== key) {
    root.hidden = true;
    return;
  }
  root.hidden = false;
  /* Разметку собираем целиком и меняем, только если что-то изменилось:
     обратный отсчёт тикает раз в 20 секунд, а лишняя перерисовка —
     это мигание и потеря фокуса на кнопке. */
  const html = startCardHTML(key);
  if (root.dataset.html !== html) {
    root.dataset.html = html;
    root.innerHTML = html;
  }
  root.classList.remove("start-done", "start-closed", "start-live");
  root.classList.add(markedState(key));
}

/* Класс-состояние карточки: день начат / окно закрыто / идёт отсчёт. */
function markedState(key) {
  if ((state.dayStartAt || {})[key]) return "start-done";
  return startWindowLeft(new Date()) ? "start-live" : "start-closed";
}

/* Разметка карточки — чистая сборка, без записи в DOM. */
function startCardHTML(key) {
  const marked = (state.dayStartAt || {})[key] || null;
  const running = runningTimers().filter((t) => t.date === key);
  const blockId = startCardBlock(key);
  const block = typeof BLOCKS !== "undefined" ? BLOCKS.find((b) => b.id === blockId) : null;
  const timerBtn = blockId
    ? `<button class="ghost-btn start-btn" data-start-timer="${blockId}">${
        running.length ? "Идёт: " + blockName(running[0].block) : "▶ Таймер · " + (block ? block.name : blockName(blockId))
      }</button>`
    : "";

  if (marked) {
    const bonus = startBonusFor(marked);
    const at = new Date(marked);
    const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    return `
      <div class="start-head">
        <span class="start-pill">Старт дня</span>
        <span class="start-left">${time}</span>
      </div>
      <div class="start-main">
        <div class="start-icon">✅</div>
        <div class="start-text">
          <div class="start-title">День начат в ${time}</div>
          <div class="start-sub">${bonus ? "Бонус за ранний старт: +" + bonus + " XP. Он уже в счёте." : "Бонус за ранний старт сегодня не положен — но день идёт."}</div>
        </div>
        ${timerBtn}
      </div>`;
  }

  const left = startWindowLeft(new Date());
  if (!left) {
    return `
      <div class="start-head">
        <span class="start-pill">Старт дня</span>
        <span class="start-left">окно закрыто</span>
      </div>
      <div class="start-main">
        <div class="start-icon">🌤️</div>
        <div class="start-text">
          <div class="start-title">Бонус за ранний старт уже не получить</div>
          <div class="start-sub">До 10:00 было +${START_WINDOWS[0].xp} XP, до 12:00 +${START_WINDOWS[1].xp}. Начни сейчас — день всё равно идёт.</div>
        </div>
        ${timerBtn}
      </div>`;
  }

  return `
    <div class="start-head">
      <span class="start-pill"><span class="live-dot"></span> Старт дня</span>
      <span class="start-left">до ${left.until} · ${fmtMinutes(left.leftMin)}</span>
    </div>
    <div class="start-main">
      <div class="start-icon">☀️</div>
      <div class="start-text">
        <div class="start-title">Начни до ${left.until} — +${left.xp} XP</div>
        <div class="start-sub">Первое действие дня: минуты любого блока или таймер. Бонус начисляется один раз.</div>
      </div>
      ${timerBtn}
    </div>`;
}

renderStartCard();
setInterval(renderStartCard, 20000);

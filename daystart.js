/* ── Старт дня ───────────────────────────────────────────────────────
   Метка «день начат» ставится за реальную работу: когда за сегодня
   набралась хотя бы одна минута (hoursFor учитывает и тикающий таймер).
   Просто открыть сайт, запустить таймер на десять секунд или остановить
   его раньше минуты — не старт.

   Время метки — самый ранний след дня (dayStartMoment): старт таймера,
   стоп или отметка минут. Только так минутный таймер, запущенный в 07:00
   и добитый в 09:00, даёт бонус за 07:00, а не за 09:00.

   XP не хранится: его считает levels.js по START_WINDOWS / startBonusFor
   из data.js. Хранится только state.dayStartAt["YYYY-MM-DD"] = ISO.

   Своих todayKey / hoursFor / runningTimers нет — берём из app.js. */

/* Сколько минут осталось до конца бонусного окна. null — окна уже нет.
   Окна перебираем, а не берём по индексу: их число задаётся в data.js. */
function startWindowLeft(now) {
  const mins = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  for (const w of START_WINDOWS) {
    const [h, m] = w.until.split(":").map(Number);
    const until = h * 60 + m;
    if (mins < until) return { until: w.until, xp: w.xp, leftMin: Math.ceil(until - mins) };
  }
  return null;
}

/* Список окон для текста карточки: «до 10:00 +15 XP · до 12:00 +8 XP». */
function startWindowsText() {
  return START_WINDOWS.map((w) => `до ${w.until} +${w.xp} XP`).join(" · ");
}

/* Когда за день случилось первое рабочее действие. Самый ранний из
   известных следов: старты и стопы таймеров, отметки минут. Нужен для
   случая «минута набралась, а метки ещё нет» — минутный таймер, начатый
   утром, не должен превращаться в вечерний старт. */
function dayStartMoment(key) {
  const day = (state.hours || {})[key] || {};
  const now = Date.now();

  /* Рамки дня: метка не может быть раньше 00:00 этого дня и позже «сейчас».
     Отметки с сервера бывают впереди — в будущее метку не пускаем. */
  const dayBegin = dateOf(key).getTime();
  const clamp = (t) => Math.min(Math.max(t, dayBegin), now);

  /* Только блоки, где была работа: записанные минуты или идущий таймер.
     Пустые попытки (запуск и стоп до минуты, «+15» и сразу «−15») сюда
     не попадают, иначе метка сдвигалась бы на них. stoppedAt не смотрим
     вообще: это след попытки, а не работы. */
  const marks = [];
  Object.keys(day).forEach((id) => {
    const rec = blockRecord(key, id);
    if (rec.timer && rec.timer.startedAt) {
      const started = new Date(rec.timer.startedAt).getTime();
      if (Number.isFinite(started)) marks.push(clamp(started));
      return;
    }
    if (!(rec.min > 0)) return;
    /* Минуты записаны в minAt, но работа шла до него: отступаем на
       накопленное время. Так «+60 мин в 15:00» не превращается в
       «старт в 15:00», если на самом деле работа началась в 14:00. */
    if (rec.minAt) marks.push(clamp(Number(rec.minAt) - rec.min * 60000));
  });

  if (!marks.length) return null;
  return new Date(Math.min(...marks)).toISOString();
}

/* Поставить метку «старт дня» для сегодняшнего дня.
   Возвращает { iso, bonus, fresh } либо null, если старта ещё не было.
   Метка одна на день: если стоит — не трогаем и не считаем новой. */
function noteDayStart() {
  if (typeof state === "undefined") return null;
  const key = todayKey();
  if (!state.dayStartAt) state.dayStartAt = {};
  const known = state.dayStartAt[key];
  if (known) return { iso: known, bonus: startBonusFor(known), fresh: false };

  /* Старт — это работа, а не открытие сайта: нужна хотя бы минута.
     hoursFor видит и записанные минуты, и тикающий таймер, поэтому
     таймер, идущий 40 секунд, метку ещё не даёт, а идущий 61 — даёт. */
  if (!(hoursFor(key) >= 1)) return null;

  const moment = dayStartMoment(key) || new Date().toISOString();
  state.dayStartAt[key] = moment;
  return { iso: moment, bonus: startBonusFor(moment), fresh: true };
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
    const stop = e.target.closest("[data-stop-timer]");
    if (stop) {
      stopTimer(todayKey(), stop.dataset.stopTimer);
      return;
    }
    const start = e.target.closest("[data-start-timer]");
    if (start) startTimer(start.dataset.startTimer);
  });
  return root;
}

/* Блок для кнопки таймера: то, что сейчас по расписанию, иначе первый блок. */
function startCardBlock(key) {
  /* Утром важнее план на сегодня: человек вчера решил, с чего начать.
     Нет плана или в нём нет блока — работает обычное расписание. */
  const plan = typeof planForToday === "function" ? planForToday() : null;
  if (plan && plan.block) return plan.block;
  const info = typeof slotNow === "function" ? slotNow(new Date(), key) : null;
  const id = info && info.slot && info.slot.block;
  return id || (typeof BLOCKS !== "undefined" && BLOCKS[0] ? BLOCKS[0].id : null);
}

function renderStartCard() {
  const root = startCardRoot();
  if (!root) return;
  const key = todayKey();

  /* Раз в 20 секунд карточка проверяет сегодняшний день: если таймер
     дотикал до первой минуты, метка появляется сама, без перезагрузки.
     Сохранение здесь своё — save() не вызывается, правка идёт мимо него. */
  const noted = noteDayStart();
  if (noted && noted.fresh) {
    saveLocalOnly();
    /* новая метка должна уехать на другие устройства сразу */
    if (typeof syncSoon === "function") syncSoon();
  }

  /* карточка про сегодня: в прошлых и будущих днях смотреть нечего */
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

  /* Идущий таймер — это кнопка «Стоп», а не повторный старт:
     startTimer отказался бы («уже идёт») и ничего бы не произошло. */
  let timerBtn = "";
  if (running.length) {
    const id = running[0].block;
    timerBtn = `<button class="ghost-btn start-btn start-btn-stop" data-stop-timer="${id}">■ Стоп · ${blockName(id)}</button>`;
  } else if (blockId) {
    timerBtn = `<button class="ghost-btn start-btn" data-start-timer="${blockId}">▶ Таймер · ${block ? block.name : blockName(blockId)}</button>`;
  }

  /* План на сегодня, записанный вчера: показываем в любом состоянии. */
  const plan = typeof planForToday === "function" ? planForToday() : null;
  const planLine = plan
    ? `<div class="start-plan">Главное сегодня: <b>${escapeHtml(plan.text)}</b></div>`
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
          ${planLine}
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
          ${planLine}
          <div class="start-sub">Было: ${startWindowsText()}. Начни сейчас — день всё равно идёт.</div>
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
        ${planLine}
        <div class="start-sub">Старт — это минута работы: минуты блока или идущий таймер. Бонус начисляется один раз.</div>
      </div>
      ${timerBtn}
    </div>`;
}

/* Карточка должна реагировать сразу: смена дня, правки минут, старт и стоп
   таймера. Обёртка та же, что у levels.js, — перехватываем renderAll. */
(function wrapRenderAll() {
  if (typeof window === "undefined" || typeof window.renderAll !== "function") return;
  const orig = window.renderAll;
  window.renderAll = function () {
    const r = orig.apply(this, arguments);
    renderStartCard();
    return r;
  };
})();

renderStartCard();
setInterval(renderStartCard, 20000);

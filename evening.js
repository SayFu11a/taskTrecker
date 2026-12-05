/* ── Вечерние итоги и план на завтра ─────────────────────────────────
   С 18:00 на вкладке «День» появляется карточка «Итоги дня»: короткая
   сводка (часы, XP, закрытые блоки, сундук) и одна строка плана на завтра
   с выбором блока. План пишется в state.dayPlan под ключом сегодняшнего
   дня — сам план относится к следующему.

   XP за план: окна EVENING_WINDOWS в data.js (до 21:00 +10, до 23:00 +5),
   считает levels.js частью plan по ПЕРВОЙ записи (at), поэтому
   переписывание плана бонус не увеличивает. XP не хранится.

   Утром план за вчера показывается в карточке «Старт дня», и кнопка
   таймера запускает блок из плана, а не блок по расписанию.

   Своих todayKey / hoursFor / computeXp нет — берём из app.js и уровней. */

/* ─────────── состояние ─────────── */

function dayPlanState() {
  if (!state.dayPlan || typeof state.dayPlan !== "object") state.dayPlan = {};
  return state.dayPlan;
}

/* Время по серверным часам — как у наград: план должен одинаково
   считаться на всех устройствах. stampNow() = srvNowMs() с откатом. */
function planNow() {
  return typeof stampNow === "function" ? stampNow() : Date.now();
}

/* План, записанный вчера — то есть план на сегодня. */
function planForToday() {
  const yesterday = typeof shiftDay === "function" ? shiftDay(todayKey(), -1) : null;
  if (!yesterday) return null;
  const rec = dayPlanState()[yesterday];
  if (!rec || !rec.text) return null;
  return { date: yesterday, ...rec };
}

/* Короче этого план не записываем: «ок», «да» и случайный символ — не план. */
const DAY_PLAN_MIN = 3;

/* Записать (или переписать) план на завтра. at пишется один раз —
   именно по нему считается бонус, поэтому вторая запись его не двигает. */
function writeDayPlan(text, blockId) {
  const t = String(text || "").trim().slice(0, 120);
  /* Меньше DAY_PLAN_MIN символов — не план: возвращаем null, интерфейс скажет,
     что написать, а бонус ночью за такую строку не начислится. */
  if (t.length < DAY_PLAN_MIN) return null;
  const key = todayKey();
  const st = dayPlanState();
  const now = planNow();
  const prev = st[key];
  st[key] = {
    text: t,
    block: blockId || (prev && prev.block) || "",
    at: prev && prev.at ? prev.at : new Date(now).toISOString(),
    editedAt: new Date(now).toISOString(),
  };
  saveLocalOnly();
  /* настройки изменились — снимок «уже отправлено» больше не совпадает */
  if (typeof settingsPushedSnapshot !== "undefined") settingsPushedSnapshot = null;
  if (typeof syncSoon === "function") syncSoon();
  return st[key];
}

/* ─────────── сводка дня ─────────── */

/* Всё для сводки берём из существующих функций: ничего нового не храним. */
function eveningSummary(key) {
  const levels = typeof window !== "undefined" ? window.__vpLevels : null;
  const xp = levels && typeof levels.computeXp === "function" ? Number(levels.computeXp().today) || 0 : 0;
  const goals = levels && levels.DAILY_GOAL ? levels.DAILY_GOAL : { bad: 60, norm: 150, good: 250 };
  const goal = goals[modeFor(key)] || goals.norm;
  const minutes = typeof hoursFor === "function" ? hoursFor(key) : 0;
  /* «Закрытые блоки» — те, у которых взят минимум (первый уровень). */
  const doneBlocks = typeof BLOCKS !== "undefined"
    ? BLOCKS.filter((b) => Boolean(levelOf(key, b.id))).length
    : 0;
  const chest = rewardsState().opened[key] || null;
  return { xp, goal, minutes, doneBlocks, blocks: typeof BLOCKS !== "undefined" ? BLOCKS.length : 7, chest };
}

/* ─────────── интерфейс ─────────── */

const EVENING_CARD_ID = "eveningCard";

/* Куда встать: на вкладке «День», сразу под «Сундуком дня». */
function eveningCardRoot() {
  let root = document.getElementById(EVENING_CARD_ID);
  if (root) return root;
  const anchor = document.getElementById("chestCard") || document.getElementById("startCard");
  if (!anchor || !anchor.parentNode) return null;
  root = document.createElement("div");
  root.id = EVENING_CARD_ID;
  root.className = "evening-card card";
  anchor.parentNode.insertBefore(root, anchor.nextSibling);
  root.addEventListener("click", (e) => {
    const save = e.target.closest("[data-plan-save]");
    if (!save) return;
    const input = document.getElementById("planInput");
    const select = document.getElementById("planBlock");
    const rec = writeDayPlan(input ? input.value : "", select ? select.value : "");
    if (!rec) {
      if (typeof toast === "function") toast("Напиши главное на завтра");
      return;
    }
    renderEveningCard();
    if (typeof renderStartCard === "function") renderStartCard();
    if (typeof toast === "function") toast("План на завтра записан");
    saveLocalOnly();
    if (typeof syncSoon === "function") syncSoon();
  });
  return root;
}

/* Карточка видна только в сегодняшнем дне и только с EVENING_FROM. */
function eveningVisible(key) {
  if (key !== todayKey()) return false;
  const now = new Date(planNow());
  const mins = now.getHours() * 60 + now.getMinutes();
  const [h, m] = EVENING_FROM.split(":").map(Number);
  return mins >= h * 60 + m;
}

function renderEveningCard() {
  const root = eveningCardRoot();
  if (!root) return;
  const key = todayKey();
  /* Карточка про сегодняшний день: и итоги, и план пишутся под сегодня.
     В прошлых и будущих днях её быть не должно. */
  if (typeof selectedDate === "string" && selectedDate !== key) {
    root.hidden = true;
    return;
  }
  if (!eveningVisible(key)) {
    root.hidden = true;
    return;
  }
  root.hidden = false;
  /* Поле не перерисовываем, пока человек в нём печатает: иначе ввод
     сбрасывался бы каждые 20 секунд. */
  const active = document.activeElement;
  if (active && root.contains(active) && active.id === "planInput") {
    return;
  }
  const html = eveningCardHTML(key);
  if (root.dataset.html !== html) {
    root.dataset.html = html;
    root.innerHTML = html;
  }
}

function eveningCardHTML(key) {
  const s = eveningSummary(key);
  const plan = dayPlanState()[key] || null;
  const blocks = typeof BLOCKS !== "undefined" ? BLOCKS : [];
  const options = blocks
    .map((b) => `<option value="${b.id}"${plan && plan.block === b.id ? " selected" : ""}>${escapeHtml(b.name)}</option>`)
    .join("");
  const chestText = s.chest ? "открыт" : "не открыт";

  return `
    <div class="evening-head">
      <span class="evening-pill">🌙 Итоги дня</span>
      <span class="evening-time">с ${EVENING_FROM}</span>
    </div>
    <div class="evening-summary">
      <span class="evening-stat"><b>${fmtMinutes(s.minutes)}</b> работы</span>
      <span class="evening-stat"><b>${s.xp}</b> / ${s.goal} XP</span>
      <span class="evening-stat"><b>${s.doneBlocks}</b> / ${s.blocks} блоков</span>
      <span class="evening-stat">сундук: <b>${chestText}</b></span>
    </div>
    <div class="evening-plan">
      <label class="evening-label" for="planInput">Главное на завтра</label>
      <input type="text" id="planInput" class="evening-input" maxlength="120"
             placeholder="Например: доделать форму заявки" value="${plan ? escapeHtml(plan.text) : ""}" />
      <div class="evening-row">
        <select id="planBlock" class="evening-select">${options}</select>
        <button class="ghost-btn evening-btn" data-plan-save="1">${plan ? "Переписать план" : "Записать план"}</button>
      </div>
      ${plan ? `<div class="evening-note">Записан в ${openTime(plan.at)}${plan.at !== plan.editedAt ? `, правлен в ${openTime(plan.editedAt)}` : ""}. Бонус считается по первой записи.</div>` : ""}
    </div>`;
}

/* ─────────── подключение ─────────── */

/* Карточка должна реагировать сразу: смена дня, правки, XP. Обёртка та же,
   что у levels.js, daystart.js и chest.js. */
(function wrapRenderAll() {
  if (typeof window === "undefined" || typeof window.renderAll !== "function") return;
  const orig = window.renderAll;
  window.renderAll = function () {
    const r = orig.apply(this, arguments);
    renderEveningCard();
    return r;
  };
})();

renderEveningCard();
setInterval(renderEveningCard, 20000);

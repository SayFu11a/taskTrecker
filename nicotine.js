/* Бросаю никотин — этап 1: план, ежедневные события и ритуалы.
   События только добавляются. Счётчики всегда вычисляются из строк сервера;
   никакое состояние здоровья не сохраняется в localStorage/аналитику/логи. */

const NICOTINE_SLOT_ORDER = ["breakfast", "snack", "late_dinner", "lunch", "dinner"];
const NICOTINE_CHRONOLOGICAL_ORDER = ["breakfast", "lunch", "snack", "dinner", "late_dinner"];
const NICOTINE_SLOTS = {
  breakfast: { label: "Завтрак", short: "Завтрак" },
  lunch: { label: "Обед", short: "Обед" },
  snack: { label: "Полдник", short: "Полдник" },
  dinner: { label: "Ужин", short: "Ужин" },
  late_dinner: { label: "Поздний ужин", short: "Поздний ужин" },
};
const NICOTINE_WEEKS = [
  { from: 1, to: 1, active: ["breakfast", "lunch", "snack", "dinner", "late_dinner"], week1: { breakfast: 1, lunch: 2, snack: 1, dinner: 2, late_dinner: 2 }, reuse: 1, title: "5 приёмов · разные порции" },
  { from: 2, to: 2, active: ["breakfast", "lunch", "snack", "dinner", "late_dinner"], reuse: 1, title: "5 приёмов · по 1 штуке" },
  { from: 3, to: 4, active: ["lunch", "snack", "dinner", "late_dinner"], reuse: 1, title: "4 приёма · без завтрака" },
  { from: 5, to: 6, active: ["lunch", "dinner", "late_dinner"], reuse: 1, title: "3 приёма · без полдника" },
  { from: 7, to: 8, active: ["lunch", "dinner"], reuse: 1, title: "2 приёма · обед и ужин" },
  { from: 9, to: 10, active: ["dinner"], reuse: 1, title: "1 приём · ужин" },
  { from: 11, to: 12, active: ["dinner"], reuse: 0, title: "Ужин · без повторов" },
  { from: 13, to: 13, active: [], reuse: 0, title: "План выполнен" },
];
const NICOTINE_EVENT_KINDS = ["dose", "reuse", "ritual_water", "ritual_gum", "ritual_move", "teeth_morning", "teeth_evening"];
const NICOTINE_RITUALS = [
  ["ritual_water", "Прополоскал рот водой"],
  ["ritual_gum", "Жвачка без сахара"],
  ["ritual_move", "Подвигался 5–10 минут"],
];
let nicotineLoadedFor = null;
let nicotinePlan = null;
let nicotineEvents = [];
let nicotineBusy = false;
let nicotineLastDay = "";
let nicotineErrorTimer = null;
let nicotineErrorText = "";

function nicotineGoogleUser() {
  if (typeof session === "undefined" || !session || !session.user) return false;
  const user = session.user;
  const providers = (user.app_metadata && user.app_metadata.providers) || [];
  const provider = user.app_metadata && user.app_metadata.provider;
  const identities = Array.isArray(user.identities) ? user.identities : [];
  return provider === "google" || providers.includes("google") || identities.some((i) => i.provider === "google");
}

function nicotineTodayKey() {
  return typeof todayKey === "function" ? todayKey() : new Date().toLocaleDateString("en-CA");
}

function nicotineEscape(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function nicotineWeek(startDate, dayKey = nicotineTodayKey()) {
  const start = new Date(`${startDate}T00:00:00`);
  const day = new Date(`${dayKey}T00:00:00`);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(day.getTime())) return 1;
  return Math.floor((day - start) / 86400000 / 7) + 1;
}

function nicotineWeekConfig(week) {
  return NICOTINE_WEEKS.find((w) => week >= w.from && week <= w.to) || NICOTINE_WEEKS[NICOTINE_WEEKS.length - 1];
}

function nicotineDoseCount(week, slot) {
  if (week === 1) return NICOTINE_WEEKS[0].week1[slot] || 1;
  return 1;
}

function nicotineEventsForToday() {
  const day = nicotineTodayKey();
  return nicotineEvents.filter((e) => e.day === day);
}

function nicotineCount(slot, kind) {
  return nicotineEventsForToday().filter((e) => e.slot === slot && e.kind === kind).length;
}

function nicotineRoot() {
  return document.getElementById("nicotineRoot");
}

function nicotineTabButton() {
  return document.querySelector('.tab[data-tab="nicotine"]');
}

function renderNicotine() {
  const root = nicotineRoot();
  const tab = nicotineTabButton();
  if (!root || !tab) return;
  const allowed = nicotineGoogleUser();
  tab.hidden = !allowed;
  const panel = document.getElementById("panel-nicotine");
  if (panel) panel.hidden = !allowed;
  if (!allowed) {
    root.innerHTML = `<div class="card nicotine-locked"><h2>Бросаю никотин</h2><p>Раздел доступен только после входа через Google.</p><button class="primary-btn" type="button" data-nicotine-profile>Открыть профиль для входа</button></div>`;
    root.querySelector("[data-nicotine-profile]").addEventListener("click", () => switchTab("profile"));
    return;
  }
  if (!nicotinePlan) {
    root.innerHTML = `<div class="card"><h2>Бросаю никотин</h2><p>Загружаю план и отметки…</p></div>`;
    return;
  }
  const today = nicotineTodayKey();
  const week = nicotineWeek(nicotinePlan.start_date, today);
  const config = nicotineWeekConfig(week);
  const completed = week >= 13;
  const progress = completed ? 100 : week < 1 ? 0 : Math.min(100, (week / 13) * 100);
  const order = NICOTINE_CHRONOLOGICAL_ORDER;
  const active = new Set(config.active);
  const rows = order.map((slot) => {
    const count = nicotineDoseCount(week, slot);
    const doses = nicotineCount(slot, "dose");
    const reuses = nicotineCount(slot, "reuse");
    const reuseLimit = config.reuse;
    if (!active.has(slot)) return `<div class="nicotine-slot is-off"><div><b>${NICOTINE_SLOTS[slot].label}</b><small>не вкидаю</small></div><span class="nicotine-slot-off">—</span></div>`;
    const maxReuses = reuseLimit;
    return `<article class="nicotine-slot"><div class="nicotine-slot-main"><b>${NICOTINE_SLOTS[slot].label}</b><small>${count} ${count === 1 ? "штука" : "штуки"} за приём</small></div><button class="primary-btn nicotine-action" type="button" data-nicotine-event="dose" data-slot="${slot}" data-logged="${doses > 0 ? "true" : "false"}" ${nicotineBusy || doses > 0 ? "disabled" : ""}>${doses ? "Вкинул ✓" : "Вкинул"}</button><div class="nicotine-repeat"><span>Повтор ${reuses}/${maxReuses}</span><button class="ghost-btn nicotine-action" type="button" data-nicotine-event="reuse" data-slot="${slot}" ${nicotineBusy || !doses || reuseLimit === 0 || reuses >= maxReuses ? "disabled" : ""}>Повтор</button></div></article>`;
  }).join("");
  const ritualRows = order.map((slot) => `<section class="nicotine-ritual-slot"><h3>${NICOTINE_SLOTS[slot].label}</h3><div class="nicotine-checks">${NICOTINE_RITUALS.map(([kind, label]) => {
    const checked = nicotineCount(slot, kind) > 0;
    return `<label class="nicotine-check ${checked ? "is-checked" : ""}"><input type="checkbox" data-nicotine-event="${kind}" data-slot="${slot}" ${checked ? "checked" : ""} ${nicotineBusy ? "disabled" : ""}><span>${label}</span></label>`;
  }).join("")}</div></section>`).join("");
  const teeth = [["teeth_morning", "Зубы утром"], ["teeth_evening", "Зубы вечером"]].map(([kind, label]) => {
    const checked = nicotineCount("dinner", kind) > 0;
    return `<label class="nicotine-check ${checked ? "is-checked" : ""}"><input type="checkbox" data-nicotine-event="${kind}" data-slot="dinner" ${checked ? "checked" : ""} ${nicotineBusy ? "disabled" : ""}><span>${label}</span></label>`;
  }).join("");
  const planRows = Array.from({ length: 13 }, (_, i) => {
    const n = i + 1;
    const w = nicotineWeekConfig(n);
    const isCurrent = week === n;
    const dose = n === 1 ? "Завтрак 1 · обед 2 · полдник 1 · ужин 2 · поздний ужин 2" : `${w.active.length} активных · ${w.reuse ? "повтор 1 раз" : "без повтора"}`;
    return `<div class="nicotine-plan-row ${isCurrent ? "is-current" : ""} ${week > n ? "is-past" : ""}"><b>${n}</b><span>${nicotineEscape(w.title)}</span><small>${dose}</small></div>`;
  }).join("");
  root.innerHTML = `
    <header class="nicotine-head"><div><p class="eyebrow">План отказа от никотиновых пакетиков</p><h1>Бросаю никотин</h1></div><label class="nicotine-start">Дата старта <input type="date" id="nicotineStartDate" value="${nicotineEscape(nicotinePlan.start_date)}"></label></header>
    <section class="card nicotine-today"><div class="nicotine-today-title"><div><p class="eyebrow">Сегодня</p><h2>${completed ? "План выполнен" : `Неделя ${Math.max(1, week)} из 13`}</h2></div><button class="ghost-btn nicotine-undo" type="button" data-nicotine-undo ${nicotineBusy || !nicotineEvents.length ? "disabled" : ""}><span class="nicotine-undo-long">Отменить последнее действие</span><span class="nicotine-undo-short">Отменить</span></button></div>
      <div class="nicotine-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><span style="width:${progress}%"></span></div>
      ${week < 1 ? `<p class="nicotine-note">План начнётся ${nicotineEscape(nicotinePlan.start_date)}.</p>` : completed ? `<p class="nicotine-done">План выполнен. Все слоты выключены.</p>` : `<div class="nicotine-slots">${rows}</div>`}
    </section>
    <p id="nicotineSaveError" class="nicotine-save-error" role="alert" ${nicotineErrorText ? "" : "hidden"}>${nicotineEscape(nicotineErrorText)}</p>
    <section class="card"><h2>Ритуал после еды</h2><p class="nicotine-note">Отмечай каждый шаг после соответствующего приёма.</p><div class="nicotine-ritual-grid">${ritualRows}</div><h3 class="nicotine-teeth-title">Зубы</h3><div class="nicotine-checks nicotine-teeth">${teeth}</div></section>
    <section class="card"><h2>План недель</h2><div class="nicotine-plan-list">${planRows}</div></section>`;
  const startInput = document.getElementById("nicotineStartDate");
  startInput.addEventListener("change", () => { if (startInput.value) nicotineSavePlan(startInput.value); });
  root.querySelectorAll("[data-nicotine-event]").forEach((el) => {
    const kind = el.dataset.nicotineEvent;
    if (kind === "dose" || kind === "reuse") el.addEventListener("click", () => nicotineAppend(kind, el.dataset.slot));
    else el.addEventListener("change", () => {
      if (el.checked) nicotineAppend(kind, el.dataset.slot);
      else renderNicotine(); // события не редактируем: отмена только отдельной кнопкой
    });
  });
  root.querySelector("[data-nicotine-undo]").addEventListener("click", nicotineUndoLast);
}

async function nicotineLoad(force = false) {
  if (!nicotineGoogleUser() || typeof sb === "undefined" || !sb || !session) {
    nicotinePlan = null;
    nicotineEvents = [];
    nicotineLoadedFor = null;
    renderNicotine();
    return;
  }
  const uid = session.user.id;
  if (!force && nicotineLoadedFor === uid && nicotineLastDay === nicotineTodayKey()) {
    renderNicotine();
    return;
  }
  try {
    const planResult = await sb.from("nicotine_plan").select("user_id,start_date,slot_order").eq("user_id", uid).maybeSingle();
    if (planResult.error) throw planResult.error;
    if (planResult.data) nicotinePlan = planResult.data;
    else {
      const { data, error } = await sb.from("nicotine_plan").insert({ user_id: uid, start_date: nicotineTodayKey(), slot_order: NICOTINE_SLOT_ORDER }).select("user_id,start_date,slot_order").single();
      if (error && error.code !== "23505") throw error;
      if (data) nicotinePlan = data;
      else {
        const retry = await sb.from("nicotine_plan").select("user_id,start_date,slot_order").eq("user_id", uid).single();
        if (retry.error) throw retry.error;
        nicotinePlan = retry.data;
      }
    }
    const { data, error } = await sb.from("nicotine_events").select("id,day,slot,kind,created_at").eq("user_id", uid).eq("day", nicotineTodayKey()).order("created_at", { ascending: true });
    if (error) throw error;
    nicotineEvents = data || [];
    nicotineLoadedFor = uid;
    nicotineLastDay = nicotineTodayKey();
  } catch {
    nicotineLoadedFor = null;
    nicotineEvents = [];
    const root = nicotineRoot();
    if (root && nicotineGoogleUser()) root.innerHTML = `<div class="card"><h2>Бросаю никотин</h2><p role="alert">Не удалось загрузить данные. Проверь подключение и обнови страницу.</p></div>`;
    return;
  }
  renderNicotine();
}

function nicotineShowSaveError() {
  nicotineErrorText = "Не удалось сохранить, попробуй ещё раз";
  if (nicotineErrorTimer) clearTimeout(nicotineErrorTimer);
  renderNicotine();
  nicotineErrorTimer = setTimeout(() => {
    nicotineErrorText = "";
    const alert = document.getElementById("nicotineSaveError");
    if (alert) alert.hidden = true;
    nicotineErrorTimer = null;
  }, 4000);
}

function nicotineClearSaveError() {
  nicotineErrorText = "";
  if (nicotineErrorTimer) clearTimeout(nicotineErrorTimer);
  nicotineErrorTimer = null;
}

async function nicotineSavePlan(startDate) {
  if (!nicotineGoogleUser() || !sb || !session) return;
  const { data, error } = await sb.from("nicotine_plan").upsert({ user_id: session.user.id, start_date: startDate, slot_order: nicotinePlan.slot_order || NICOTINE_SLOT_ORDER }, { onConflict: "user_id" }).select("user_id,start_date,slot_order").single();
  if (error) {
    nicotineShowSaveError();
    return;
  }
  nicotineClearSaveError();
  nicotinePlan = data;
  renderNicotine();
}

async function nicotineAppend(kind, slot) {
  if (nicotineBusy || !nicotineGoogleUser() || !NICOTINE_EVENT_KINDS.includes(kind) || !Object.hasOwn(NICOTINE_SLOTS, slot)) return;
  nicotineBusy = true;
  renderNicotine();
  const { error } = await sb.from("nicotine_events").insert({ user_id: session.user.id, day: nicotineTodayKey(), slot, kind });
  nicotineBusy = false;
  if (error && error.code !== "23505") nicotineShowSaveError();
  else nicotineClearSaveError();
  await nicotineLoad(true);
}

async function nicotineUndoLast() {
  if (nicotineBusy || !nicotineGoogleUser() || !sb) return;
  nicotineBusy = true;
  const root = nicotineRoot();
  if (root) root.querySelectorAll("button,input").forEach((el) => { el.disabled = true; });
  const { data, error } = await sb.from("nicotine_events").select("id").eq("user_id", session.user.id).eq("day", nicotineTodayKey()).order("created_at", { ascending: false }).limit(1).maybeSingle();
  let saveError = error;
  if (!saveError && data) {
    const result = await sb.from("nicotine_events").delete().eq("user_id", session.user.id).eq("id", data.id);
    saveError = result.error;
  }
  nicotineBusy = false;
  if (saveError) nicotineShowSaveError();
  else nicotineClearSaveError();
  await nicotineLoad(true);
}

function nicotineAuthChanged() {
  nicotinePlan = null;
  nicotineEvents = [];
  nicotineLoadedFor = null;
  nicotineLastDay = "";
  renderNicotine();
  if (nicotineGoogleUser()) nicotineLoad(true);
  else if (document.getElementById("panel-nicotine")?.classList.contains("active") && typeof switchTab === "function") switchTab("profile");
}

function initNicotine() {
  renderNicotine();
  nicotineAuthChanged();
  window.addEventListener("focus", () => { if (nicotineGoogleUser()) nicotineLoad(true); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && nicotineGoogleUser()) nicotineLoad(true); });
}

initNicotine();

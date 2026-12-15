/* Синхронизация с Supabase: аккаунт через Google, данные на сервере.
   Пока ключи не вписаны — модуль молча выключен, сайт работает локально.
   Никакая ошибка сети не должна ломать трекер: всё в try/catch. */

const SUPABASE_URL = "https://dzgututxrglgvcvduqqx.supabase.co"; // например https://xxxxxxxx.supabase.co
const SUPABASE_ANON_KEY = "sb_publishable_iYTOoi7jGnBydA4yfbdivA_IWUs-PDb"; // anon public key из настроек проекта

const SYNC_PENDING_KEY = "vp-tracker-pending";

/* Production остаётся основным URL. Для Vercel Preview используем тот же
   origin, где начат вход; wildcard для этого домена добавлен в Supabase
   Authentication → URL Configuration → Redirect URLs. */
const APP_URL = "https://profession-tracker.vercel.app/";

function oauthRedirectUrl() {
  const host = window.location.hostname;
  const previewHost = host.endsWith(".vercel.app") && host !== "profession-tracker.vercel.app";
  return previewHost ? window.location.origin + window.location.pathname : APP_URL;
}

let sb = null; // клиент
let session = null;

/* Мостик для тестов: снаружи нельзя присвоить лексическую `let`-переменную
   из другого скрипта (window.sb — это другое). Функция живёт в этой же
   области и пишет ровно в те переменные, которые читает весь модуль. */
function __setSync(client, sess) {
  sb = client;
  session = sess;
}
let syncBusy = false;
let pushTimer = null;
let lastAuthError = null; // ошибка возврата после входа — показывается на экране аккаунта
let authPending = false; // SDK ещё грузится — чтобы блок не был пустым

/* ─────────── один вход для всех сигналов «пора синхронизироваться» ───────────
   Фокус, возврат во вкладку, online, SIGNED_IN и realtime раньше дёргали
   синхронизацию каждый сам по себе: за 6 секунд возврата набегало 6 запросов
   статуса таймера, а realtime переподключался дважды. Теперь все сигналы
   идут через requestSync(): не чаще одного запуска за SYNC_MIN_GAP мс,
   лишние вызовы схлопываются в один отложенный. */
const SYNC_MIN_GAP = 10000; // 10 секунд между запусками
/* Полная сверка дней — самый дорогой проход (select всех дней + settings).
   Сигналов «пора свериться» много, и они повторяются, поэтому сам проход
   тоже не чаще раза в минуту; экстренные случаи идут с force. */
const SYNC_MIN_FULL_GAP = 60000;
/* Сверка тянет за собой ещё сверку таймера, а та — ещё одну: без общей
   шины получалось 4–6 timer_status на одно «вернулся во вкладку».
   Счётчик в окне 10 с схлопывает всё это в один проход. */
const STATUS_MIN_GAP = 10000;
let statusLastAt = 0;
function syncTimerThrottled() {
  const now = Date.now();
  if (now - statusLastAt < STATUS_MIN_GAP) return false;
  statusLastAt = now;
  return true;
}
let syncLastRunAt = 0;
let syncQueuedTimer = null;
let syncQueuedAt = 0;
let syncLastSessionId = null; // чтобы SIGNED_IN на ту же сессию не стартовал заново

function syncCooldownLeft() {
  return Math.max(0, SYNC_MIN_GAP - (Date.now() - syncLastRunAt));
}

/* why — только для отладки в консоли, на поведение не влияет. */
let pullLastAt = 0;

function requestSync(why, { force = false } = {}) {
  if (!sb || !session) return;
  if (typeof syncBusy !== "undefined" && syncBusy) return;
  /* проход был меньше минуты назад и его не просят срочно — не повторяем */
  if (!force && pullLastAt && Date.now() - pullLastAt < SYNC_MIN_FULL_GAP) return;

  const left = force ? 0 : syncCooldownLeft();
  if (!left) {
    if (syncQueuedTimer) {
      clearTimeout(syncQueuedTimer);
      syncQueuedTimer = null;
    }
    syncLastRunAt = Date.now();
    if (typeof console !== "undefined") console.debug && console.debug("[sync]", why);
    pullLastAt = Date.now();
    pullThenPush();
    return;
  }
  /* уже запланировано раньше — второй таймер не заводим */
  if (syncQueuedTimer) return;
  syncQueuedAt = Date.now();
  syncQueuedTimer = setTimeout(() => {
    syncQueuedTimer = null;
    requestSync(why + ":догон", { force: true });
  }, left + 50);
}

function syncConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
}

/* ─────────── загрузка SDK ─────────── */

async function initSync() {
  if (!syncConfigured()) {
    renderAccount();
    return;
  }

  authPending = true;
  renderAccount(); // сразу показываем «подключаю», а не пустую плашку
  let clientCreated = false;

  try {
    /* SDK грузим динамически: без настроенного Supabase лишних запросов нет.
       Таймаут обязателен: если CDN заблокирован блокировщиком, промис
       может висеть вечно, и экран аккаунта останется пустым. */
    const mod = await Promise.race([
      import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm"),
      new Promise((_, reject) => setTimeout(() => reject(new Error("SDK не загрузился за 10 секунд")), 10000)),
    ]);
    sb = mod.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
    clientCreated = true;

    /* Подписку ставим ДО обмена кода: иначе SIGNED_IN от обмена
       пройдёт мимо обработчика и синхронизация не запустится. */
    sb.auth.onAuthStateChange((event, newSession) => {
      session = newSession;
      renderAccount();
      if (typeof nicotineAuthChanged === "function") nicotineAuthChanged();
      if (typeof renderPushBox === "function") renderPushBox();
      if (event === "SIGNED_IN") {
        /* Supabase присылает SIGNED_IN и при каждом возврате во вкладку,
           и при обновлении токена. Если человек тот же — синхронизация уже
           идёт или только что прошла, второй раз не нужно. */
        const uid = newSession && newSession.user ? newSession.user.id : null;
        const sameSession = uid && uid === syncLastSessionId;
        syncLastSessionId = uid;
        if (!sameSession) requestSync("signed-in", { force: true });
      }
      if (event === "SIGNED_OUT") {
        syncLastSessionId = null;
        syncLastRunAt = 0;
      }
    });

    await reportOauthError();

    /* Если в адресе остался code — довершаем вход сами: автообмен
       мог сорваться, а повторный запрос со свежим состоянием проходит. */
    await exchangeCodeManually();

    const { data } = await sb.auth.getSession();
    session = data.session || null;

    if (session) {
      await pullThenPush();
      /* окно 10 с — внутри timerSyncFromServer: каждый сигнал раньше
         приносил свой timer_status */
      if (typeof timerSyncFromServer === "function") await timerSyncFromServer();
    }
    else if (hasLocalData()) await maybeOfferMigration();
  } catch (e) {
    console.warn("Синхронизация недоступна", e);
    /* Обнуляем только НЕудавшуюся попытку. Если клиент уже создан, а
       сорвалось что-то после (обмен кода, первый проход), обнулять его
       нельзя: серверный таймер и намаз молча уходят в локальный режим до
       перезагрузки — то есть «синхронизация недоступна» на живой связи. */
    if (!clientCreated) sb = null;
  } finally {
    authPending = false;
    renderAccount();
    if (typeof renderPushBox === "function") renderPushBox();
  }
}

/* ─────────── вход / выход ─────────── */

async function signInWithGoogle() {
  if (!sb) {
    toast("Ключи не загрузились. Обнови страницу — если не помогло, проверь sync.js.");
    return;
  }

  /* Vercel Preview должен вернуться в тот же deployment, а production —
     на основной домен из APP_URL. */
  const redirectTo = oauthRedirectUrl();

  const { error } = await sb.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo, skipBrowserRedirect: false },
  });

  if (error) {
    console.warn("Вход не удался", error);
    toast("Не получилось войти: " + error.message);
  }
}

async function signOut() {
  if (!sb) return;
  await sb.auth.signOut();
  session = null;
  renderAccount();
  if (typeof renderPushBox === "function") renderPushBox();
  toast("Вышел из аккаунта. Данные остались на этом устройстве.");
}

/* ─────────── чтение / запись ─────────── */

function hasLocalData() {
  const h = state.hours || {};
  return Object.keys(h).length > 0 || (state.leetcode || []).length > 0;
}

/* Разложить состояние на строки dto для таблиц.
   В поле hours уходит { блок: { min, timer: { startedAt } } } — записанные
   минуты и, если таймер идёт, время его запуска. Тогда таймер переживает
   перезагрузку и виден на других устройствах. */
/* Отправляем только изменённые дни. Раньше на сервер уходили ВСЕ дни при
   каждой отправке, и триггер days_touch переписывал updated_at у всех строк —
   по этой отметке потом не понять, что реально менялось. now=false (по
   умолчанию) — забираем список грязных дат и очищаем его; now=true —
   отдаём вообще все дни (нужно для разовой миграции/первой загрузки). */
function stateToRows(userId, { all = false } = {}) {
  const meta = state.meta || {};
  const dates = Object.keys(state.hours || {}).filter((d) => {
    const day = state.hours[d] || {};
    return Object.keys(day).length > 0;
  });
  const dirty = typeof takeDirtyDates === "function" ? takeDirtyDates() : null;
  const picked = all || !dirty ? dates : dates.filter((d) => dirty.has(d));

  return picked.map((date) => ({
    user_id: userId,
    date,
    hours: normalizeDayForDb(state.hours[date], (state.minAt || {})[date]),
    mode: (state.modes || {})[date] || null,
    updated_at: new Date(meta[date] || Date.now()).toISOString(),
  }));
}

/* Число минут → { min } — один формат в базе, чтобы слияние было предсказуемым. */
function normalizeDayForDb(day, minAtFallback) {
  const out = {};
  Object.keys(day || {}).forEach((id) => {
    const rec = day[id];
    if (typeof rec === "number") {
      if (rec > 0) out[id] = { min: rec };
      return;
    }
    if (!rec) return;
    const min = Number(rec.min) || 0;
    const startedAt = rec.timer && rec.timer.startedAt;
    /* Ноль минут — это тоже правка («удалил часы»): её нельзя выбрасывать,
       иначе удаление не доедет до сервера и вернётся с другого устройства.
       Если отметки нет в самой записи, берём её из state.minAt: иначе при
       остановке таймера запись оставалась без minAt, и слияние не знало,
       чья правка новее. */
    const minAt = Number(rec.minAt) || Number((minAtFallback || {})[id]) || 0;
    if (!min && !startedAt && !minAt && !rec.stoppedAt) return;
    /* Ноль минут без отметки и с идущим серверным таймером — это «ещё не
       пришли минуты с сервера», а не правка. Отправили бы min: 0 и затёрли
       записанное. Ждём ответа timer_stop, он и принесёт минуты и minAt. */
    if (!min && !minAt && startedAt && rec.timer && rec.timer.byServer) return;
    out[id] = { min };
    /* Серверный таймер не отправляем: он уже на сервере, а локальная копия
       минус минуты после стопа (min: 0) затёрла бы записанное. */
    if (startedAt && !(rec.timer && rec.timer.byServer)) {
      out[id].timer = { startedAt };
    }
    /* когда меняли минуты — по этому полю договариваются устройства */
    if (minAt) out[id].minAt = minAt;
    if (rec.stoppedAt) out[id].stoppedAt = rec.stoppedAt;
  });
  return out;
}

/* Слить день с сервера с локальным ПО БЛОКАМ, а не целиком:
   если на телефоне отмечали LeetCode, а на ПК — Ulbi, оба сохранятся. */
/* Слияние тренировок.
   Формат: { "<неделя>": { mon: true, wed: false, fri: true, updatedAt: ISO } }.
   Правило простое: у недели есть updatedAt — чья запись новее, та и права
   целиком (поэтому снятая галочка не «воскресает» с другого устройства).
   Записи без updatedAt (старые данные) объединяем: отметка остаётся,
   если она есть хотя бы с одной стороны. */
function mergeGym(localGym, remoteGym) {
  const out = {};
  const weeks = new Set([...Object.keys(localGym || {}), ...Object.keys(remoteGym || {})]);
  weeks.forEach((week) => {
    const a = (localGym || {})[week] || {};
    const b = (remoteGym || {})[week] || {};
    const ta = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
    const tb = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;

    if (ta || tb) {
      const winner = tb > ta ? b : a;
      const merged = { ...winner };
      if (winner.updatedAt) merged.updatedAt = winner.updatedAt;
      out[week] = merged;
      return;
    }

    const days = new Set([...Object.keys(a), ...Object.keys(b)]);
    const merged = {};
    days.forEach((day) => {
      merged[day] = !!(a[day] || b[day]);
    });
    out[week] = merged;
  });
  return out;
}

/* Метки «старт дня» сливаются по каждой дате отдельно: побеждает РАННЯЯ.
   Ранняя метка — это больше XP, поэтому «кто позже записал» тут не решает.
   localWon = true, когда локальная метка раньше серверной или сервер этой
   даты не знает: тогда сервер надо дослать, иначе правка не уедет.
   Старые даты из обеих сторон остаются — ничего не теряем. */
function mergeDayStartAt(local, remote) {
  const a = local && typeof local === "object" ? local : {};
  const b = remote && typeof remote === "object" ? remote : {};
  const merged = {};
  let localWon = false;

  const time = (v) => {
    const t = typeof v === "string" ? new Date(v).getTime() : NaN;
    return Number.isFinite(t) ? t : null;
  };

  Object.keys(a).forEach((date) => {
    const ta = time(a[date]);
    const tb = time(b[date]);
    if (ta === null) return; // мусор в локальной метке не отправляем и не теряем сервер
    if (tb === null || ta <= tb) {
      merged[date] = a[date];
      if (tb === null || ta < tb) localWon = true;
    } else {
      merged[date] = b[date];
    }
  });

  Object.keys(b).forEach((date) => {
    if (merged[date]) return;
    const tb = time(b[date]);
    if (tb === null) return;
    merged[date] = b[date];
  });

  return { merged, localWon };
}

/* Награды из сундука. Три правила, по одному на каждую часть:
   1) items — берётся у версии с более поздним itemsAt (кто позже правил
      список, тот и прав): иначе правка на телефоне откатилась бы с ПК;
   2) opened — по каждой дате побеждает запись с более ранним at
      (награда уже выпала, «переоткрыть» день нельзя);
   3) used — «использована» хоть на одном устройстве, значит использована
      (local || remote): нажатие на телефоне не должно оживать на ПК.
   Старые открытия ни одна сторона не теряет. */
function mergeRewards(local, remote) {
  const a = local && typeof local === "object" ? local : {};
  const b = remote && typeof remote === "object" ? remote : {};
  let localWon = false;

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const time = (v) => {
    const t = typeof v === "string" ? new Date(v).getTime() : NaN;
    return Number.isFinite(t) ? t : null;
  };

  /* ── items: побеждает более поздний itemsAt ── */
  const itemsA = Array.isArray(a.items) ? a.items : [];
  const itemsB = Array.isArray(b.items) ? b.items : [];
  const atA = num(a.itemsAt);
  const atB = num(b.itemsAt);
  let items;
  let itemsAt;
  if (atA > atB) {
    items = itemsA;
    itemsAt = atA;
    localWon = true;
  } else if (atB > atA) {
    items = itemsB;
    itemsAt = atB;
  } else {
    /* одна и та же минута правки: сравниваем состав, чтобы не мигало */
    const same = JSON.stringify(itemsA) === JSON.stringify(itemsB);
    items = same || itemsA.length >= itemsB.length ? itemsA : itemsB;
    itemsAt = atA;
    if (!same && itemsA.length > itemsB.length) localWon = true;
  }

  /* ── opened: по каждой дате — более ранний at, used = local || remote ── */
  const openA = a.opened && typeof a.opened === "object" ? a.opened : {};
  const openB = b.opened && typeof b.opened === "object" ? b.opened : {};
  const opened = {};
  [...new Set([...Object.keys(openA), ...Object.keys(openB)])].forEach((date) => {
    const ra = openA[date];
    const rb = openB[date];
    const ta = ra ? time(ra.at) : null;
    const tb = rb ? time(rb.at) : null;

    if (!ra && !rb) return;
    if (ra && !rb) {
      opened[date] = { ...ra };
      localWon = true;
      return;
    }
    if (rb && !ra) {
      opened[date] = { ...rb };
      return;
    }
    /* Обе стороны знают день. Раньше выпавшая награда — настоящая:
       её нельзя заменить более поздним «переоткрытием». */
    let winner = rb;
    let loser = ra;
    if (ta !== null && (tb === null || ta < tb)) {
      winner = ra;
      loser = rb;
      localWon = true;
    } else if (ta !== null && tb !== null && ta === tb) {
      /* одинаковое время: берём локальную запись как есть */
      winner = ra;
      loser = rb;
    }
    const used = Boolean(winner.used || loser.used);
    opened[date] = { ...winner };
    if (used) opened[date].used = true;
    else delete opened[date].used;
    /* «использовано» пришло с другой стороны — её состояние тоже надо дослать */
    if (used && !winner.used) localWon = true;
  });

  return { merged: { items, itemsAt, opened }, localWon };
}

/* План на завтра. Правила на каждую дату:
   • at — более ранний (по нему считается бонус; «переписать позже» не должно
     отнимать уже заработанное);
   • text и block — у записи с более поздним editedAt (последняя правка
     побеждает, иначе на телефоне остался бы старый текст).
   localWon = true, когда победил локальный вариант: тогда план надо дослать. */
function mergeDayPlan(local, remote) {
  const a = local && typeof local === "object" ? local : {};
  const b = remote && typeof remote === "object" ? remote : {};
  const merged = {};
  let localWon = false;

  const time = (v) => {
    const t = typeof v === "string" ? new Date(v).getTime() : NaN;
    return Number.isFinite(t) ? t : null;
  };

  [...new Set([...Object.keys(a), ...Object.keys(b)])].forEach((date) => {
    const ra = a[date];
    const rb = b[date];
    if (!ra && !rb) return;
    if (ra && !rb) {
      merged[date] = { ...ra };
      localWon = true;
      return;
    }
    if (rb && !ra) {
      merged[date] = { ...rb };
      return;
    }

    const atA = time(ra.at);
    const atB = time(rb.at);
    const edA = time(ra.editedAt);
    const edB = time(rb.editedAt);

    /* at — ранний; при равенстве или отсутствии берём локальный. */
    let at = ra.at;
    if (atA === null) at = rb.at;
    else if (atB !== null && atB < atA) at = rb.at;
    else if (atA && atB !== null && atA === atB) at = ra.at;

    /* text и block — у записи с более поздним editedAt. */
    let winner = ra;
    let loser = rb;
    if (edA === null || (edB !== null && edB > edA)) {
      winner = rb;
      loser = ra;
    } else if (edA !== null && edB !== null && edA === edB) {
      winner = ra;
      loser = rb;
    }

    const out = {
      text: winner.text || loser.text || "",
      block: winner.block || loser.block || "",
      at,
      editedAt: winner.editedAt || loser.editedAt || at,
    };
    merged[date] = out;

    /* Победил локальный editedAt или локальный at — нужно дослать. */
    const localText = winner === ra;
    const localAt = out.at === ra.at;
    if ((localText && edA !== null && (edB === null || edA > edB)) || (localAt && atA !== null && (atB === null || atA < atB))) {
      localWon = true;
    }
  });

  return { merged, localWon };
}

function mergeDay(localDay, remoteDay, localAt, remoteAt) {
  const out = {};
  const local = localDay || {};
  const remote = remoteDay || {};
  const ids = new Set([...Object.keys(local), ...Object.keys(remote)]);

  ids.forEach((id) => {
    const a = local[id]; // локальный
    const b = remote[id]; // серверный
    const aMin = typeof a === "number" ? a : (a && Number(a.min)) || 0;
    const bMin = typeof b === "number" ? b : (b && Number(b.min)) || 0;

    /* Минуты: побеждает ПОСЛЕДНЯЯ правка, а не большее число.
       Раньше стояло Math.max, и удаление («−» или «своё: -120») не могло
       доехать до сервера: телефон отдавал старое большее число, оно
       возвращалось, и стёртые часы появлялись снова при каждой синхронизации.
       Отметки нет только у старых записей — для них оставляем max. */
    const aAt = Number(a && a.minAt) || Number((localAt || {})[id]) || 0;
    const bAt = Number(b && b.minAt) || Number((remoteAt || {})[id]) || 0;
    let min;
    if (aAt && bAt && aAt !== bAt) min = aAt > bAt ? aMin : bMin;
    else min = aAt || bAt ? (aAt >= bAt ? aMin : bMin) : Math.max(aMin, bMin);
    const minAt = Math.max(aAt, bAt) || 0;
    const aTimer = a && a.timer && a.timer.startedAt;
    const bTimer = b && b.timer && b.timer.startedAt;
    /* если таймер идёт на двух устройствах — берём тот, что раньше начался */
    const timers = [aTimer, bTimer].filter(Boolean).map((x) => new Date(x).getTime()).filter(Number.isFinite);
    const startedAt = timers.length ? Math.min(...timers) : null;
    const byServer = Boolean((a && a.timer && a.timer.byServer) || (b && b.timer && b.timer.byServer));

    /* Остановка — это тоже событие со своим временем. Если таймер погасили
       позже, чем он был запущен на другом устройстве, гасим его везде:
       иначе «остановил — а он возобновился» на соседней вкладке. */
    const stops = [a && a.stoppedAt, b && b.stoppedAt]
      .filter(Boolean).map((x) => new Date(x).getTime()).filter(Number.isFinite);
    const stoppedAt = stops.length ? Math.max(...stops) : null;
    const isOff = stoppedAt && (!startedAt || stoppedAt >= startedAt);

    if (!min && !startedAt && !stoppedAt && !minAt) return;
    if (isOff) out[id] = { min, stoppedAt: new Date(stoppedAt).toISOString() };
    else if (startedAt) {
      out[id] = { min, timer: { startedAt: new Date(startedAt).toISOString() } };
      if (byServer) out[id].timer.byServer = true;
    } else out[id] = { min };
    if (minAt) out[id].minAt = minAt;
  });

  return out;
}

/* Собрать состояние из строк сервера, слив с локальным. */
function mergeRowsIntoState(rows) {
  state.modes = state.modes || {};
  state.meta = state.meta || {};
  state.hours = state.hours || {};

  /* Если слияние оставило локальное значение (например, стоп с другого
     устройства ещё не уехал), день надо отправить обратно — но только
     такой день, а не все пришедшие: иначе пуш раздувался до всего списка. */
  const localWins = new Set();

  rows.forEach((row) => {
    const remoteTs = new Date(row.updated_at).getTime() || 0;
    const localTs = state.meta[row.date] || 0;

    if (row.mode) state.modes[row.date] = row.mode;

    /* Часы — единственный источник. Старые строки (до перехода на минуты)
       содержат только blocks с уровнями: переводим их в минуты. */
    let remoteHours = row.hours;
    if ((!remoteHours || !Object.keys(remoteHours).length) && row.blocks && typeof hoursFromLegacyLevels === "function") {
      remoteHours = hoursFromLegacyLevels(row.blocks);
    }

    /* отметки правок передаём отдельно: сервер держит их в hours[*].minAt,
       а старые записи — вне «hours», тогда сработает max */
    const merged = mergeDay(state.hours[row.date], remoteHours, (state.minAt || {})[row.date], null);
    if (Object.keys(merged).length) {
      state.hours[row.date] = merged;
      /* поднимаем отметки в state.minAt — по ним решается, чья правка свежее */
      if (!state.minAt) state.minAt = {};
      const dayAt = state.minAt[row.date] || (state.minAt[row.date] = {});
      Object.keys(merged).forEach((id) => {
        const at = Number(merged[id] && merged[id].minAt) || 0;
        if (at > (Number(dayAt[id]) || 0)) dayAt[id] = at;
      });
      if (!Object.keys(dayAt).length) delete state.minAt[row.date];

      const remoteNorm = remoteHours || {};
      Object.keys(merged).forEach((id) => {
        const mine = Number(merged[id] && merged[id].min) || 0;
        const srvRec = remoteNorm[id];
        if (srvRec === undefined) return; // блока нет на сервере — это пусто, не расхождение
        const srvMin = typeof srvRec === "number" ? srvRec : Number(srvRec && srvRec.min) || 0;
        if (mine !== srvMin) localWins.add(row.date);
      });
    }

    /* meta двигаем только если сервер реально новее — иначе локальная
       правка перетрёт следующую отправку своим «старым» временем */
    if (remoteTs > localTs) state.meta[row.date] = remoteTs;
  });

  if (localWins.size && typeof markDayDirty === "function") {
    localWins.forEach((d) => markDayDirty(d));
  }
}

async function pullThenPush() {
  if (!sb || !session) return;
  if (syncBusy) return;
  syncBusy = true;
  pullLastAt = Date.now();

  let ok = false;
  try {
    const { data, error } = await sb
      .from("days")
      .select("date,blocks,hours,mode,updated_at")
      .eq("user_id", session.user.id);

    if (error) throw error;

    if (data && data.length) {
      mergeRowsIntoState(data);
      saveLocalOnly();
      renderAll();
    }

    await pushAll();
    await pullSettings();
    /* Таймер — серверный: именно он решает, идёт он или уже погашен */
    /* окно 10 с — внутри timerSyncFromServer: каждый сигнал раньше
       приносил свой timer_status */
    if (typeof timerSyncFromServer === "function") await timerSyncFromServer();
    if (session && session.user) syncLastSessionId = session.user.id;
    toast("Синхронизировано");
    ok = true;
  } catch (e) {
    console.warn("Не удалось синхронизировать", e);
    toast("Нет связи с сервером — работаем локально.");
  } finally {
    syncBusy = false;
    /* Проход сорвался (нет сети) — окно «не чаще раза в минуту» снимаем:
       иначе вернувшаяся сеть упрётся в него, и правки будут ждать. */
    if (!ok) pullLastAt = 0;
  }
}

async function pushAll({ all = false } = {}) {
  if (!sb || !session) return;
  /* Идёт timer_stop: локальные минуты ещё не пришли, а серверный таймер
     уже не наш. Отправили бы min: 0 с идущим таймером и затёрли запись.
     Отложим — writeMinutes после ответа сам вызовет syncSoon(). */
  if (typeof srvStopInFlight !== "undefined" && srvStopInFlight) return;

  /* Если таймер только что остановила база, она уже записала минуты в день.
     Пуш со старым (меньшим) числом затёр бы их — поэтому сначала забираем
     день с сервера, потом отправляем. */
  if (typeof timerSyncFromServer === "function" && typeof srvTimer === "object") {
    try {
      await timerSyncFromServer();
    } catch {
      /* не критично: ниже отправим то, что есть */
    }
  }

  /* Только изменённые дни. Пустую отправку не делаем: раньше каждый клик
     отправлял все дни, триггер days_touch переписывал updated_at у всех строк,
     и по отметке нельзя было понять, что реально менялось.
     Исключение — all: разовая выгрузка всех дней при входе/миграции. */
  const rows = stateToRows(session.user.id, { all });
  if (!rows.length) return;
  /* версии «кто правил день» на момент сборки строк: без них ответ сервера
     снимал бы отметку и с дня, который успели изменить, пока запрос летел */
  const sentVersions = typeof dirtyDaysVersion === "function" ? dirtyDaysVersion() : null;

  const { error } = await sb.from("days").upsert(rows, { onConflict: "user_id,date" });
  if (error) {
    /* не ушло — дни снова считаются изменёнными, иначе правка потеряется */
    if (typeof markDayDirty === "function") rows.forEach((r) => markDayDirty(r.date));
    throw error;
  }
  if (typeof clearDirtyDays === "function") clearDirtyDays(rows.map((r) => r.date), sentVersions);
}

/* Жизнь: дата рождения, эпохи и вехи. Три независимые части, каждая со
   своим at — правка эпох не должна перебивать более свежую дату рождения
   с другого устройства, и наоборот. Побеждает более позднее at своей части;
   при равенстве и при отсутствии серверной части — наша (иначе каждый pull
   перетирал бы локальную правку серверной копией).
   localWon = true, если хоть одна часть осталась за нами: тогда её надо
   дослать. Старые данные без epochs и marks считаются пустыми списками. */
function mergeLife(local, remote) {
  const a = local && typeof local === "object" ? local : {};
  const b = remote && typeof remote === "object" ? remote : {};

  const time = (v) => {
    const t = Number(v);
    return Number.isFinite(t) && t > 0 ? t : 0;
  };
  const birth = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");

  /* Список: валидные записи с уникальными id. Сервер мог отдать мусор. */
  const list = (v, check) => (Array.isArray(v) ? v.filter((it) => it && typeof it === "object" && check(it)) : []);
  const epochOk = (e) => typeof e.id === "string" && typeof e.name === "string" && typeof e.start === "string" && /^\d{4}-\d{2}-\d{2}$/.test(e.start);
  const markOk = (m) => typeof m.id === "string" && typeof m.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(m.date);

  const partIn = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

  let localWon = false;

  /* ── дата рождения ── */
  const atA = time(a.at);
  const atB = time(b.at);
  const hasA = Boolean(birth(a.birth));
  const hasB = Boolean(birth(b.birth));
  let birthRec;
  if (hasA && !hasB) {
    birthRec = { birth: birth(a.birth), at: atA };
    localWon = true;
  } else if (hasB && !hasA) {
    birthRec = { birth: birth(b.birth), at: atB };
  } else if (!hasA && !hasB) {
    birthRec = { birth: "", at: Math.max(atA, atB) };
  } else if (atB > atA) {
    birthRec = { birth: birth(b.birth), at: atB };
  } else {
    birthRec = { birth: birth(a.birth), at: atA };
    localWon = true;
  }

  /* ── списки: эпохи и вехи — по тому же правилу, но со своим at ── */
  const mergePart = (name, check) => {
    const pa = partIn(a[name]);
    const pb = partIn(b[name]);
    const ta = time(pa.at);
    const tb = time(pb.at);
    const ia = list(pa.items, check);
    const ib = list(pb.items, check);

    /* at нет ни там ни там — списки сливаем по id, иначе потеряем записи,
       добавленные до появления этой версии. */
    if (!ta && !tb) {
      const seen = new Set();
      const items = [];
      [...ia, ...ib].forEach((it) => {
        if (seen.has(it.id)) return;
        seen.add(it.id);
        items.push(it);
      });
      if (items.length && ia.length) localWon = true;
      return { items, at: 0 };
    }

    if (tb > ta) return { items: ib, at: tb };
    if (ta > tb) {
      if (ia.length || ib.length) localWon = true;
      return { items: ia, at: ta };
    }
    /* Равное время: наша версия, но записи сервера, которых у нас нет,
       не выбрасываем — они могли прийти с другого устройства. */
    const seen = new Set(ia.map((it) => it.id));
    const extra = ib.filter((it) => !seen.has(it.id));
    const items = [...ia, ...extra];
    if (extra.length || ia.length || ib.length) localWon = true;
    return { items, at: ta };
  };

  const epochs = mergePart("epochs", epochOk);
  const marks = mergePart("marks", markOk);

  /* ── горизонт жизни ──
     Своё поле и своя метка времени (yearsAt): «74 года» и «дата рождения» —
     разные решения, и правка одного не должна перебивать свежее другое.
     Диапазон тот же, что у поля в карточке; мусор за горизонт не считаем. */
  const horizon = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && Number.isInteger(n) && n >= 60 && n <= 100 ? n : 0;
  };
  const yaA = time(a.yearsAt);
  const yb = time(b.yearsAt);
  const hA = horizon(a.years);
  const hB = horizon(b.years);
  let horizonRec;
  if (hA && !hB) {
    horizonRec = { years: hA, yearsAt: yaA };
    localWon = true;
  } else if (hB && !hA) {
    horizonRec = { years: hB, yearsAt: yb };
  } else if (!hA && !hB) {
    horizonRec = { yearsAt: Math.max(yaA, yb) };
  } else if (yb > yaA) {
    horizonRec = { years: hB, yearsAt: yb };
  } else {
    horizonRec = { years: hA, yearsAt: yaA };
    localWon = true;
  }

  return { merged: { ...birthRec, ...horizonRec, epochs, marks }, localWon };
}

/* Настройки — отдельная строка. Отправляем, только если они реально
   менялись с прошлой удачной отправки: раньше каждый проход сверки слал
   settings.upsert с тем же содержимым, и триггер двигал updated_at. */
const SETTINGS_PUSH_KEY = "vp-tracker-settings-pushed-v1";
let settingsPushedSnapshot = null;

function settingsSnapshot() {
  return JSON.stringify({
    week: state.week,
    schedule_view: state.scheduleView,
    achievements: state.achievements || {},
    leetcode: state.leetcode || [],
    namaz_on: state.namazOn !== false,
    gym: state.gym || {},
    day_start_at: state.dayStartAt || {},
    rewards: state.rewards || {},
    day_plan: state.dayPlan || {},
    life: state.life || {},
  });
}

function settingsPushedBefore() {
  if (settingsPushedSnapshot === null) {
    try {
      settingsPushedSnapshot = localStorage.getItem(SETTINGS_PUSH_KEY) || "";
    } catch {
      settingsPushedSnapshot = "";
    }
  }
  return settingsPushedSnapshot === settingsSnapshot();
}

function noteSettingsPushed() {
  settingsPushedSnapshot = settingsSnapshot();
  try {
    localStorage.setItem(SETTINGS_PUSH_KEY, settingsPushedSnapshot);
  } catch {
    /* ignore */
  }
}

/* Сервер не знает колонку day_start_at: PostgREST отвечает PGRST204
   («Could not find the ... column») или ругается текстом на schema cache.
   Тогда отправляем настройки без неё — остальное должно доехать. */
function isMissingDayStartColumn(error) {
  return isMissingColumn(error, "day_start_at");
}

/* Сервер не знает колонку (нет миграции): PostgREST отвечает PGRST204 или
   ругается текстом на schema cache. Возвращаем имя колонки, чтобы повтор
   отправил настройки без неё, — из-за одной новой колонки остальные
   настройки ломаться не должны. */
function isMissingColumn(error, column) {
  if (!error) return false;
  const code = String(error.code || "");
  const text = String(error.message || "") + " " + String(error.details || "") + " " + String(error.hint || "");
  const named = new RegExp(column, "i").test(text) && /column|schema cache|does not exist|не существует/i.test(text);
  if (code === "PGRST204") return named || !column;
  return named;
}

/* Строка настроек для upsert. Исключаем колонки, которых нет в базе,
   чтобы старая база не мешала сохранять всё остальное. */
function settingsRow(userId, skip = []) {
  const row = {
    user_id: userId,
    week: state.week,
    schedule_view: state.scheduleView,
    achievements: state.achievements || {},
    leetcode: state.leetcode || [],
    namaz: state.namaz || {},
    namaz_on: state.namazOn !== false,
    /* Тренировки жили только в localStorage — на телефоне их не было. */
    gym: state.gym || {},
    /* Метка «старт дня»: побеждает ранняя, обе стороны уже слиты. */
    day_start_at: state.dayStartAt || {},
    /* Награды из сундука: список, время правки и открытые дни. */
    rewards: state.rewards || {},
    /* План на завтра: ключ — день записи, план — на следующий. */
    day_plan: state.dayPlan || {},
    /* Дата рождения: { birth, at }. Пустой объект — не введена. */
    life: state.life || {},
    updated_at: new Date().toISOString(),
  };
  skip.forEach((col) => delete row[col]);
  return row;
}

async function pushSettings({ force = false } = {}) {
  if (!sb || !session) return;
  if (!force && settingsPushedBefore()) return;
  try {
    let skip = [];
    let error = null;
    /* До четырёх повторов: по одной отсутствующей колонке за раз —
       day_start_at, rewards, day_plan, life. Каждая новая колонка не должна
       мешать сохранению остального. */
    for (let attempt = 0; attempt < 5; attempt++) {
      const { error: err } = await sb.from("settings").upsert(settingsRow(session.user.id, skip), { onConflict: "user_id" });
      error = err;
      if (!error) {
        noteSettingsPushed();
        return;
      }
      if (isMissingColumn(error, "day_start_at") && !skip.includes("day_start_at")) {
        skip = [...skip, "day_start_at"];
        console.warn("Настройки без day_start_at: в базе нет колонки, повторяю");
        continue;
      }
      if (isMissingColumn(error, "rewards") && !skip.includes("rewards")) {
        skip = [...skip, "rewards"];
        console.warn("Настройки без rewards: в базе нет колонки, повторяю");
        continue;
      }
      if (isMissingColumn(error, "day_plan") && !skip.includes("day_plan")) {
        skip = [...skip, "day_plan"];
        console.warn("Настройки без day_plan: в базе нет колонки, повторяю");
        continue;
      }
      if (isMissingColumn(error, "life") && !skip.includes("life")) {
        skip = [...skip, "life"];
        console.warn("Настройки без life: в базе нет колонки, повторяю");
        continue;
      }
      break;
    }
    /* ошибку нельзя молча глотать: иначе «настройки не сохраняются» выглядит
       как будто всё в порядке */
    console.warn("Настройки не ушли", error);
    lastAuthError = "Настройки не сохранились на сервере: " + ((error && error.message) || "ошибка");
    renderAccount();
  } catch (e) {
    console.warn("Настройки не ушли", e);
  }
}

async function pullSettings() {
  if (!sb || !session) return;
  try {
    const { data } = await sb.from("settings").select("*").eq("user_id", session.user.id).maybeSingle();
    if (!data) {
      await pushSettings({ force: true });
      return;
    }
    if (typeof data.week === "number") state.week = data.week;
    if (data.schedule_view) state.scheduleView = data.schedule_view;
    if (data.achievements && Object.keys(data.achievements).length) {
      state.achievements = { ...(state.achievements || {}), ...data.achievements };
    }
    if (Array.isArray(data.leetcode) && data.leetcode.length) state.leetcode = data.leetcode;
    /* отметки намаза сливаем: выполненные на любом устройстве остаются выполненными */
    if (data.namaz && typeof data.namaz === "object") {
      const local = state.namaz || {};
      const merged = { ...data.namaz };
      Object.keys(local).forEach((date) => {
        merged[date] = { ...(merged[date] || {}), ...local[date] };
      });
      state.namaz = merged;
    }
    if (typeof data.namaz_on === "boolean") state.namazOn = data.namaz_on;
    /* Тренировки: отметка одна и та же на всех устройствах, поэтому
       объединяем — отмеченное где-то ещё не должно пропасть здесь.
       Формат: { "<неделя>": { mon: true, wed: false, fri: true } }. */
    if (data.gym && typeof data.gym === "object" && !Array.isArray(data.gym)) {
      state.gym = mergeGym(state.gym || {}, data.gym);
    }
    /* Метка «старт дня»: побеждает ранняя. Если наша раньше или сервер
       этой даты не знает — метку надо дослать, иначе она не уедет. */
    let dayStartLocalWon = false;
    if (data.day_start_at && typeof data.day_start_at === "object" && !Array.isArray(data.day_start_at)) {
      const r = mergeDayStartAt(state.dayStartAt || {}, data.day_start_at);
      state.dayStartAt = r.merged;
      dayStartLocalWon = r.localWon;
    }
    /* Награды из сундука: список, время правки и открытые дни. */
    let rewardsLocalWon = false;
    if (data.rewards && typeof data.rewards === "object" && !Array.isArray(data.rewards)) {
      const r = mergeRewards(state.rewards || {}, data.rewards);
      state.rewards = r.merged;
      rewardsLocalWon = r.localWon;
    }
    /* План на завтра: at — ранний, текст — по последней правке. */
    let dayPlanLocalWon = false;
    if (data.day_plan && typeof data.day_plan === "object" && !Array.isArray(data.day_plan)) {
      const r = mergeDayPlan(state.dayPlan || {}, data.day_plan);
      state.dayPlan = r.merged;
      dayPlanLocalWon = r.localWon;
    }
    /* Дата рождения: побеждает более позднее at. Если наша свежее (или
       сервер её не знает) — её надо дослать. */
    let lifeLocalWon = false;
    if (data.life && typeof data.life === "object" && !Array.isArray(data.life)) {
      const r = mergeLife(state.life || {}, data.life);
      state.life = r.merged;
      lifeLocalWon = r.localWon;
    }
    /* Наша метка раньше серверной (или сервер этой даты не знает), либо наш
       список наград свежее — это надо дослать. Снимок «уже отправлено» здесь
       НЕ обновляем: иначе pushSettings решит, что отправлять нечего, и правка
       останется только на устройстве. */
    if (dayStartLocalWon || rewardsLocalWon || dayPlanLocalWon || lifeLocalWon) {
      if (typeof syncSoon === "function") syncSoon();
    } else {
      /* то, что пришло с сервера, повторно отправлять не нужно */
      noteSettingsPushed();
    }
    saveLocalOnly();
    renderAll();
  } catch (e) {
    console.warn("Настройки не пришли", e);
  }
}

/* ─────────── очередь изменений ─────────── */

/* Вызывается из save(): отложенная отправка, чтобы не дёргать сервер на каждый клик. */
function syncSoon() {
  if (!sb || !session) return;
  try {
    localStorage.setItem(SYNC_PENDING_KEY, "1");
  } catch {
    /* ignore */
  }
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    try {
      await pushAll();
      await pushSettings();
      localStorage.removeItem(SYNC_PENDING_KEY);
    } catch (e) {
      console.warn("Отправка не удалась, попробуем позже", e);
    }
  }, 1200);
}

/* Вернулась сеть — досылаем то, что накопилось. */
window.addEventListener("online", () => {
  if (!sb || !session) return;
  let pending = false;
  try {
    pending = localStorage.getItem(SYNC_PENDING_KEY) === "1";
  } catch {
    /* ignore */
  }
  /* force: сеть вернулась — это редкое и важное событие. Через обычное окно
     его отбрасывало «проход был меньше минуты назад», и правки, сделанные
     без сети, ждали следующего сигнала. */
  if (pending) requestSync("online", { force: true });
});

/* Вернулись во вкладку — подтягиваем изменения с других устройств.
   Через планировщик: иначе на каждое возвращение уходило до 6 запросов. */
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  requestSync("visibility");
});

/* ─────────── ошибки возврата после входа ─────────── */

/* Supabase присылает проблему в адресе: #error=access_denied&error_description=…
   Без этого человек видит «ничего не произошло» и не понимает, что делать. */
async function reportOauthError() {
  /* Supabase кладёт ошибку в query (?error=…), старые версии — в хэш (#error=…).
     Проверяем оба, иначе причина молча теряется. */
  const fromSearch = new URLSearchParams(window.location.search || "");
  const fromHash = new URLSearchParams((window.location.hash || "").replace(/^#/, ""));

  const pick = (key) => fromSearch.get(key) || fromHash.get(key) || "";
  const code = pick("error");           // server_error, access_denied, …
  const errorCode = pick("error_code"); // unexpected_failure, … — точнее
  const desc = pick("error_description");

  if (!code && !desc) return false;

  const readable = {
    access_denied: "Вход отменён на стороне Google.",
    server_error: "Supabase не смог завершить обмен кода с Google.",
    unauthorized_client: "Google-клиент настроен неверно: адрес возврата не разрешён.",
    invalid_request: "Некорректный запрос к Supabase — чаще всего из-за Site URL.",
  };

  let hint = readable[code] || desc.replace(/\+/g, " ") || code;

  /* Обмен кода не удался — это почти всегда несовпадение Client Secret
     или адреса возврата в Google Console. Подсказываем, где смотреть. */
  if (/exchange external code/i.test(desc)) {
    hint =
      "Supabase не смог обменять код с Google. Проверь в Supabase → Providers → Google: " +
      "Client ID и Client Secret скопированы без пробелов и от того же OAuth-клиента, " +
      "и что в Google Console среди Authorized redirect URIs есть адрес вида " +
      "https://dzgututxrglgvcvduqqx.supabase.co/auth/v1/callback";
  }

  lastAuthError = { code, errorCode, desc: desc.replace(/\+/g, " ") };
  toast("Вход не удался: " + hint);

  /* Чистим адрес, чтобы ошибка не всплывала при каждой перезагрузке — но
     никогда не трогаем code: Supabase может отдать его вместе с ошибкой,
     и вычистив адрес мы теряем единственный способ довершить вход. */
  const params = new URLSearchParams(window.location.search || "");
  if (!params.get("code") && window.history && window.history.replaceState) {
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  return true;
}

/* ─────────── ручной обмен кода (если автообмен сорвался) ─────────── */

/* Supabase вернул code в адрес, но сам сессию не создал — например обмен
   сорвался на сервере. Клиент умеет обменять его сам, со свежим запросом. */
async function exchangeCodeManually() {
  const params = new URLSearchParams(window.location.search || "");
  const code = params.get("code");
  if (!code || !sb) return false;

  try {
    const { error } = await sb.auth.exchangeCodeForSession(code);
    if (error) throw error;

    window.history.replaceState({}, document.title, window.location.pathname);
    toast("Вошёл. Синхронизация включается.");
    return true;
  } catch (e) {
    console.warn("Ручной обмен кода не удался", e);
    return false;
  }
}

/* ─────────── интерфейс ─────────── */

function renderAccount() {
  const root = document.getElementById("accountBox");
  if (!root) return;

  if (!syncConfigured()) {
    root.innerHTML = `
      <div class="acc-row">
        <span class="acc-dot off"></span>
        <div>
          <div class="acc-title">Аккаунт не подключён</div>
          <div class="acc-sub">Данные хранятся только в этом браузере. Чтобы открывать трекер с телефона и с ПК — подключи Supabase, инструкция в README.</div>
        </div>
      </div>`;
    return;
  }

  if (!session) {
    /* если ключи есть, но клиент не создался — показываем причину, а не молчим */
    const broken = !sb && !authPending;

    if (authPending) {
      root.innerHTML = `
        <div class="acc-row">
          <span class="acc-dot off"></span>
          <div>
            <div class="acc-title">Подключаю аккаунт…</div>
            <div class="acc-sub">Загружаю библиотеку Supabase с CDN.</div>
          </div>
        </div>
        <button class="primary-btn acc-btn" disabled>Войти через Google</button>`;
      return;
    }
    const errorNote = lastAuthError
      ? `<div class="acc-error">Предыдущая попытка не удалась: ${
          lastAuthError.errorCode || lastAuthError.code || "ошибка"
        }${lastAuthError.desc ? " — " + lastAuthError.desc : ""}</div>`
      : "";

    root.innerHTML = `
      <div class="acc-row">
        <span class="acc-dot off"></span>
        <div>
          <div class="acc-title">${broken ? "Не удалось загрузить Supabase" : "Войди, чтобы синхронизировать"}</div>
          <div class="acc-sub">${
            broken
              ? "Ключи вписаны, но SDK не загрузился. Обычно это блокировщик рекламы или офлайн."
              : "Один аккаунт — телефон и компьютер видят одни и те же отметки."
          }</div>
        </div>
      </div>
      ${errorNote}
      <button class="primary-btn acc-btn" id="googleSignIn" ${broken ? "disabled" : ""}>Войти через Google</button>
      ${broken ? `<button class="ghost-btn acc-btn acc-btn-second" id="retrySdk">Попробовать снова</button>` : ""}`;

    const btn = document.getElementById("googleSignIn");
    if (btn) btn.addEventListener("click", signInWithGoogle);

    const retry = document.getElementById("retrySdk");
    if (retry) retry.addEventListener("click", () => initSync());
    return;
  }

  const email = (session.user && session.user.email) || "аккаунт";
  root.innerHTML = `
    <div class="acc-row">
      <span class="acc-dot on"></span>
      <div>
        <div class="acc-title">${email}</div>
        <div class="acc-sub">Синхронизация включена. Изменения уходят на сервер автоматически.</div>
      </div>
    </div>
    <button class="ghost-btn acc-btn" id="signOutBtn">Выйти</button>`;
  document.getElementById("signOutBtn").addEventListener("click", signOut);
}

/* Если на устройстве уже есть отметки, а человек только что вошёл —
   предлагаем залить их, а не молча перезаписать. */
async function maybeOfferMigration() {
  if (!hasLocalData()) return;
  const ok = confirm("На этом устройстве уже есть отметки. Загрузить их в аккаунт?");
  if (ok) await pushAll();
}

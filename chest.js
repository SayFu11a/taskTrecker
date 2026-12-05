/* ── Сундук дня ──────────────────────────────────────────────────────
   Награда за выполненную цель дня: «1 час CS», «вечер без телефона».
   Список наград человек ведёт сам в профиле, сундук выбирает одну.

   Правила:
   • сундук доступен, когда XP за сегодня дошёл до цели дня
     (DAILY_GOAL по режиму дня, считаем через __vpLevels.computeXp().today);
   • один сундук в день, XP за него не начисляется;
   • выбор детерминированный: хеш от даты и состава списка, без Math.random.
     Перезагрузка и второе устройство дают ту же награду;
   • открытие сохраняется целиком { id, text, tier, at, used }, и правка
     списка потом его не меняет.

   Своих todayKey / modeFor / saveLocalOnly нет — берём из app.js. */

const REWARD_TIER_WORD = { common: "обычная", rare: "редкая" };

/* ─────────── состояние ─────────── */

/* Время по серверным часам: отметки наград должны быть одинаковыми на всех
   устройствах, а часы телефона могут врать. stampNow() из app.js делает
   ровно это (srvNowMs() с откатом на локальные часы), своей копии не заводим. */
function chestNow() {
  return typeof stampNow === "function" ? stampNow() : Date.now();
}

/* Сундук есть всегда, даже в старых данных без поля. */
function rewardsState() {
  if (!state.rewards || typeof state.rewards !== "object") {
    state.rewards = { items: [], itemsAt: 0, opened: {} };
  }
  const r = state.rewards;
  if (!Array.isArray(r.items)) r.items = [];
  if (!r.opened || typeof r.opened !== "object") r.opened = {};
  if (!Number.isFinite(Number(r.itemsAt))) r.itemsAt = 0;
  return r;
}

/* Единственное место, где пишутся награды. Как writeMinutes у минут:
   все изменения проходят здесь, поэтому сохранение и отметка «настройки
   изменились» не забываются ни в одном месте. */
function writeRewards(mutate) {
  const r = rewardsState();
  mutate(r);
  saveLocalOnly();
  if (typeof noteSettingsPushed === "function") {
    /* настройки изменились — снимок «уже отправлено» больше не совпадает */
    settingsPushedSnapshot = null;
  }
  if (r === state.rewards && state.rewards) {
    if (typeof syncSoon === "function") syncSoon();
  }
}

/* ─────────── список наград ─────────── */

function rewardId() {
  /* Без Math.random: id нужен только для ссылок и слияния, поэтому годится
     время + счётчик внутри дня. Это не отметка времени, а уникальность. */
  const n = (Date.now() % 1e9).toString(36);
  const k = ((window.__rewardSeq = (window.__rewardSeq || 0) + 1)).toString(36);
  return "rw" + n + k;
}

function addReward(text, tier) {
  const t = String(text || "").trim();
  if (!t) return null;
  const r = rewardsState();
  const item = { id: rewardId(), text: t.slice(0, 120), tier: tier === "rare" ? "rare" : "common" };
  writeRewards((st) => {
    st.items.push(item);
    /* Время правки списка — общее для всех устройств, иначе телефон со
       сбитыми часами выигрывал бы слияние. stampNow() = srvNowMs(). */
    st.itemsAt = chestNow();
  });
  return item;
}

function removeReward(id) {
  let removed = false;
  writeRewards((st) => {
    const before = st.items.length;
    st.items = st.items.filter((i) => i.id !== id);
    removed = st.items.length !== before;
    if (removed) st.itemsAt = chestNow();
  });
  return removed;
}

/* ─────────── сундук ─────────── */

/* Цель дня в XP: та же, что у уровней (DAILY_GOAL по режиму дня). */
function chestGoal(key) {
  const goals = typeof DAILY_GOAL !== "undefined" ? DAILY_GOAL : { bad: 60, norm: 150, good: 250 };
  return goals[modeFor(key)] || goals.norm;
}

/* XP за сегодня — из того же расчёта, что и уровни: XP не хранится. */
function chestTodayXp() {
  if (typeof window !== "undefined" && window.__vpLevels && typeof window.__vpLevels.computeXp === "function") {
    return Number(window.__vpLevels.computeXp().today) || 0;
  }
  return 0;
}

function chestReady(key) {
  if (key !== todayKey()) return false;
  if (!rewardsState().items.length) return false;
  if (rewardsState().opened[key]) return false;
  return chestTodayXp() >= chestGoal(key);
}

/* Открыть сундук. Возвращает запись либо null, если открывать нельзя.
   Награда уже записана — повторное нажатие вернёт то же самое и ничего
   не выберет заново. */
function openChest() {
  const key = todayKey();
  const r = rewardsState();
  if (r.opened[key]) return r.opened[key];
  if (!chestReady(key)) return null;
  const item = rewardForDay(key, r.items);
  if (!item) return null;
  const opened = {
    id: item.id,
    text: item.text,
    tier: item.tier === "rare" ? "rare" : "common",
    at: new Date(chestNow()).toISOString(),
    used: false,
  };
  writeRewards((st) => {
    st.opened[key] = opened;
  });
  if (typeof play === "function") play("achievement");
  if (typeof toast === "function") toast(`Награда: ${opened.text}`);
  return opened;
}

/* «Использовал» — отметка на открытии дня; сама награда не удаляется. */
function useReward(key) {
  const r = rewardsState();
  const rec = r.opened[key];
  if (!rec) return false;
  writeRewards((st) => {
    st.opened[key] = { ...rec, used: true, usedAt: new Date(chestNow()).toISOString() };
  });
  return true;
}

/* Неиспользованные награды, свежие сверху. */
function unusedRewards() {
  const r = rewardsState();
  return Object.keys(r.opened)
    .map((date) => ({ date, rec: r.opened[date] }))
    .filter((x) => x.rec && !x.rec.used)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

/* ─────────── интерфейс ─────────── */

const CHEST_CARD_ID = "chestCard";

/* Куда встать: на вкладке «День» сразу под «Стартом дня». */
function chestCardRoot() {
  let root = document.getElementById(CHEST_CARD_ID);
  if (root) return root;
  const start = document.getElementById("startCard");
  if (!start || !start.parentNode) return null;
  root = document.createElement("div");
  root.id = CHEST_CARD_ID;
  root.className = "chest-card card";
  start.parentNode.insertBefore(root, start.nextSibling);
  root.addEventListener("click", (e) => {
    const open = e.target.closest("[data-chest-open]");
    if (open) {
      const rec = openChest();
      renderChestCard();
      renderRewardsBox();
      if (!rec && typeof toast === "function") toast("Сундук пока закрыт: сначала цель дня");
      return;
    }
    const use = e.target.closest("[data-chest-use]");
    if (use) {
      useReward(use.dataset.chestUse);
      renderChestCard();
      renderRewardsBox();
      if (typeof toast === "function") toast("Записано: награда использована");
    }
  });
  return root;
}

function renderChestCard() {
  const root = chestCardRoot();
  if (!root) return;
  const key = todayKey();
  /* карточка про сегодня: в прошлых и будущих днях смотреть нечего */
  if (typeof selectedDate === "string" && selectedDate !== key) {
    root.hidden = true;
    return;
  }
  root.hidden = false;
  const html = chestCardHTML(key);
  if (root.dataset.html !== html) {
    root.dataset.html = html;
    root.innerHTML = html;
  }
  root.classList.remove("chest-ready", "chest-empty", "chest-opened");
  root.classList.add(chestState(key));
}

function chestState(key) {
  const r = rewardsState();
  if (r.opened[key]) return "chest-opened";
  if (!r.items.length) return "chest-empty";
  return chestReady(key) ? "chest-ready" : "chest-wait";
}

function chestCardHTML(key) {
  const r = rewardsState();
  const xp = chestTodayXp();
  const goal = chestGoal(key);
  const pct = goal ? Math.min(100, Math.round((xp / goal) * 100)) : 0;
  const head = `
      <div class="chest-head">
        <span class="chest-pill">🎁 Сундук дня</span>
        <span class="chest-progress">${xp} / ${goal} XP</span>
      </div>
      <div class="chest-bar"><i style="width:${pct}%"></i></div>`;

  /* Список пуст — сундук не открывается, но объясняет, что делать. */
  if (!r.items.length) {
    return `${head}
      <div class="chest-main">
        <div class="chest-icon">📭</div>
        <div class="chest-text">
          <div class="chest-title">Добавь награды в Профиле</div>
          <div class="chest-sub">Награда — то, чем ты себя порадуешь: «1 час CS», «вечер без телефона». Сундук выберет одну.</div>
        </div>
      </div>`;
  }

  const rec = r.opened[key];
  if (rec) {
    const used = rec.used
      ? `<span class="chest-used">✓ Использована</span>`
      : `<button class="ghost-btn chest-btn" data-chest-use="${key}">Использовал</button>`;
    return `${head}
      <div class="chest-main">
        <div class="chest-icon">${rec.tier === "rare" ? "💎" : "🎁"}</div>
        <div class="chest-text">
          <div class="chest-title">Награда: ${escapeHtml(rec.text)}</div>
          <div class="chest-sub">${REWARD_TIER_WORD[rec.tier] || "обычная"} · открыт в ${openTime(rec.at)}</div>
        </div>
        ${used}
      </div>`;
  }

  if (!chestReady(key)) {
    return `${head}
      <div class="chest-main">
        <div class="chest-icon">🔒</div>
        <div class="chest-text">
          <div class="chest-title">Сундук откроется на цели дня</div>
          <div class="chest-sub">Осталось ${Math.max(0, goal - xp)} XP — и сундук твой. Награды XP не дают, только радость.</div>
        </div>
        <button class="ghost-btn chest-btn" disabled>Открыть</button>
      </div>`;
  }

  return `${head}
    <div class="chest-main">
      <div class="chest-icon">🎁</div>
      <div class="chest-text">
        <div class="chest-title">Цель дня выполнена — сундук открыт</div>
        <div class="chest-sub">Одна награда, один раз в день. Сегодня в списке ${r.items.length} ${plural(r.items.length, "награда", "награды", "наград")}.</div>
      </div>
      <button class="ghost-btn chest-btn chest-btn-open" data-chest-open="1">Открыть</button>
    </div>`;
}

function openTime(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/* ─────────── карточка в профиле ─────────── */

function renderRewardsBox() {
  const root = document.getElementById("rewardsBox");
  if (!root) return;
  const r = rewardsState();
  const items = r.items
    .map(
      (i) => `
      <li class="reward-row">
        <span class="reward-tier ${i.tier === "rare" ? "rare" : "common"}">${i.tier === "rare" ? "💎" : "🎁"}</span>
        <span class="reward-text">${escapeHtml(i.text)}</span>
        <button class="ghost-btn reward-del" data-reward-del="${i.id}" title="Удалить">×</button>
      </li>`
    )
    .join("");

  const unused = unusedRewards()
    .map(
      ({ date, rec }) => `
      <li class="reward-row">
        <span class="reward-tier ${rec.tier === "rare" ? "rare" : "common"}">${rec.tier === "rare" ? "💎" : "🎁"}</span>
        <span class="reward-text">${escapeHtml(rec.text)}<span class="reward-date">${date}</span></span>
        <button class="ghost-btn chest-btn" data-profile-use="${date}">Использовал</button>
      </li>`
    )
    .join("");

  root.innerHTML = `
    <div class="reward-add">
      <input type="text" id="rewardInput" class="reward-input" maxlength="120" placeholder="Например: 1 час CS" />
      <select id="rewardTier" class="reward-select">
        <option value="common">Обычная</option>
        <option value="rare">Редкая</option>
      </select>
      <button class="ghost-btn acc-btn" id="rewardAddBtn">Добавить</button>
    </div>
    ${items ? `<ul class="reward-list">${items}</ul>` : `<p class="acc-sub">Список пуст. Добавь, чем себя порадуешь.</p>`}
    <div class="reward-sub-head">Неиспользованные награды</div>
    ${unused ? `<ul class="reward-list reward-list-unused">${unused}</ul>` : `<p class="acc-sub">Пока пусто: открой сундук на цели дня.</p>`}
  `;

  const add = () => {
    const input = document.getElementById("rewardInput");
    const tier = document.getElementById("rewardTier");
    if (!input) return;
    const item = addReward(input.value, tier ? tier.value : "common");
    if (!item) {
      if (typeof toast === "function") toast("Напиши, какую награду хочешь");
      return;
    }
    renderRewardsBox();
    renderChestCard();
  };
  const btn = document.getElementById("rewardAddBtn");
  if (btn) btn.addEventListener("click", add);
  const input = document.getElementById("rewardInput");
  if (input) {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") add();
    });
  }
  root.querySelectorAll("[data-reward-del]").forEach((b) => {
    b.addEventListener("click", () => {
      removeReward(b.getAttribute("data-reward-del"));
      renderRewardsBox();
      renderChestCard();
    });
  });
  root.querySelectorAll("[data-profile-use]").forEach((b) => {
    b.addEventListener("click", () => {
      useReward(b.getAttribute("data-profile-use"));
      renderRewardsBox();
      renderChestCard();
      if (typeof toast === "function") toast("Записано: награда использована");
    });
  });
}

/* ─────────── подключение к приложению ─────────── */

/* Карточка должна реагировать сразу: смена дня, XP, правки. Обёртка та же,
   что у levels.js и daystart.js. */
(function wrapRenderAll() {
  if (typeof window === "undefined" || typeof window.renderAll !== "function") return;
  const orig = window.renderAll;
  window.renderAll = function () {
    const r = orig.apply(this, arguments);
    renderChestCard();
    return r;
  };
})();

renderChestCard();
renderRewardsBox();
/* XP за сегодня растёт на ходу таймера — проверяем раз в 20 секунд,
   чтобы сундук открылся сам, без перезагрузки. */
setInterval(renderChestCard, 20000);

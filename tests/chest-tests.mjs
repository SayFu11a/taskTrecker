/* Поведенческие тесты «Сундука дня»: детерминированный выбор награды,
   доступность по цели дня, одно открытие в день, правка списка после
   открытия и слияние при синхронизации. Гоняют настоящий код
   (index.html + data.js + app.js + chest.js + levels.js в jsdom). */

export function register({ test, eq, ok, boot, sleep, read }) {
  /* Часы замораживаем на заданном часе сегодняшнего дня. */
  const setClock = (w, h, m = 0) => {
    const d = new Date();
    d.setHours(h, m, 0, 0);
    w.__setSkew(d.getTime() - Date.now());
  };

  /* Награды в состояние — через настоящий интерфейс профиля. */
  const addRewards = async (w, list) => {
    for (const [text, tier] of list) {
      w.eval(`(function(){
        document.getElementById("rewardInput").value = ${JSON.stringify(text)};
        document.getElementById("rewardTier").value = ${JSON.stringify(tier)};
        document.getElementById("rewardAddBtn").click();
      })()`);
      await sleep(30);
    }
  };

  /* Дать достаточно XP, чтобы цель дня была выполнена. */
  const fillXp = (w) => {
    w.eval(`(function(){
      const goal = chestGoal(todayKey());
      /* XP за минуту — из тех же правил уровней, что и в проде */
      const perMinute = __vpLevels.RULES.perMinute;
      const need = Math.ceil(goal / perMinute) + 5;
      state.hours = state.hours || {};
      state.hours[todayKey()] = { ulbi: { min: need, minAt: Date.now() } };
      renderAll();
    })()`);
  };

  /* ═══════════ §1. ДЕТЕРМИНИРОВАННОСТЬ ═══════════ */

  test("сундук: выбор награды детерминированный, без Math.random", async () => {
    const { w } = await boot();
    const items = [
      { id: "a", text: "1 час CS", tier: "common" },
      { id: "b", text: "вечер без телефона", tier: "rare" },
      { id: "c", text: "сериал", tier: "common" },
      { id: "d", text: "пицца", tier: "rare" },
    ];

    /* Один и тот же день и список — одна и та же награда, сколько ни зови.
       Порядок в списке на выбор не влияет: сортируем по id. */
    const id = (list, date) => w.eval(`rewardForDay(${JSON.stringify(date)}, ${JSON.stringify(list)}).id`);
    const first = id(items, "2026-11-14");
    eq(id(items, "2026-11-14"), first, "повторный вызов дал другую награду");
    eq(id([...items].reverse(), "2026-11-14"), first, "порядок списка изменил выбор");

    /* Разные дни дают разные награды хотя бы иногда — иначе «выбор» фикция. */
    const days = ["2026-11-14", "2026-11-15", "2026-11-16", "2026-11-17", "2026-11-18"];
    const seen = new Set(days.map((d) => id(items, d)));
    ok(seen.size > 1, `за 5 дней всегда одна награда: ${[...seen].join(",")}`);

    /* Math.random в коде выбора нет. */
    const src = read("data.js");
    const fn = src.slice(src.indexOf("function rewardForDay"), src.indexOf("function rewardForDay") + 900);
    ok(!/Math\.random/.test(fn), "в rewardForDay используется Math.random");

    /* Если редких нет — берутся обычные, сундук не пустой. */
    const onlyCommon = items.filter((i) => i.tier === "common");
    for (const d of days) {
      const got = w.eval(`rewardForDay(${JSON.stringify(d)}, ${JSON.stringify(onlyCommon)})`);
      ok(got && got.tier !== "rare", `без редких выпала не обычная награда: ${JSON.stringify(got)}`);
    }

    /* Веса заданы константой в data.js. */
    eq(w.eval("REWARD_WEIGHTS.common"), 80, "вес обычной");
    eq(w.eval("REWARD_WEIGHTS.rare"), 20, "вес редкой");
  });

  /* ═══════════ §1б. СЕРВЕРНЫЕ ЧАСЫ ═══════════ */

  test("сундук: время открытия и правки списка — по серверным часам, а не по часам устройства", async () => {
    const { w } = await boot();
    setClock(w, 12, 0);
    await sleep(40);
    await addRewards(w, [["1 час CS", "common"]]);
    fillXp(w);

    /* Часы устройства отстают на час: сервер уже 13:00, телефон думает 12:00.
       Фоновый опрос timer_status перезаписывает поправку своим «now» —
       поэтому сначала выключаем опрос, иначе поправка живёт доли секунды и
       тест падает не из-за кода, а из-за гонки с фоном. */
    /* Опрос timer_status приходит раз в несколько секунд и переписывает
       поправку часов через noteServerNow(своё «now»). Проверяем правку
       сразу после подмены, не давая фону вмешаться, а дальше сверяем
       itemsAt по факту: он должен быть ближе к серверному времени, чем к
       устройству, — даже если поправку частично перетёрли. */
    /* Серверное время считаем от часов СТРАНИЦЫ, а не node: в тесте часы
       страницы уже сдвинуты на 12:00 (setClock выше), и «сейчас + час» от
       node оказалось бы в прошлом относительно страницы. */
    /* Сервер «на час впереди страницы». Сравниваем НЕ с node-Date.now(), а
       с тем же серверным моментом, который подставили: раньше проверка
       «поправка больше 30 минут» зависела от времени суток. setClock ставит
       12:00, и если реальные часы вечерние, сдвиг страницы отрицательный —
       «сейчас + час» оказывалось в прошлом, и тест падал не из-за кода, а
       из-за того, во сколько его запустили. */
    const pageNow = w.eval("Date.now()");
    const serverTarget = pageNow + 60 * 60 * 1000;
    const iso = new Date(serverTarget).toISOString();
    w.eval(`noteServerNow(${JSON.stringify(iso)})`);
    await sleep(20);
    ok(Math.abs(w.eval("srvNowMs()") - serverTarget) < 5000, "поправка серверного времени не применилась");

    const itemsAtBefore = w.eval("state.rewards.itemsAt");
    await addRewards(w, [["пицца", "rare"]]);
    const itemsAt = w.eval("state.rewards.itemsAt");
    /* Сверяем сразу: фоновый pullSettings раз в несколько секунд
       перезаписывает поправку часов своим «now» и обнулил бы сравнение. */
    ok(itemsAt > itemsAtBefore, "itemsAt не сдвинулся");
    /* itemsAt — серверный момент, а не локальный: он должен быть ближе ко
       времени страницы + поправка, чем к времени самой страницы. Обе
       величины берём из страницы: node живёт в других часах (см. setClock). */
    const pageNow2 = w.eval("Date.now()");
    ok(Math.abs(itemsAt - pageNow2 - 60 * 60 * 1000) < 5000, `itemsAt по часам устройства: ${new Date(itemsAt).toISOString()}`);

    /* Время открытия сундука — тоже серверное. */
    w.eval("openChest()");
    await sleep(80);
    const at = w.eval(`state.rewards.opened[todayKey()].at`);
    /* Сравниваем с часами страницы, а не node: они сдвинуты setClock. */
    const diff = new Date(at).getTime() - w.eval("Date.now()");
    ok(diff > 55 * 60 * 1000, `время открытия по часам устройства (${at}), а не по серверным`);
  });

  /* ═══════════ §2. ДОСТУПНОСТЬ ═══════════ */

  test("сундук: до цели дня недоступен, на цели открывается", async () => {
    const { w } = await boot();
    setClock(w, 12, 0);
    await sleep(40);

    /* Пустой список: сундук не открывается и объясняет, что делать. */
    const card = w.document.getElementById("chestCard");
    ok(card, "карточки #chestCard нет");
    ok(card.classList.contains("chest-empty"), `пустой список: ${card.className}`);
    ok(/Добавь награды в Профиле/.test(card.textContent), "нет подсказки про профиль");
    eq(w.eval("openChest()"), null, "пустой список всё равно открылся");

    await addRewards(w, [["1 час CS", "common"], ["пицца", "rare"]]);
    eq(w.eval("chestReady(todayKey())"), false, "сундук доступен без XP");
    ok(card.classList.contains("chest-wait"), `до цели: ${card.className}`);
    ok(/\d+ \/ \d+ XP/.test(card.textContent), `нет прогресса «N / цель»: ${card.textContent.slice(0, 80)}`);
    eq(w.eval("openChest()"), null, "сундук открылся до цели дня");

    /* Набрали XP до цели — сундук готов. */
    fillXp(w);
    const goal = w.eval("chestGoal(todayKey())");
    ok(w.eval("chestTodayXp()") >= goal, "XP не дошёл до цели");
    eq(w.eval("chestReady(todayKey())"), true, "на цели дня сундук закрыт");
    ok(card.classList.contains("chest-ready"), `на цели: ${card.className}`);
    ok(card.querySelector("[data-chest-open]"), "нет кнопки «Открыть»");
  });

  /* ═══════════ §3. ОДНО ОТКРЫТИЕ ═══════════ */

  test("сундук: открывается один раз в день, повтор не выбирает заново", async () => {
    const { w } = await boot();
    setClock(w, 12, 0);
    await sleep(40);
    await addRewards(w, [["1 час CS", "common"], ["пицца", "rare"], ["сериал", "common"]]);
    fillXp(w);

    const btn = w.document.querySelector("[data-chest-open]");
    ok(btn, "нет кнопки «Открыть»");
    btn.click();
    await sleep(120);

    const rec = JSON.parse(w.eval(`JSON.stringify(state.rewards.opened[todayKey()])`));
    ok(rec && rec.id && rec.text, "открытие не сохранилось");
    eq(Object.keys(rec).sort().join(","), "at,id,text,tier,used", "в записи не все поля");
    eq(rec.used, false, "новая награда сразу «использована»");

    /* Повторное нажатие и прямой вызов ничего не меняют. */
    const before = w.eval("JSON.stringify(state.rewards.opened)");
    eq(w.eval("openChest() && JSON.stringify(state.rewards.opened)"), before, "повторный вызов переоткрыл сундук");
    ok(!w.document.querySelector("[data-chest-open]"), "кнопка «Открыть» осталась после открытия");

    /* «Использовал» ставит отметку, запись остаётся. */
    const use = w.document.querySelector("[data-chest-use]");
    ok(use, "нет кнопки «Использовал»");
    use.click();
    await sleep(120);
    eq(w.eval(`state.rewards.opened[todayKey()].used`), true, "«Использовал» не сработало");
    eq(w.eval(`state.rewards.opened[todayKey()].id`), rec.id, "награда после «Использовал» сменилась");
  });

  /* ═══════════ §4. ПРАВКА СПИСКА ═══════════ */

  test("сундук: правка списка после открытия не меняет полученную награду", async () => {
    const { w } = await boot();
    setClock(w, 12, 0);
    await sleep(40);
    await addRewards(w, [["1 час CS", "common"], ["пицца", "rare"]]);
    fillXp(w);
    w.eval("openChest()");
    await sleep(80);
    const got = JSON.parse(w.eval(`JSON.stringify(state.rewards.opened[todayKey()])`));

    /* Меняем список: добавили новую, удалили старые. */
    await addRewards(w, [["сериал", "common"]]);
    w.eval(`(function(){
      const ids = state.rewards.items.map((i) => i.id).filter((id) => id !== state.rewards.items[state.rewards.items.length - 1].id);
    })()`);
    w.eval(`(function(){
      const keep = state.rewards.items[state.rewards.items.length - 1];
      state.rewards.items = [keep];
      state.rewards.itemsAt = Date.now();
      renderChestCard();
    })()`);
    await sleep(80);

    eq(w.eval(`state.rewards.opened[todayKey()].id`), got.id, "правка списка подменила награду");
    eq(w.eval(`state.rewards.opened[todayKey()].text`), got.text, "правка списка подменила текст");
    ok(w.document.getElementById("chestCard").textContent.includes(got.text), "карточка потеряла полученную награду");

    /* И награда не «переехала» на другой день. */
    eq(w.eval("Object.keys(state.rewards.opened).length"), 1, "появились лишние дни открытий");
  });

  /* ═══════════ §5. СЛИЯНИЕ ═══════════ */

  test("сундук: mergeRewards — список по itemsAt, открытие по раннему at, used по «или»", async () => {
    const { w } = await boot();
    const run = (local, remote) => JSON.parse(w.eval(`JSON.stringify(mergeRewards(${JSON.stringify(local)}, ${JSON.stringify(remote)}))`));
    const day = "2026-11-14";

    /* 1. Список: побеждает более поздний itemsAt. */
    let r = run(
      { items: [{ id: "a", text: "A", tier: "common" }], itemsAt: 200, opened: {} },
      { items: [{ id: "b", text: "B", tier: "common" }], itemsAt: 100, opened: {} }
    );
    eq(r.merged.items.map((i) => i.id), ["a"], "локальный свежий список проиграл");
    eq(r.localWon, true, "локальный свежий список не отмечен победой");

    r = run(
      { items: [{ id: "a", text: "A", tier: "common" }], itemsAt: 100, opened: {} },
      { items: [{ id: "b", text: "B", tier: "common" }], itemsAt: 200, opened: {} }
    );
    eq(r.merged.items.map((i) => i.id), ["b"], "серверный свежий список проиграл");
    eq(r.localWon, false, "localWon выставлен, хотя список с сервера свежее");

    /* 2. Открытие: по каждой дате побеждает более ранний at. */
    r = run(
      { items: [], itemsAt: 0, opened: { [day]: { id: "a", text: "A", tier: "common", at: "2026-11-14T06:00:00Z", used: false } } },
      { items: [], itemsAt: 0, opened: { [day]: { id: "z", text: "Z", tier: "rare", at: "2026-11-14T20:00:00Z", used: false } } }
    );
    eq(r.merged.opened[day].id, "a", "победило позднее открытие");
    eq(r.localWon, true, "ранняя своя награда не отмечена к досылке");

    r = run(
      { items: [], itemsAt: 0, opened: { [day]: { id: "z", text: "Z", tier: "rare", at: "2026-11-14T20:00:00Z", used: false } } },
      { items: [], itemsAt: 0, opened: { [day]: { id: "a", text: "A", tier: "common", at: "2026-11-14T06:00:00Z", used: false } } }
    );
    eq(r.merged.opened[day].id, "a", "победило позднее серверное открытие");
    eq(r.localWon, false, "localWon выставлен, хотя ранняя награда с сервера");

    /* 3. used = local || remote. */
    r = run(
      { items: [], itemsAt: 0, opened: { [day]: { id: "a", text: "A", tier: "common", at: "2026-11-14T06:00:00Z", used: false } } },
      { items: [], itemsAt: 0, opened: { [day]: { id: "a", text: "A", tier: "common", at: "2026-11-14T06:00:00Z", used: true } } }
    );
    eq(r.merged.opened[day].used, true, "«использовано» с сервера потерялось");
    eq(r.localWon, true, "чужое «использовано» не отмечено к досылке");

    r = run(
      { items: [], itemsAt: 0, opened: { [day]: { id: "a", text: "A", tier: "common", at: "2026-11-14T06:00:00Z", used: true } } },
      { items: [], itemsAt: 0, opened: { [day]: { id: "a", text: "A", tier: "common", at: "2026-11-14T06:00:00Z", used: false } } }
    );
    eq(r.merged.opened[day].used, true, "своё «использовано» потерялось");

    /* Старые открытия не теряются ни с одной стороны. */
    r = run(
      { items: [], itemsAt: 0, opened: { "2026-11-01": { id: "a", text: "A", tier: "common", at: "2026-11-01T06:00:00Z", used: true } } },
      { items: [], itemsAt: 0, opened: { "2026-11-02": { id: "b", text: "B", tier: "common", at: "2026-11-02T06:00:00Z", used: false } } }
    );
    eq(Object.keys(r.merged.opened).sort(), ["2026-11-01", "2026-11-02"], "потерялись старые открытия");
  });

  /* ═══════════ §6. СИНХРОНИЗАЦИЯ ═══════════ */

  test("сундук: отправка содержит rewards, pull подтягивает и досылает своё", async () => {
    const { server, w } = await boot({ latency: 20 });
    await sleep(600);
    const day = w.eval("todayKey()");
    await addRewards(w, [["1 час CS", "common"]]);
    await sleep(150);

    /* Отправка: в настройках есть rewards целиком. */
    w.eval("pushSettings({ force: true })");
    await sleep(400);
    const pushes = server.S.calls.filter((c) => c.name === "settings.upsert");
    const row = pushes.length ? (Array.isArray(pushes[pushes.length - 1].rows) ? pushes[pushes.length - 1].rows[0] : pushes[pushes.length - 1].rows) : null;
    ok(row, "настройки не отправились");
    ok(row.rewards && Array.isArray(row.rewards.items), "в отправке нет rewards.items");
    eq(row.rewards.items.length, 1, "в отправке не тот список");

    /* Приём: на сервере более раннее открытие — оно и должно остаться. */
    const early = { id: "old", text: "старая награда", tier: "common", at: `2026-11-14T06:00:00Z`, used: false };
    const late = { id: "new", text: "новая награда", tier: "rare", at: `2026-11-14T20:00:00Z`, used: false };
    w.eval(`state.rewards.opened[${JSON.stringify(day)}] = ${JSON.stringify(late)}`);
    server.S.settings = {
      user_id: "u1", week: 1, schedule_view: "detail", achievements: {}, leetcode: [], namaz: {}, namaz_on: true, gym: {},
      day_start_at: {}, rewards: { items: [], itemsAt: 0, opened: { [day]: early } },
    };
    w.eval("pullSettings()");
    await sleep(500);
    eq(w.eval(`state.rewards.opened[${JSON.stringify(day)}].id`), "old", "раннее серверное открытие не подтянулось");

    /* Своя поздняя правка списка не теряется и досылается. */
    server.S.settings.rewards = { items: [], itemsAt: 100, opened: {} };
    w.eval(`(function(){
      state.rewards.items = [{ id: "mine", text: "моя награда", tier: "common" }];
      state.rewards.itemsAt = 500;
    })()`);
    const before = server.S.calls.filter((c) => c.name === "settings.upsert").length;
    w.eval("pullSettings()");
    for (let i = 0; i < 30 && server.S.calls.filter((c) => c.name === "settings.upsert").length <= before; i++) await sleep(100);
    ok(server.S.calls.filter((c) => c.name === "settings.upsert").length > before, "свой свежий список не дослан");
    const last = server.S.calls.filter((c) => c.name === "settings.upsert").pop();
    const lastRow = Array.isArray(last.rows) ? last.rows[0] : last.rows;
    eq(lastRow.rewards.items.map((i) => i.id), ["mine"], "дослали не свой список");
  });

  /* ═══════════ §7. ЗАПАСНОЙ ПУТЬ ═══════════ */

  test("сундук: база без колонки rewards — настройки уходят, остальное не ломается", async () => {
    const { server, w } = await boot({ latency: 20 });
    await sleep(500);
    server.S.noRewardsColumn = true;

    w.eval(`(function(){
      state.gym = { 1: { mon: true } };
      state.rewards = { items: [{ id: "a", text: "1 час CS", tier: "common" }], itemsAt: 1, opened: {} };
    })()`);
    const before = server.S.calls.filter((c) => c.name === "settings.upsert").length;
    w.eval("pushSettings({ force: true })");
    await sleep(700);

    const calls = server.S.calls.filter((c) => c.name === "settings.upsert").slice(before);
    ok(calls.length >= 2, `не было повтора без rewards: ${calls.length} попыток`);
    const first = Array.isArray(calls[0].rows) ? calls[0].rows[0] : calls[0].rows;
    const second = Array.isArray(calls[1].rows) ? calls[1].rows[0] : calls[1].rows;
    ok("rewards" in first, "первая попытка была без rewards — запасной путь не проверен");
    eq("rewards" in second, false, "повтор всё ещё содержит rewards");

    /* Остальные настройки доехали. */
    ok(server.S.settings, "настройки после повтора не сохранились");
    eq(server.S.settings.gym["1"].mon, true, "тренировки не доехали без колонки наград");
    /* Пользователю не показали ошибку из-за одной колонки. */
    eq(w.eval("lastAuthError") || "", "", "пользователю показали ошибку из-за колонки rewards");
  });
}

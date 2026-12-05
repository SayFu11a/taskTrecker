/* Тесты «Вечерних итогов и плана на завтра»: окна бонуса, бонус не растёт
   от переписывания, XP без минут, слияние плана при синхронизации,
   утренний показ плана и запуск блока из плана.

   Гоняют настоящий код (index.html + data.js + app.js + evening.js +
   daystart.js + levels.js в jsdom). */

export function register({ test, eq, ok, boot, sleep, read }) {
  /* Часы замораживаем на заданном часе сегодняшнего дня. */
  const setClock = (w, h, m = 0) => {
    const d = new Date();
    d.setHours(h, m, 0, 0);
    w.__setSkew(d.getTime() - Date.now());
  };

  /* Записать план через настоящий интерфейс карточки. */
  const savePlan = async (w, text, block) => {
    w.eval(`(function(){
      const i = document.getElementById("planInput");
      const b = document.getElementById("planBlock");
      if (i) i.value = ${JSON.stringify(text)};
      if (b && ${JSON.stringify(block)}) b.value = ${JSON.stringify(block)};
      const btn = document.querySelector("[data-plan-save]");
      if (btn) btn.click();
    })()`);
    await sleep(80);
  };

  /* Дать минуты, чтобы день считался рабочим (XP за план без минут — 0). */
  const giveMinutes = (w) => {
    w.eval(`(function(){
      state.hours = state.hours || {};
      state.hours[todayKey()] = { ulbi: { min: 60, minAt: Date.now() } };
      if (window.__vpLevels) __vpLevels.computeXp();
    })()`);
  };

  /* ═══════════ §1. ГРАНИЦЫ ОКОН ═══════════ */

  test("вечерний план: бонус по границам — 18:00 и 20:59 дают 10, 21:00 и 22:59 — 5, 23:00 — 0", async () => {
    const { w } = await boot();
    /* Локальные часы: eveningBonusFor читает getHours()/getMinutes(). */
    const bonusAt = (h, m) => w.eval(`eveningBonusFor(new Date(2026, 4, 10, ${h}, ${m}, 0).toISOString())`);
    eq(bonusAt(18, 0), 10, "18:00");
    eq(bonusAt(20, 59), 10, "20:59");
    eq(bonusAt(21, 0), 5, "21:00");
    eq(bonusAt(22, 59), 5, "22:59");
    eq(bonusAt(23, 0), 0, "23:00");
    eq(bonusAt(23, 59), 0, "23:59");
    /* Мусор — не бонус и не падение. */
    eq(w.eval('eveningBonusFor("не дата")'), 0, "мусор");
    eq(w.eval("eveningBonusFor(null)"), 0, "null");
    eq(w.eval("eveningBonusFor()"), 0, "без аргумента");

    /* Окна и начало вечера — константы в data.js. */
    eq(w.eval("EVENING_FROM"), "18:00", "начало вечера");
    eq(w.eval("JSON.stringify(EVENING_WINDOWS)"), JSON.stringify([{ until: "21:00", xp: 10 }, { until: "23:00", xp: 5 }]), "окна");
  });

  /* ═══════════ §2. ПОЯВЛЕНИЕ КАРТОЧКИ ═══════════ */

  test("вечерний план: карточка «Итоги дня» появляется с 18:00 и только в сегодняшнем дне", async () => {
    const { w } = await boot();
    const card = w.document.getElementById("eveningCard");
    ok(card, "карточки #eveningCard нет");

    setClock(w, 17, 59);
    await sleep(40);
    w.eval("renderEveningCard()");
    eq(card.hidden, true, "карточка видна до 18:00");

    setClock(w, 18, 0);
    await sleep(40);
    w.eval("renderEveningCard()");
    eq(card.hidden, false, "карточка не появилась в 18:00");
    const text = card.textContent.replace(/\s+/g, " ");
    ok(/Итоги дня/.test(text), "нет заголовка «Итоги дня»");
    /* Сводка: часы, XP, блоки, сундук — из существующих функций. */
    ok(/работы/.test(text) && /XP/.test(text) && /блоков/.test(text) && /сундук/i.test(text),
      `сводка неполная: ${text.slice(0, 160)}`);
    ok(card.querySelector("#planInput") && card.querySelector("#planBlock"), "нет поля плана и выбора блока");

    /* Чужой день — карточка скрыта. */
    w.eval("selectedDate = shiftDay(todayKey(), -1); renderAll()");
    await sleep(60);
    eq(card.hidden, true, "карточка видна в прошлом дне");
    w.eval("selectedDate = todayKey(); renderAll()");
    await sleep(60);
    eq(card.hidden, false, "карточка не вернулась на сегодня");
  });

  /* ═══════════ §3. БОНУС НЕ РАСТЁТ ═══════════ */

  test("вечерний план: переписывание не увеличивает бонус, at не двигается", async () => {
    const { w } = await boot();
    setClock(w, 19, 0);
    await sleep(40);
    giveMinutes(w);
    w.eval("renderEveningCard()");
    await sleep(40);

    await savePlan(w, "доделать форму заявки", "jobs");
    const first = JSON.parse(w.eval(`JSON.stringify(state.dayPlan[todayKey()])`));
    ok(first && first.text, "план не записался");
    eq(first.block, "jobs", "блок не записался");
    eq(w.eval(`eveningBonusFor(state.dayPlan[todayKey()].at)`), 10, "бонус за первую запись");

    /* Переписываем позже — at (а значит и бонус) не двигается. */
    setClock(w, 22, 30);
    await sleep(40);
    w.eval("renderEveningCard()");
    await sleep(40);
    await savePlan(w, "созвон и резюме", "interviews");
    const second = JSON.parse(w.eval(`JSON.stringify(state.dayPlan[todayKey()])`));
    eq(second.at, first.at, "at сдвинулся при переписывании");
    eq(second.text, "созвон и резюме", "текст не обновился");
    eq(second.block, "interviews", "блок не обновился");
    ok(second.editedAt !== first.editedAt, "editedAt не сдвинулся");
    eq(w.eval(`eveningBonusFor(state.dayPlan[todayKey()].at)`), 10, "бонус вырос/упал от переписывания");
    /* И в XP-расчёте бонус тот же. */
    eq(w.eval("__vpLevels.computeXp().parts.plan"), 10, "в XP ушёл не тот бонус");
  });

  /* ═══════════ §4. XP БЕЗ МИНУТ ═══════════ */

  test("вечерний план: без минут за день бонус не начисляется", async () => {
    const { w } = await boot();
    setClock(w, 19, 0);
    await sleep(40);
    w.eval("renderEveningCard()");
    await sleep(40);
    await savePlan(w, "план без работы", "ulbi");
    ok(w.eval("Boolean(state.dayPlan[todayKey()])"), "план не записался");
    eq(w.eval("hoursFor(todayKey()) > 0"), false, "минуты появились сами");
    eq(w.eval("__vpLevels.computeXp().parts.plan"), 0, "бонус начислен без минут");

    /* С минутами — появляется. */
    giveMinutes(w);
    eq(w.eval("__vpLevels.computeXp().parts.plan"), 10, "бонус не появился при минутах");
    eq(w.eval("__vpLevels.computeXp().stats.plans"), 1, "план не посчитан в статистике");
  });

  /* ═══════════ §4б. КОРОТКИЙ ПЛАН НЕ ПИШЕТСЯ ═══════════ */

  test("вечерний план: короче 3 символов не записывается и говорит, что написать", async () => {
    const { w } = await boot();
    setClock(w, 19, 0);
    await sleep(40);
    giveMinutes(w);
    w.eval("renderEveningCard()");
    await sleep(40);

    /* Собираем тосты, чтобы увидеть, что человеку сказали. */
    w.eval(`(function(){
      window.__toasts = [];
      const real = window.toast;
      window.toast = function (msg) { window.__toasts.push(String(msg)); if (typeof real === "function") return real.apply(this, arguments); };
    })()`);

    const save = (text) => {
      w.eval(`(function(){
        window.__toasts = [];
        const i = document.getElementById("planInput");
        if (i) i.value = ${JSON.stringify(text)};
        const btn = document.querySelector("[data-plan-save]");
        if (btn) btn.click();
      })()`);
    };

    /* Пусто, один символ, два символа — не план. */
    for (const bad of ["", "о", "ок", "   ", "ок ", "\n\n"]) {
      w.eval("state.dayPlan = {}");
      save(bad);
      await sleep(40);
      eq(w.eval("Object.keys(state.dayPlan).length"), 0, `записался план из «${bad}»`);
      eq(w.eval("__toasts.join('|')"), "Напиши главное на завтра", `нет тоста на «${bad}»`);
    }

    /* Ровно три символа — уже план. */
    save("три");
    await sleep(60);
    eq(w.eval("Object.keys(state.dayPlan).length"), 1, "план из трёх символов не записался");
    eq(w.eval(`state.dayPlan[todayKey()].text`), "три", "записался не тот текст");
    eq(w.eval("__toasts.join('|')"), "План на завтра записан", "нет подтверждения записи");

    /* Края обрезаются: « ок » — это два символа, не план. */
    w.eval("state.dayPlan = {}");
    save("  ок  ");
    await sleep(40);
    eq(w.eval("Object.keys(state.dayPlan).length"), 0, "пробелы засчитались за символы");
  });

  /* ═══════════ §5. СЛИЯНИЕ ═══════════ */

  test("вечерний план: mergeDayPlan — ранний at, текст по позднему editedAt, localWon", async () => {
    const { w } = await boot();
    const run = (local, remote) => JSON.parse(w.eval(`JSON.stringify(mergeDayPlan(${JSON.stringify(local)}, ${JSON.stringify(remote)}))`));
    const day = "2026-11-14";
    const rec = (text, block, at, editedAt) => ({ text, block, at, editedAt });

    /* Локальный at раньше, editedAt позже — берём ранний at и локальный текст. */
    let r = run(
      { [day]: rec("локальный текст", "ulbi", "2026-11-14T19:00:00Z", "2026-11-14T22:00:00Z") },
      { [day]: rec("серверный текст", "jobs", "2026-11-14T20:00:00Z", "2026-11-14T20:30:00Z") }
    );
    eq(r.merged[day].at, "2026-11-14T19:00:00Z", "at должен быть самым ранним");
    eq(r.merged[day].text, "локальный текст", "текст не от более позднего editedAt");
    eq(r.merged[day].block, "ulbi", "блок не от более позднего editedAt");
    eq(r.localWon, true, "не отмечено, что локальное надо дослать");

    /* Теперь серверный editedAt позже — текст с сервера, at всё ещё ранний локальный. */
    r = run(
      { [day]: rec("локальный", "ulbi", "2026-11-14T19:00:00Z", "2026-11-14T20:00:00Z") },
      { [day]: rec("серверный", "jobs", "2026-11-14T20:00:00Z", "2026-11-14T22:00:00Z") }
    );
    eq(r.merged[day].text, "серверный", "текст не от серверной последней правки");
    eq(r.merged[day].block, "jobs", "блок не от серверной последней правки");
    eq(r.merged[day].at, "2026-11-14T19:00:00Z", "at потерял раннее локальное значение");

    /* Сервер даты не знает — локальный план досылаем. */
    r = run({ [day]: rec("только у меня", "ulbi", "2026-11-14T19:00:00Z", "2026-11-14T19:00:00Z") }, {});
    eq(r.merged[day].text, "только у меня", "локальный план потерялся");
    eq(r.localWon, true, "не сказали дослать локальный план");

    /* Старые даты не теряются. */
    r = run(
      { "2026-11-10": rec("старый", "ulbi", "2026-11-10T19:00:00Z", "2026-11-10T19:00:00Z") },
      { "2026-11-12": rec("серверный", "jobs", "2026-11-12T19:00:00Z", "2026-11-12T19:00:00Z") }
    );
    eq(Object.keys(r.merged).sort(), ["2026-11-10", "2026-11-12"], "потерялись даты");
  });

  /* ═══════════ §6. УТРО ═══════════ */

  test("вечерний план: утром «Старт дня» показывает план и запускает блок из плана", async () => {
    const { w } = await boot();
    setClock(w, 9, 0);
    await sleep(40);
    /* Часы сдвинули — карточку надо перерисовать: иначе в кнопке останется
       блок, который расписание давало в настоящий момент запуска теста. */
    w.eval("renderStartCard()");
    await sleep(60);

    /* Плана нет — работает обычное расписание. */
    const card = w.document.getElementById("startCard");
    ok(!/Главное сегодня/.test(card.textContent), "план показан, хотя его не было");
    const bySchedule = card.querySelector("[data-start-timer]");
    ok(bySchedule, "нет кнопки таймера");
    const scheduleBlock = bySchedule.dataset.startTimer;
    ok(scheduleBlock, "кнопка без блока");

    /* Вчера записали план с ДРУГИМ блоком — какой блок даёт расписание,
       зависит от часа, поэтому берём первый не совпадающий. */
    const planBlock = w.eval(`BLOCKS.map((b) => b.id).find((id) => id !== ${JSON.stringify(scheduleBlock)})`);
    ok(planBlock && planBlock !== scheduleBlock, "нет блока, отличного от расписания");
    const yesterday = w.eval("shiftDay(todayKey(), -1)");
    w.eval(`state.dayPlan[${JSON.stringify(yesterday)}] = {
      text: "разобрать две задачи",
      block: ${JSON.stringify(planBlock)},
      at: new Date(Date.now() - 12 * 3600 * 1000).toISOString(),
      editedAt: new Date(Date.now() - 12 * 3600 * 1000).toISOString(),
    }`);
    w.eval("renderStartCard()");
    await sleep(80);

    const text = card.textContent.replace(/\s+/g, " ");
    ok(/Главное сегодня:/.test(text), "утром нет строки плана");
    ok(text.includes("разобрать две задачи"), `в строке плана не тот текст: ${text.slice(0, 160)}`);

    const btn = card.querySelector("[data-start-timer]");
    ok(btn, "нет кнопки таймера с планом");
    eq(btn.dataset.startTimer, planBlock, "кнопка не взяла блок из плана");

    /* Кнопка запускает именно блок из плана, а не блок расписания. */
    btn.click();
    await sleep(250);
    eq(w.eval(`Boolean(timerFor(todayKey(), ${JSON.stringify(planBlock)}))`), true,
      "таймер не запустился по блоку из плана");
    eq(w.eval(`Boolean(timerFor(todayKey(), ${JSON.stringify(scheduleBlock)}))`), false,
      "запустился блок расписания вместо плана");
    eq(w.eval("runningTimers().length"), 1, "запустилось больше одного таймера");
  });

  /* ═══════════ §7. СИНХРОНИЗАЦИЯ ═══════════ */

  test("вечерний план: отправка содержит day_plan, pull подтягивает и досылает своё", async () => {
    const { server, w } = await boot({ latency: 20 });
    setClock(w, 19, 0);
    await sleep(600);
    const day = w.eval("todayKey()");
    giveMinutes(w);
    /* Локальная запись — на час раньше по часам окна. */
    w.eval(`(function(){
      const t = new Date(Date.now() - 3600 * 1000).toISOString();
      state.dayPlan = { ${JSON.stringify(day)}: { text: "доделать форму", block: "jobs", at: t, editedAt: t } };
    })()`);

    /* Отправка. */
    w.eval("pushSettings({ force: true })");
    await sleep(400);
    const pushes = server.S.calls.filter((c) => c.name === "settings.upsert");
    ok(pushes.length, "настройки не отправились");
    const row = Array.isArray(pushes[pushes.length - 1].rows) ? pushes[pushes.length - 1].rows[0] : pushes[pushes.length - 1].rows;
    ok(row.day_plan && typeof row.day_plan === "object", "в отправке нет day_plan");
    eq(row.day_plan[day].text, "доделать форму", "уехал не тот план");

    /* Приём: на сервере план с более ранним at и свежим editedAt. */
    server.S.settings = {
      user_id: "u1", week: 1, schedule_view: "detail", achievements: {}, leetcode: [], namaz: {}, namaz_on: true, gym: {},
      day_start_at: {}, rewards: { items: [], itemsAt: 0, opened: {} },
      day_plan: { [day]: {
        text: "серверный план", block: "leetcode",
        /* Время строим от часов окна (они сдвинуты на 19:00), а не от
           Date.now(): в полночь по UTC разница съедала часы и знак менялся.
           at раньше локального, editedAt позже — сервер правил последним. */
        at: new Date(w.eval("Date.now()") - 6 * 3600 * 1000).toISOString(),
        editedAt: new Date(w.eval("Date.now()") - 60 * 1000).toISOString(),
      } },
    };
    w.eval("pullSettings()");
    await sleep(500);
    eq(w.eval(`state.dayPlan[${JSON.stringify(day)}].text`), "серверный план", "свежий серверный текст не подтянулся");
    eq(w.eval(`state.dayPlan[${JSON.stringify(day)}].block`), "leetcode", "блок не подтянулся с сервера");

    /* Свой план свежее — досылаем. */
    const before = server.S.calls.filter((c) => c.name === "settings.upsert").length;
    w.eval(`(function(){
      const d = todayKey();
      state.dayPlan[d] = { text: "мой новый план", block: "ulbi",
        at: state.dayPlan[d].at, editedAt: new Date(Date.now() + 60000).toISOString() };
    })()`);
    w.eval("pullSettings()");
    for (let i = 0; i < 30 && server.S.calls.filter((c) => c.name === "settings.upsert").length <= before; i++) await sleep(100);
    ok(server.S.calls.filter((c) => c.name === "settings.upsert").length > before, "свой план не дослан");
    const last = server.S.calls.filter((c) => c.name === "settings.upsert").pop();
    const lastRow = Array.isArray(last.rows) ? last.rows[0] : last.rows;
    eq(lastRow.day_plan[day].text, "мой новый план", "дослали не свой план");
  });

  /* ═══════════ §8. ЗАПАСНОЙ ПУТЬ ═══════════ */

  test("вечерний план: база без колонки day_plan — настройки уходят, остальное не ломается", async () => {
    const { server, w } = await boot({ latency: 20 });
    await sleep(500);
    server.S.noDayPlanColumn = true;

    w.eval(`(function(){
      state.gym = { 1: { mon: true } };
      state.dayPlan = { "2026-11-14": { text: "план", block: "ulbi", at: "2026-11-14T19:00:00.000Z", editedAt: "2026-11-14T19:00:00.000Z" } };
    })()`);
    const before = server.S.calls.filter((c) => c.name === "settings.upsert").length;
    w.eval("pushSettings({ force: true })");
    await sleep(800);

    const calls = server.S.calls.filter((c) => c.name === "settings.upsert").slice(before);
    ok(calls.length >= 2, `не было повтора без day_plan: ${calls.length} попыток`);
    const first = Array.isArray(calls[0].rows) ? calls[0].rows[0] : calls[0].rows;
    const second = Array.isArray(calls[1].rows) ? calls[1].rows[0] : calls[1].rows;
    ok("day_plan" in first, "первая попытка была без day_plan — запасной путь не проверен");
    eq("day_plan" in second, false, "повтор всё ещё содержит day_plan");

    /* Остальные настройки доехали, ошибку пользователю не показали. */
    ok(server.S.settings, "настройки после повтора не сохранились");
    eq(server.S.settings.gym["1"].mon, true, "тренировки не доехали без колонки плана");
    eq(w.eval("lastAuthError") || "", "", "пользователю показали ошибку из-за колонки day_plan");
  });
}

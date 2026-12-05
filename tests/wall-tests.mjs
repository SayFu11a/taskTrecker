/* Тесты «Стены прогресса»: цвет клетки на границах, дни из будущего,
   календарь недель жизни, слияние даты рождения и её синхронизация.

   Гоняют настоящий код (index.html + app.js + levels.js + wall.js в jsdom). */

export function register({ test, eq, ok, boot, sleep }) {
  /* Подложить XP в конкретный день. XP не пишем напрямую (его считает
     levels.js) — даём минуты, а счётчик XP потом берём из byDay. */
  const seedMinutes = (w, key, minutes) => {
    w.eval(`(function(){
      state.hours = state.hours || {};
      state.hours[${JSON.stringify(key)}] = { ulbi: { min: ${minutes}, minAt: 1 } };
      if (window.__vpLevels) __vpLevels.computeXp();
    })()`);
  };

  /* Сколько XP даёт минуты в этот день — по реальному расчёту levels.js. */
  const xpOf = (w, key) => Number(w.eval(`(__vpLevels.computeXp().byDay[${JSON.stringify(key)}] || 0)`));
  const goalOf = (w, key) => Number(w.eval(`__vpLevels.DAILY_GOAL[modeFor(${JSON.stringify(key)})] || 150`));
  const cellClass = (w, key) => {
    const root = w.document.getElementById("wallCard");
    const cell = root && root.querySelector(`[data-wall-day="${key}"]`);
    return cell ? cell.className : null;
  };

  /* Открыть «Прогресс» — карточка строится именно там. */
  const openProgress = async (w) => {
    w.eval("switchTab('progress')");
    await sleep(120);
    w.eval("renderWall()");
    await sleep(80);
  };

  /* ═══════════ §1. ЦВЕТ КЛЕТКИ НА ГРАНИЦАХ ═══════════ */

  test("стена: цвет клетки на границах — 0, меньше половины, ровно половина, цель", async () => {
    const { w } = await boot();
    /* Чистые пороги проверяем на самой функции: так границы не зависят
       от того, сколько XP даёт минута в текущей модели. */
    const lvl = (xp, goal) => w.eval(`wallLevel(${xp}, ${goal})`);
    eq(lvl(0, 150), "wall-0", "ноль XP");
    eq(lvl(1, 150), "wall-1", "1 XP");
    eq(lvl(74, 150), "wall-1", "74 из 150");
    eq(lvl(75, 150), "wall-2", "ровно половина (75) должна быть фиолетовой");
    eq(lvl(149, 150), "wall-2", "чуть меньше цели");
    eq(lvl(150, 150), "wall-3", "ровно цель — золото");
    eq(lvl(400, 150), "wall-3", "выше цели");
    /* Цель дня своя у каждого режима. */
    eq(lvl(30, 60), "wall-2", "половина плохого дня (30 из 60)");
    eq(lvl(29, 60), "wall-1", "чуть меньше половины плохого дня");
    eq(lvl(125, 250), "wall-2", "половина хорошего дня");
    /* Нулевая цель — не делим на ноль. */
    eq(lvl(10, 0), "wall-1", "цель 0");

    /* И на реальной карточке: клетки красятся по своим дням. */
    const { w: w2 } = await boot();
    const today = w2.eval("todayKey()");
    await openProgress(w2);
    eq(cellClass(w2, today), "wall-cell wall-0", "сегодня без работы не серая");
    /* Ставим ровно цель минутами — и проверяем, что клетка золотая. */
    const perMinute = w2.eval("__vpLevels.RULES.perMinute");
    const goal = goalOf(w2, today);
    seedMinutes(w2, today, Math.ceil(goal / perMinute));
    await openProgress(w2);
    eq(cellClass(w2, today), "wall-cell wall-3", `не золотая при ${xpOf(w2, today)} XP из ${goal}`);
  });

  /* ═══════════ §2. БУДУЩИЕ ДНИ ═══════════ */

  test("стена: дней из будущего нет, сетка заканчивается текущей неделей", async () => {
    const { w } = await boot();
    const today = w.eval("todayKey()");
    await openProgress(w);
    const root = w.document.getElementById("wallCard");

    /* Ни одной клетки с датой больше сегодняшней. */
    const dates = [...root.querySelectorAll("[data-wall-day]")].map((c) => c.dataset.wallDay);
    ok(dates.length > 300, `клеток слишком мало: ${dates.length}`);
    eq(dates.filter((d) => d > today), [], "есть дни из будущего");

    /* Всего 53 недели × 7 дней; будущее занимает остаток последней недели.
       Считаем только клетки сетки: в легенде под картой ещё четыре образца. */
    eq(root.querySelectorAll(".wall-week").length, 53, "не 53 недели");
    eq(root.querySelectorAll(".wall-grid .wall-cell").length, 53 * 7, "не 53 × 7 клеток");
    const futureCells = root.querySelectorAll(".wall-future").length;
    const wd = (new Date().getDay() + 6) % 7; // понедельник = 0
    eq(futureCells, 6 - wd, "будущее занимает не остаток недели");
    ok(root.querySelector(".wall-week-now"), "текущая неделя не отмечена");

    /* Сегодня — последняя доступная клетка, и она в последней неделе. */
    const last = dates[dates.length - 1];
    eq(last, today, "сетка не заканчивается сегодняшним днём");
  });

  /* ═══════════ §3. НЕДЕЛИ ЖИЗНИ ═══════════ */

  test("стена: прожито недель считается по дате рождения и не болтает о смерти", async () => {
    const { w } = await boot();
    /* Чистый счёт: ровно 30 недель от рождения, потом год с лишним. */
    eq(w.eval(`lifeWeeksLived("2026-01-05", "2026-08-03")`), 30, "30 недель");
    eq(w.eval(`lifeWeeksLived("2026-08-03", "2026-08-03")`), 0, "в день рождения — 0");
    eq(w.eval(`lifeWeeksLived("2026-08-04", "2026-08-03")`), 0, "дата рождения в будущем");
    eq(w.eval(`lifeWeeksLived("", "2026-08-03")`), 0, "без даты");
    eq(w.eval(`lifeWeeksLived("2026-02-30", "2026-08-03")`), 0, "несуществующая дата");
    /* Верхняя граница — 90 × 52. */
    eq(w.eval(`lifeWeeksLived("1900-01-01", "2026-08-03")`), 90 * 52, "счёт не ограничен 90 годами");

    /* Календарь: 90 строк по 52 клетки, прожитые закрашены, текущая одна. */
    w.eval("switchTab('profile')");
    await sleep(150);
    w.eval("renderLife()");
    await sleep(80);
    const card = w.document.getElementById("lifeCard");
    ok(card, "карточки жизни нет в профиле");
    ok(/Введи дату рождения/.test(card.textContent), "без даты нет приглашения");
    ok(!card.querySelector(".life-row"), "сетка нарисована без даты");

    /* Вводим дату через настоящий интерфейс. */
    const born = "1995-06-15";
    w.eval(`document.getElementById("lifeBirth").value = ${JSON.stringify(born)}`);
    w.eval(`document.querySelector("[data-life-save]").click()`);
    await sleep(150);

    const grid = w.eval(`JSON.stringify(lifeGrid(${JSON.stringify(born)}, todayKey()))`);
    const parsed = JSON.parse(grid);
    eq(parsed.total, 90 * 52, "всего недель");
    eq(parsed.years.length, 90, "не 90 лет");
    eq(parsed.years[0].length, 52, "в году не 52 недели");
    ok(parsed.lived > 1500, `прожито подозрительно мало: ${parsed.lived}`);

    const card2 = w.document.getElementById("lifeCard");
    eq(card2.querySelectorAll(".life-row").length, 90, "строк не 90");
    eq(card2.querySelectorAll(".life-lived").length, parsed.lived, "закрашено не столько, сколько прожито");
    eq(card2.querySelectorAll(".life-now").length, 1, "текущая неделя не одна");
    ok(card2.textContent.includes(`Прожито недель: ${parsed.lived}`), "нет счётчика недель");
    /* Ни слова про «осталось жить». */
    ok(!/осталось жить|осталось недель|смерт|умр[её]/i.test(card2.textContent), "появились слова про смерть");

    /* Неверная дата не стирает сохранённую. */
    w.eval(`state.life.birth = ${JSON.stringify(born)}; state.life.at = 1`);
    const bad = w.eval(`JSON.stringify(writeLife(""))`);
    ok(/invalid/.test(bad), "пустое поле при сохранённой дате не считается ошибкой");
    eq(w.eval("state.life.birth"), born, "дата стёрлась от пустого поля");
    ok(/invalid/.test(w.eval(`JSON.stringify(writeLife("2026-02-30"))`)), "30 февраля принято");
  });

  /* ═══════════ §4. СЛИЯНИЕ ═══════════ */

  test("стена: mergeLife — побеждает более позднее at, localWon ведёт к досылке", async () => {
    const { w } = await boot();
    const run = (local, remote) =>
      JSON.parse(w.eval(`JSON.stringify(mergeLife(${JSON.stringify(local)}, ${JSON.stringify(remote)}))`));

    /* Сервер свежее — берём его, досылать нечего. */
    let r = run({ birth: "1995-06-15", at: 100 }, { birth: "1994-01-02", at: 200 });
    eq(r.merged.birth, "1994-01-02", "не взяли серверную дату");
    eq(r.localWon, false, "серверную дату собрались досылать");

    /* Наша свежее — берём нашу и досылаем. */
    r = run({ birth: "1995-06-15", at: 300 }, { birth: "1994-01-02", at: 200 });
    eq(r.merged.birth, "1995-06-15", "не взяли свою дату");
    eq(r.localWon, true, "свою свежую дату не досылаем");

    /* Только у нас — досылаем. Только на сервере — берём. */
    r = run({ birth: "1995-06-15", at: 10 }, {});
    eq(r.merged.birth, "1995-06-15", "своя дата потерялась");
    eq(r.localWon, true, "свою дату не досылаем");
    r = run({}, { birth: "1994-01-02", at: 20 });
    eq(r.merged.birth, "1994-01-02", "серверная дата потерялась");
    eq(r.localWon, false, "серверную дату собрались досылать");

    /* Ни у кого нет — пусто и не падаем. */
    r = run({}, {});
    eq(r.merged.birth, "", "без дат появилась дата");
    eq(r.localWon, false, "пустое собрались досылать");

    /* Равное at — побеждает наша: иначе pull перетирал бы её каждый раз. */
    r = run({ birth: "1995-06-15", at: 100 }, { birth: "1994-01-02", at: 100 });
    eq(r.merged.birth, "1995-06-15", "при равном at не наша");

    /* Мусор вместо даты не считается датой. */
    r = run({ birth: "не дата", at: 100 }, { birth: "1994-01-02", at: 50 });
    eq(r.merged.birth, "1994-01-02", "мусор перебил настоящую дату");
  });

  /* ═══════════ §5. СИНХРОНИЗАЦИЯ ═══════════ */

  test("стена: дата рождения уходит в settings.life и приходит обратно", async () => {
    const { server, w } = await boot({ latency: 20 });
    await sleep(600);

    /* Отправка. */
    w.eval(`(function(){
      state.life = { birth: "1995-06-15", at: 1796480753487 };
    })()`);
    w.eval("pushSettings({ force: true })");
    await sleep(400);
    const pushes = server.S.calls.filter((c) => c.name === "settings.upsert");
    ok(pushes.length, "настройки не отправились");
    const row = Array.isArray(pushes[pushes.length - 1].rows) ? pushes[pushes.length - 1].rows[0] : pushes[pushes.length - 1].rows;
    ok(row.life && typeof row.life === "object", "в отправке нет life");
    eq(row.life.birth, "1995-06-15", "уехала не та дата");

    /* Приём: на сервере дата свежее — берём её. */
    server.S.settings = {
      user_id: "u1", week: 1, schedule_view: "detail", achievements: {}, leetcode: [], namaz: {}, namaz_on: true, gym: {},
      day_start_at: {}, rewards: { items: [], itemsAt: 0, opened: {} }, day_plan: {},
      life: { birth: "1990-03-03", at: 1796480753000 + 1000 },
    };
    w.eval("pullSettings()");
    await sleep(400);
    eq(w.eval("state.life.birth"), "1990-03-03", "свежая серверная дата не подтянулась");

    /* Приём: наша свежее — надо дослать. */
    const before = server.S.calls.filter((c) => c.name === "settings.upsert").length;
    w.eval(`state.life = { birth: "1995-06-15", at: 1796480753000 + 999999 }`);
    w.eval("pullSettings()");
    for (let i = 0; i < 30 && server.S.calls.filter((c) => c.name === "settings.upsert").length <= before; i++) await sleep(100);
    ok(server.S.calls.filter((c) => c.name === "settings.upsert").length > before, "своя свежая дата не дослана");
    const last = server.S.calls.filter((c) => c.name === "settings.upsert").pop();
    const lastRow = Array.isArray(last.rows) ? last.rows[0] : last.rows;
    eq(lastRow.life.birth, "1995-06-15", "дослали не свою дату");
  });

  /* ═══════════ §6. БАЗА БЕЗ КОЛОНКИ ═══════════ */

  test("стена: база без колонки life — настройки уходят, остальное не ломается", async () => {
    const { server, w } = await boot({ latency: 20 });
    await sleep(500);
    server.S.noLifeColumn = true;

    w.eval(`(function(){
      state.gym = { 1: { mon: true } };
      state.life = { birth: "1995-06-15", at: 1796480753487 };
    })()`);
    const before = server.S.calls.filter((c) => c.name === "settings.upsert").length;
    w.eval("pushSettings({ force: true })");
    await sleep(900);

    const calls = server.S.calls.filter((c) => c.name === "settings.upsert").slice(before);
    ok(calls.length >= 2, `не было повтора без life: ${calls.length} попыток`);
    const first = Array.isArray(calls[0].rows) ? calls[0].rows[0] : calls[0].rows;
    const second = Array.isArray(calls[1].rows) ? calls[1].rows[0] : calls[1].rows;
    ok("life" in first, "первая попытка была без life — запасной путь не проверен");
    eq("life" in second, false, "повтор всё ещё содержит life");

    /* Остальные настройки доехали, ошибку пользователю не показали. */
    ok(server.S.settings, "настройки после повтора не сохранились");
    eq(server.S.settings.gym["1"].mon, true, "тренировки не доехали без колонки life");
    eq(w.eval("lastAuthError") || "", "", "пользователю показали ошибку из-за колонки life");
  });
}

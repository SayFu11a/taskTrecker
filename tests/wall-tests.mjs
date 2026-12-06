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

  /* ═══════════ §4. ЭПОХИ ═══════════ */

  test("стена: эпохи красят недели от своего начала, границы и перекрытие верные", async () => {
    const { w } = await boot();
    /* Три эпохи подряд: школа → универ → работа. */
    w.eval(`state.life = { birth: "1995-06-15", at: 1, epochs: { items: [
      { id: "a", name: "школа",  start: "2001-09-01", color: "c1" },
      { id: "b", name: "универ", start: "2013-09-01", color: "c3" },
      { id: "c", name: "работа", start: "2020-02-01", color: "c6" },
    ], at: 2 }, marks: { items: [], at: 0 } }; lifeState()`);
    const epochOn = (d) => w.eval(`(function(){ const r = epochAt(${JSON.stringify(d)}); return r ? r.epoch.name : null; })()`);

    /* Границы: эпоха начинается в свой день и держится до дня перед следующей. */
    eq(epochOn("2001-08-31"), null, "день до первой эпохи покрашен");
    eq(epochOn("2001-09-01"), "школа", "первый день эпохи не покрашен");
    eq(epochOn("2013-08-31"), "школа", "последний день школы");
    eq(epochOn("2013-09-01"), "универ", "первый день универа");
    eq(epochOn("2020-01-31"), "универ", "последний день универа");
    eq(epochOn("2020-02-01"), "работа", "первый день работы");
    eq(epochOn("2026-12-05"), "работа", "последняя эпоха тянется до сегодня");

    /* Перекрытие: вторая эпоха начинается внутри первой — первая обрезается. */
    w.eval(`state.life.epochs.items.push({ id: "d", name: "подработка", start: "2015-03-01", color: "c5" }); lifeState()`);
    eq(epochOn("2015-02-28"), "универ", "до перекрытия");
    eq(epochOn("2015-03-01"), "подработка", "перекрытие не сработало");
    eq(epochOn("2019-12-31"), "подработка", "перекрытие не держится");
    eq(epochOn("2020-02-01"), "работа", "после перекрытия");

    /* Одно начало на две эпохи — побеждает последняя добавленная,
       но сетка не падает и красит ровно один цвет. */
    w.eval(`state.life.epochs.items.push({ id: "e", name: "то же начало", start: "2020-02-01", color: "c7" }); lifeState()`);
    ok(["работа", "то же начало"].includes(epochOn("2020-02-01")), "одно начало сломало выбор");

    /* Будущее — бледное, прожитое — полным цветом. */
    w.eval(`state.life.epochs.items.push({ id: "f", name: "планы", start: "2030-01-01", color: "c8" }); lifeState()`);
    /* До перекрытия (2015-03-01) в силе ещё «универ» — c3. */
    eq(w.eval(`JSON.stringify(epochCell("2015-01-01", "2026-12-05"))`), JSON.stringify({ color: "c3", future: false }), "прошлое не полным цветом");
    eq(w.eval(`JSON.stringify(epochCell("2031-01-01", "2026-12-05"))`), JSON.stringify({ color: "c8", future: true }), "будущее не бледное");

    /* И на реальной сетке. Клетка — начало недели, поэтому цвет каждой
       недели считается по её понедельнику, а не по любому дню внутри:
       неделя, начавшаяся 2013-08-29, ещё «школа», хотя её конец уже в
       «универе». Это ожидаемо и легко проверяется по датам. */
    w.eval("switchTab('profile')");
    await sleep(150);
    w.eval("renderLife()");
    await sleep(120);
    const card = w.document.getElementById("lifeCard");
    const cells = JSON.parse(w.eval(`JSON.stringify(lifeGrid("1995-06-15", todayKey()).years.flat().map((c) => ({ key: c.key, epoch: c.epoch, future: c.future })))`));
    const colored = cells.filter((c) => c.epoch);
    ok(colored.length > 4000, `покрашено слишком мало недель: ${colored.length}`);

    /* Каждая клетка покрашена ровно по своему началу недели. Ожидание
       считаем одним вызовом, а не 4680 раз — иначе тест ползёт. */
    const expected = JSON.parse(w.eval(
      `JSON.stringify(${JSON.stringify(cells.map((c) => c.key))}.map((k) => { if (!k) return null; const r = epochAt(k); return r ? r.epoch.color : null; }))`
    ));
    const wrong = cells.filter((c, i) => c.epoch !== expected[i]);
    eq(wrong.length, 0, `клетки покрашены не по своему понедельнику: ${wrong.slice(0, 3).map((x) => x.key).join(", ")}`);

    /* Граница эпохи на сетке: неделя 2013-08-29 — ещё школа, 2013-09-05 — уже универ. */
    const at = (k) => cells.find((c) => c.key === k).epoch;
    eq(at("2013-08-29"), "c1", "последняя неделя школы покрашена не в её цвет");
    eq(at("2013-09-05"), "c3", "первая неделя универа покрашена не в её цвет");

    ok(card.querySelectorAll(".life-ep-future").length > 0, "нет бледных клеток будущего");
    const legend = [...card.querySelectorAll(".life-legend-item")].map((x) => x.textContent.trim());
    ok(legend.includes("школа") && legend.includes("планы"), `легенда неполная: ${legend.join(", ")}`);

    /* Эпоха без названия или с неверной датой не добавляется. */
    eq(w.eval(`addEpoch("", "2020-01-01", "c1")`), null, "эпоха без названия");
    eq(w.eval(`addEpoch("имя", "2020-02-30", "c1")`), null, "несуществующая дата");
    /* Лишний цвет из палитры уходит в первый. */
    w.eval(`addEpoch("серая", "2024-01-01", "нет-такого")`);
    const colors = w.eval(`JSON.stringify(lifeEpochs().map((e) => e.color))`);
    ok(colors.includes("c1"), "неизвестный цвет не заменён на первый");
  });

  /* ═══════════ §5. ВЕХИ ═══════════ */

  test("стена: веха встаёт на свою неделю жизни и показывает текст по нажатию", async () => {
    const { w } = await boot();
    const birth = "1995-06-15";
    w.eval(`state.life = { birth: ${JSON.stringify(birth)}, at: 1, epochs: { items: [], at: 0 }, marks: { items: [], at: 0 } }; lifeState()`);

    /* Позиция по дате: ровно неделя от рождения, год и день рождения. */
    /* Второй аргумент — дата рождения; по умолчанию та, что в состоянии.
       Раньше хелпер принимал только дату, и проверка «без даты рождения»
       молча считала недели от нормальной даты. */
    const week = (d, b = birth) =>
      w.eval(`markWeekIndex(${JSON.stringify(d)}, ${b === undefined ? "undefined" : JSON.stringify(b)})`);
    eq(week(birth), 0, "день рождения — нулевая неделя");
    eq(week("1995-06-21"), 0, "6 дней — ещё нулевая неделя");
    eq(week("1995-06-22"), 1, "7 дней — первая неделя");
    eq(week("1996-06-15"), 52, "ровно год — 52 недели");
    /* 31 год — это не ровно 31 × 52: високосные дни дают лишние недели.
       Считаем точно: 11323 дня с рождения. */
    eq(week("2026-06-15"), 1617, "31 год — 1617 недель");
    eq(week("1995-06-14"), null, "дата до рождения");
    eq(week("2020-01-01", "не дата"), null, "неверная дата рождения");
    eq(week("2020-01-01", ""), null, "пустая дата рождения");
    eq(w.eval(`markWeekIndex("2020-01-01")`), null, "дата рождения не передана");

    /* Добавление: текст длиннее 60 обрезается, пустое не проходит,
       точный дубль не плодится. */
    const long = "я".repeat(80);
    w.eval(`addMark("2021-03-01", ${JSON.stringify(long)})`);
    eq(w.eval(`state.life.marks.items[0].text.length`), 60, "текст не обрезан до 60");
    eq(w.eval(`addMark("2021-03-01", "   ")`), null, "пустая веха добавилась");
    w.eval(`addMark("2021-03-01", ${JSON.stringify(long)})`);
    eq(w.eval(`state.life.marks.items.length`), 1, "точный дубль добавился второй раз");

    /* На сетке: ровно один кружок, на клетке нужной недели. */
    w.eval("switchTab('profile')");
    await sleep(150);
    w.eval("renderLife()");
    await sleep(120);
    const card = w.document.getElementById("lifeCard");
    eq(card.querySelectorAll(".life-mark").length, 1, "кружок вехи не один");
    eq(card.querySelector(".life-mark").dataset.markWeek, "1341", "кружок не на своей неделе");

    /* Нажатие на кружок показывает текст. */
    w.eval(`(function(){ window.__toasts = []; const real = window.toast;
      window.toast = function (m) { window.__toasts.push(String(m)); if (typeof real === "function") return real.apply(this, arguments); };
    })()`);
    w.eval(`document.querySelector(".life-mark").click()`);
    await sleep(80);
    ok(w.eval("__toasts.join(' | ')").includes("2021-03-01"), "нажатие не показало текст вехи");

    /* Удаление через кнопку в списке. */
    w.eval(`document.querySelector("[data-mark-del]").click()`);
    await sleep(200);
    eq(w.eval(`state.life.marks.items.length`), 0, "веха не удалилась");
    eq(w.document.getElementById("lifeCard").querySelectorAll(".life-mark").length, 0, "кружок остался после удаления");
  });

  /* ═══════════ §6. СЛИЯНИЕ ═══════════ */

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

    /* ── три части живут независимо: у каждой своё at ── */
    const epochA = { id: "e1", name: "моя", start: "2020-01-01", color: "c3" };
    const epochB = { id: "e2", name: "серверная", start: "2021-01-01", color: "c6" };
    const markA = { id: "m1", date: "2021-03-01", text: "мой оффер" };
    const markB = { id: "m2", date: "2022-03-01", text: "серверный оффер" };

    /* Дата рождения наша свежее, эпохи серверные свежее, вехи наши свежее:
       каждое поле должно решиться само по себе. */
    r = run(
      { birth: "1995-06-15", at: 900, epochs: { items: [epochA], at: 100 }, marks: { items: [markA], at: 800 } },
      { birth: "1994-01-02", at: 500, epochs: { items: [epochB], at: 200 }, marks: { items: [markB], at: 300 } }
    );
    eq(r.merged.birth, "1995-06-15", "дата рождения не по своему at");
    eq(r.merged.epochs.items.map((e) => e.name), ["серверная"], "эпохи не по своему at");
    eq(r.merged.marks.items.map((m) => m.text), ["мой оффер"], "вехи не по своему at");
    eq(r.localWon, true, "победа хотя бы в одном поле не отмечена");

    /* Побеждает сервер во всех трёх — досылать нечего. */
    r = run(
      { birth: "1995-06-15", at: 10, epochs: { items: [epochA], at: 20 }, marks: { items: [markA], at: 30 } },
      { birth: "1994-01-02", at: 40, epochs: { items: [epochB], at: 50 }, marks: { items: [markB], at: 60 } }
    );
    eq(r.merged.birth, "1994-01-02", "дата не серверная");
    eq(r.merged.epochs.items.map((e) => e.name), ["серверная"], "эпохи не серверные");
    eq(r.merged.marks.items.map((m) => m.text), ["серверный оффер"], "вехи не серверные");
    eq(r.localWon, false, "при полной победе сервера отметили localWon");

    /* Наше время позже только в эпохах — остальное берётся с сервера. */
    r = run(
      { birth: "1995-06-15", at: 10, epochs: { items: [epochA], at: 999 }, marks: { items: [], at: 0 } },
      { birth: "1994-01-02", at: 40, epochs: { items: [epochB], at: 50 }, marks: { items: [markB], at: 60 } }
    );
    eq(r.merged.birth, "1994-01-02", "дата не серверная");
    eq(r.merged.epochs.items.map((e) => e.name), ["моя"], "эпохи не наши");
    eq(r.merged.marks.items.map((m) => m.text), ["серверный оффер"], "вехи не серверные");
    eq(r.localWon, true, "победа в эпохах не отмечена");

    /* Равное at: наша версия, но серверные записи, которых у нас нет,
       не выбрасываем. */
    r = run(
      { birth: "1995-06-15", at: 100, epochs: { items: [epochA], at: 200 }, marks: { items: [], at: 0 } },
      { birth: "1994-01-02", at: 100, epochs: { items: [epochB], at: 200 }, marks: { items: [], at: 0 } }
    );
    eq(r.merged.birth, "1995-06-15", "при равном at не наша дата");
    eq(r.merged.epochs.items.map((e) => e.name).sort(), ["моя", "серверная"], "записи сервера потерялись при равном at");
  });

  /* ═══════════ §7. СТАРЫЕ ДАННЫЕ ═══════════ */

  test("стена: старые данные без epochs и marks остаются рабочими", async () => {
    const { w } = await boot();
    /* Так выглядела life в прошлой версии: только дата и время. */
    w.eval(`state.life = { birth: "1995-06-15", at: 1796480753487 }; lifeState()`);

    eq(w.eval(`JSON.stringify(lifeEpochs())`), "[]", "эпохи не пустые");
    eq(w.eval(`JSON.stringify(lifeMarks())`), "[]", "вехи не пустые");
    eq(w.eval(`state.life.birth`), "1995-06-15", "дата рождения потерялась");
    eq(w.eval(`state.life.at`), 1796480753487, "время рождения потерялось");
    eq(w.eval(`state.life.epochs.items.length`), 0, "у эпох нет пустого списка");
    eq(w.eval(`state.life.marks.items.length`), 0, "у вех нет пустого списка");

    /* Карточка рисуется, сетка на месте, форм не пугается. */
    w.eval("switchTab('profile')");
    await sleep(150);
    w.eval("renderLife()");
    await sleep(120);
    const card = w.document.getElementById("lifeCard");
    eq(card.querySelectorAll(".life-row").length, 90, "сетка без эпох не рисуется");
    ok(!card.querySelector(".life-legend"), "легенда эпох без эпох");
    ok(card.querySelector("[data-epoch-add]") && card.querySelector("[data-mark-add]"), "нет форм эпох и вех");

    /* Слияние со старыми данными с обеих сторон не падает и не теряет дату. */
    const r = JSON.parse(w.eval(`JSON.stringify(mergeLife({ birth: "1995-06-15", at: 100 }, { birth: "1995-06-15", at: 50 }))`));
    eq(r.merged.birth, "1995-06-15", "слияние старых данных потеряло дату");
    eq(r.merged.epochs.items, [], "у эпох не пустой список");
    eq(r.merged.marks.items, [], "у вех не пустой список");

    /* Мусор в полях не ломает карточку. */
    w.eval(`state.life = { birth: "1995-06-15", at: 1, epochs: { items: "не массив", at: "строка" }, marks: null }; lifeState()`);
    eq(w.eval(`state.life.epochs.items.length`), 0, "мусор в эпохах не вычищен");
    eq(w.eval(`state.life.marks.items.length`), 0, "мусор в вехах не вычищен");
  });

  /* ═══════════ §8. СИНХРОНИЗАЦИЯ ═══════════ */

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

  /* ═══════════ §9. БАЗА БЕЗ КОЛОНКИ ═══════════ */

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

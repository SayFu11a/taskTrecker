/* Тесты «Стены прогресса»: цвет клетки на границах, дни из будущего,
   календарь недель жизни, слияние даты рождения и её синхронизация.

   Гоняют настоящий код (index.html + app.js + levels.js + wall.js в jsdom). */

import { readFileSync } from "node:fs";

export function register({ test, eq, ok, boot, sleep }) {
  /* styles.css нужен в §17: проверить, что карточка правда занимает две
     колонки. Обвязка отдаёт read только части наборов, поэтому читаем
     сами — от того же корня, что и harness. */
  const readCss = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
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
    /* Верхняя граница — горизонт из настроек: по умолчанию 74 × 52. */
    eq(w.eval(`lifeWeeksLived("1900-01-01", "2026-08-03")`), 74 * 52, "счёт не ограничен горизонтом");
    /* Горизонт можно передать явно — им пользуются и сетка, и счётчики. */
    eq(w.eval(`lifeWeeksLived("1900-01-01", "2026-08-03", 90)`), 90 * 52, "явный горизонт не учтён");

    /* Календарь: 74 строки по 52 клетки, прожитые закрашены, текущая одна. */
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
    eq(parsed.total, 74 * 52, "всего недель");
    eq(parsed.years.length, 74, "не 74 года");
    eq(parsed.years[0].length, 52, "в году не 52 недели");
    ok(parsed.lived > 1500, `прожито подозрительно мало: ${parsed.lived}`);

    const card2 = w.document.getElementById("lifeCard");
    eq(card2.querySelectorAll(".life-row").length, 74, "строк не 74");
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
    /* epochCell теперь отдаёт и id эпохи — по нему наведение подсвечивает
       все её недели. Проверяем значимые поля, а не весь объект: иначе
       каждая новая деталь ломает тест. */
    const past = JSON.parse(w.eval(`JSON.stringify(epochCell("2015-01-01", "2026-12-05"))`));
    eq(past.color, "c3", "прошлое не полным цветом");
    eq(past.future, false, "прошлое помечено будущим");
    ok(typeof past.id === "string" && past.id, "у эпохи нет id для подсветки");
    const future = JSON.parse(w.eval(`JSON.stringify(epochCell("2031-01-01", "2026-12-05"))`));
    eq(future.color, "c8", "будущее не тем цветом");
    eq(future.future, true, "будущее не бледное");

    /* И на реальной сетке. Цвет клетки обязан совпадать с полосой эпохи:
       раньше он считался по дате начала недели, а полоса — по номеру
       недели, и на каждой границе клетка одного цвета попадала в рамку
       другой. Теперь правило одно. */
    w.eval("switchTab('profile')");
    await sleep(150);
    w.eval("renderLife()");
    await sleep(120);
    const card = w.document.getElementById("lifeCard");
    const cells = JSON.parse(w.eval(`JSON.stringify(lifeGrid("1995-06-15", todayKey()).years.flat().map((c) => ({ n: c.n, key: c.key, epoch: c.epoch, epochBand: c.epochBand, future: c.future })))`));
    const colored = cells.filter((c) => c.epoch);
    ok(colored.length > 3000, `покрашено слишком мало недель: ${colored.length}`);

    /* Каждая клетка совпадает со своей полосой: и цвет, и id. */
    const bandsJson = JSON.stringify(JSON.parse(w.eval(`JSON.stringify(lifeGrid("1995-06-15", todayKey()).bands)`)));
    const wrong = JSON.parse(w.eval(`(function(){
      const grid = lifeGrid("1995-06-15", todayKey());
      const bad = [];
      grid.years.flat().forEach((c) => {
        const b = lifeBandAtWeek(grid.bands, c.n);
        if ((b ? b.id : null) !== c.epochBand || (b ? b.color : null) !== c.epoch) bad.push(c.n);
      });
      return JSON.stringify(bad);
    })()`));
    eq(wrong.length, 0, `клетки не совпадают со своими полосами: ${wrong.slice(0, 5).join(", ")}`);

    /* Граница эпохи на сетке. Универ начинается в неделю, содержащую
       2013-09-01, — это неделя 950, и её начало (2013-08-29) ещё в августе.
       Клетка получает цвет универа: неделя принадлежит эпохе по номеру
       недели, а не по дате её понедельника. */
    const week = w.eval(`markWeekIndex("2013-09-01", "1995-06-15")`);
    const atWeek = (n) => cells.find((c) => c.n === n).epoch;
    eq(atWeek(week), "c3", "первая неделя универа покрашена не в его цвет");
    eq(atWeek(week - 1), "c1", "последняя неделя школы покрашена не в её цвет");
    ok(bandsJson.includes(`"from":${week}`), "полоса универа не начинается с его недели");

    ok(card.querySelectorAll(".life-ep-future").length > 0, "нет бледных клеток будущего");
    /* В легенде — эпохи, у которых на сетке есть недели. Будущая эпоха в
       пределах горизонта недели имеет (они бледные), поэтому в легенде
       тоже есть: иначе её цвет был бы на сетке, но не объяснён. А эпоха
       за горизонтом недель не имеет — и в легенду не попадает. */
    const legend = [...card.querySelectorAll(".life-legend-item")].map((x) => x.textContent.trim());
    ok(legend.includes("школа") && legend.includes("универ"), `легенда неполная: ${legend.join(", ")}`);
    ok(legend.includes("планы"), "в легенде нет будущей эпохи, у которой есть недели на сетке");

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
    eq(card.querySelectorAll(".life-row").length, 74, "сетка без эпох не рисуется");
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

  /* ═══════════ §10. РАСКЛАДКА ВЫНОСОК ═══════════ */

  test("стена: calloutLayout — подписи не налезают, зазор 6 px, выноски к своим неделям", async () => {
    const { w } = await boot();
    const rows = w.eval("JSON.stringify(Array.from({ length: 74 }, (_, y) => y * 18))");
    const layout = (items, cell = 16, opts = {}) =>
      JSON.parse(w.eval(`JSON.stringify(calloutLayout(${JSON.stringify(items)}, ${cell}, ${rows}, ${JSON.stringify(opts)}))`));
    const overlap = (a, b) => !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
    const pairs = (list) => {
      let n = 0;
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (overlap(list[i], list[j])) n++;
      return n;
    };

    /* Три вехи на соседних неделях — все попадают в одну строку и обязаны
       разъехаться вниз, а не лечь друг на друга. */
    const near = layout([
      { id: "a", week: 1341, text: "первый оффер и переезд в другой город" },
      { id: "b", week: 1341, text: "вторая веха в тот же день" },
      { id: "c", week: 1342, text: "третья веха" },
    ]);
    eq(near.length, 3, "потерялись подписи");
    eq(pairs(near), 0, "подписи налезают друг на друга");
    for (let i = 1; i < near.length; i++) {
      const gap = near[i].y - (near[i - 1].y + near[i - 1].h);
      ok(gap >= 6 - 1e-6, `зазор меньше 6 px: ${gap}`);
    }
    /* Подписи идут сверху вниз в порядке недель. */
    eq(near.map((p) => p.week).slice().sort((a, b) => a - b), near.map((p) => p.week), "порядок подписей не по неделям");

    /* Выноска заканчивается на клетке своей недели: X = центр недели,
       Y = центр строки. */
    const row = Math.floor(1341 / 52);
    const inRow = near.find((p) => p.week === 1341);
    eq(inRow.cy, row * 18 + 8, "выноска не по центру своей строки");
    eq(inRow.cx, (1341 % 52) * 18 + 8, "выноска не по центру своей недели");
    /* Со сдвигом сетки (gridX) линия идёт вправо, к клетке, а не влево
       за край — иначе выноска уезжала под ось возраста. */
    const shifted = layout([{ id: "s", week: 1341, text: "со сдвигом" }], 16, { gridX: 200 });
    eq(shifted[0].cx, 200 + (1341 % 52) * 18 + 8, "сдвиг сетки не учтён в X клетки");
    ok(shifted[0].line.x2 > shifted[0].line.x1, "линия ушла влево от подписи");
    eq(inRow.line.x1, inRow.x + inRow.w, "линия начинается не у подписи");
    eq(inRow.line.y1, inRow.y + inRow.h / 2, "линия начинается не по центру подписи");
    ok(inRow.line.x2 > inRow.line.x1, "линия идёт не к сетке");
    ok(inRow.ring >= 2, "кольцо меньше допустимого");

    /* Много вех в одном году: каждая следующая ниже предыдущей, наложений нет. */
    const many = layout(
      Array.from({ length: 12 }, (_, i) => ({ id: "m" + i, week: 520 + i, text: "событие номер " + i }))
    );
    eq(many.length, 12, "потерялись подписи среди многих");
    eq(pairs(many), 0, "подписи налезают при большом количестве");
    /* Выноски не проходят сквозь чужие подписи. */
    const crosses = (l, p) => w.eval(
      `segsCross(${JSON.stringify(l)}, {x1:${p.x},y1:${p.y},x2:${p.x + p.w},y2:${p.y}}) || ` +
        `segsCross(${JSON.stringify(l)}, {x1:${p.x + p.w},y1:${p.y},x2:${p.x + p.w},y2:${p.y + p.h}}) || ` +
        `segsCross(${JSON.stringify(l)}, {x1:${p.x + p.w},y1:${p.y + p.h},x2:${p.x},y2:${p.y + p.h}}) || ` +
        `segsCross(${JSON.stringify(l)}, {x1:${p.x},y1:${p.y + p.h},x2:${p.x},y2:${p.y}})`
    );
    let through = 0;
    many.forEach((p) => many.forEach((q) => { if (p !== q && crosses(p.line, q)) through++; }));
    eq(through, 0, `выноски проходят сквозь подписи: ${through}`);

    /* Кольцо вехи стоит ровно в центре своей клетки: иначе выноска
       «указывает» не туда, и это не видно в тестах раскладки. */
    const ringGeo = JSON.parse(w.eval(`(function(){
      const cell = 12, gap = 2, pitch = cell + gap, leftPad = 194, numH = 12;
      const week = markWeekIndex("2021-03-01", "1995-06-15");
      const layout = calloutLayout([{ id: "g", week, text: "оффер" }], cell,
        Array.from({ length: 74 }, (_, y) => numH + y * pitch), { xRight: 170, width: 170, gridX: leftPad });
      return JSON.stringify({ ring: layout[0], cell: { x: leftPad + (week % 52) * pitch, y: numH + Math.floor(week / 52) * pitch } });
    })()`));
    eq(ringGeo.ring.cx, ringGeo.cell.x + 6, "кольцо не по центру клетки по X");
    eq(ringGeo.ring.cy, ringGeo.cell.y + 6, "кольцо не по центру клетки по Y");

    /* Выноска в конце SVG доходит до клетки сетки, а не до оси возраста:
       gridX передаётся из отрисовки. */
    /* Вехи должны быть в состоянии: без них в SVG нет выносок. */
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: [], at: 0 }, marks: { items: [
      { id: "m1", date: "2021-03-01", text: "первый оффер" },
      { id: "m2", date: "2015-06-01", text: "стажировка" },
    ], at: 4 } }; lifeState()`);
    /* Выноски теперь появляются по наведению: линия и кольцо лежат в SVG
       всегда, но скрыты (opacity: 0) и проявляются классом life-hover.
       Проверяем и геометрию, и то, что связь «подпись → линия» есть. */
    const realHtml = w.eval(`lifeGraphHTML({ mode: "card", cell: 12, today: "2026-12-05" })`);
    const shiftMatch = /--life-left:(\d+)px/.exec(realHtml);
    ok(shiftMatch && Number(shiftMatch[1]) > 0, "в карточке нет левой зоны под выноски");
    const svgPart = realHtml.slice(realHtml.indexOf("<svg"), realHtml.indexOf("</svg>"));
    const lines = [...svgPart.matchAll(/<line class="life-callout-line" x1="([\d.]+)" y1="[\d.]+" x2="([\d.]+)"/g)].map((m) => [+m[1], +m[2]]);
    ok(lines.length > 0, "в SVG нет ни одной выноски");
    ok(lines.every(([a, b]) => b > a), `выноска идёт не к сетке: ${JSON.stringify(lines)}`);
    /* Кольцо в конце линии и точка внутри — на той же клетке. */
    const rings = [...svgPart.matchAll(/<circle class="life-callout-ring" cx="([\d.]+)" cy="([\d.]+)"/g)].map((m) => [+m[1], +m[2]]);
    eq(rings.length, lines.length, "колец не столько же, сколько выносок");
    ok(lines.every(([, x2], i) => Math.abs(rings[i][0] - x2) < 0.01), "кольцо не на конце выноски");

    /* Перенос: не больше трёх строк, длинное слово режется. */
    ok(many.every((p) => p.lines.length <= 3), "больше трёх строк в подписи");
    /* 60 знаков без пробелов режутся по 30: две строки, ни одна не шире. */
    const longWord = layout([{ id: "w", week: 100, text: "я".repeat(60) }]);
    ok(longWord[0].lines.length === 2, `длинное слово не перенесено: ${longWord[0].lines.length} строк`);
    ok(longWord[0].lines.every((l) => l.length <= 30), "строка подписи шире 30 знаков");
    /* Совсем длинный текст не выходит за три строки. */
    const huge = layout([{ id: "h", week: 300, text: "слово ".repeat(40) }]);
    eq(huge[0].lines.length, 3, "подпись длиннее трёх строк");

    /* Веха за пределами сетки (неделя больше строк) просто не рисуется. */
    eq(layout([{ id: "z", week: 74 * 52, text: "за горизонтом" }]).length, 0, "веха за горизонтом нарисована");
    /* Мусор вместо вех не ломает раскладку. */
    eq(layout([{ id: "x", week: -5, text: "до рождения" }]).length, 0, "веха до рождения нарисована");
    eq(layout([{ id: "y", text: "без недели" }]).length, 0, "веха без недели нарисована");
  });

  /* ═══════════ §11. ДИАПАЗОН ЭПОХИ ═══════════ */

  test("стена: подписи эпох — диапазон от начала до начала следующей, последняя до сегодня", async () => {
    const { w } = await boot();
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: [
      { id: "a", name: "школа",  start: "2001-09-01", color: "c1" },
      { id: "b", name: "универ", start: "2013-09-01", color: "c3" },
      { id: "c", name: "работа", start: "2020-02-01", color: "c6" },
    ], at: 3 }, marks: { items: [], at: 0 } }; lifeState()`);
    const model = JSON.parse(w.eval(`JSON.stringify(lifeGraphModel("1995-06-15", "2026-12-05", 74))`));
    eq(model.bands.map((b) => b.name), ["школа", "универ", "работа"], "эпохи не по порядку");

    /* Границы — полуинтервал [from, to): to это первая неделя, которая уже
       не эта эпоха. Школа кончается там, где начинается универ. Последняя
       эпоха тянется до КОНЦА СЕТКИ, а не до сегодняшней недели: её недели
       после сегодняшней всё равно её цвета, просто бледные (флаг future).
       Раньше диапазон обрезался на сегодня — и весь «хвост» жизни оставался
       без цвета, хотя размечен последней начавшейся эпохой. */
    const from = (name) => model.bands.find((b) => b.name === name).from;
    const to = (name) => model.bands.find((b) => b.name === name).to;
    eq(from("школа"), w.eval(`markWeekIndex("2001-09-01", "1995-06-15")`), "начало школы не по дате");
    eq(to("школа"), from("универ"), "школа и универ не стыкуются");
    eq(to("универ"), from("работа"), "универ и работа не стыкуются");
    eq(to("работа"), model.grid.total, "последняя эпоха не до конца сетки");
    eq(model.grid.total, 74 * 52, "горизонт не 74 года");
    /* Диапазон не выходит за сетку. */
    ok(model.bands.every((b) => b.from >= 0 && b.to <= model.grid.total), "диапазон эпохи за пределами сетки");
    /* Ниже сегодняшней недели в последней эпохе — бледные клетки. */
    const tail = model.grid.years.flat().filter((c) => c.n > w.eval(`markWeekIndex("2026-12-05", "1995-06-15")`));
    ok(tail.length > 0 && tail.every((c) => c.future), "хвост жизни не помечен будущим");
    ok(tail.every((c) => c.epochBand === "c"), "хвост жизни не последней эпохи");

    /* Эпоха, начавшаяся в будущем, но В ПРЕДЕЛАХ горизонта, полосу
       получает: её недели есть на сетке, просто ещё не наступили. Иначе
       человек, запланировавший эпоху, не увидел бы её вообще. А вот за
       горизонтом (дальше конца сетки) недель нет — и полосы тоже. */
    w.eval(`state.life.epochs.items.push({ id: "f", name: "планы", start: "2030-01-01", color: "c8" }); lifeState()`);
    const later = JSON.parse(w.eval(`JSON.stringify(lifeGraphModel("1995-06-15", "2026-12-05", 74))`));
    ok(later.bands.map((b) => b.name).includes("планы"), "эпоха из будущего в пределах горизонта не получила полосу");
    const planBand = later.bands.find((b) => b.name === "планы");
    eq(planBand.to, later.grid.total, "эпоха из будущего не тянется до конца сетки");
    const planCells = later.grid.years.flat().filter((c) => c.epochBand === "f");
    ok(planCells.length > 0 && planCells.every((c) => c.future), "недели будущей эпохи не помечены будущими");

    /* А за горизонтом — не получает: её недель на сетке нет. */
    w.eval(`state.life.epochs.items.push({ id: "far2", name: "далёкое", start: "2090-01-01", color: "c2" }); lifeState()`);
    const beyond = JSON.parse(w.eval(`JSON.stringify(lifeGraphModel("1995-06-15", "2026-12-05", 74).bands.map((b) => b.name))`));
    ok(!beyond.includes("далёкое"), "эпоха за горизонтом получила полосу");

    /* Веха за горизонтом на сетке не рисуется. */
    w.eval(`state.life.marks.items.push({ id: "far", date: "2099-01-01", text: "далеко" }); lifeState()`);
    const marks = JSON.parse(w.eval(`JSON.stringify(lifeGraphModel("1995-06-15", "2026-12-05", 74).marks)`));
    eq(marks.length, 0, "веха за горизонтом нарисована");
  });

  /* ═══════════ §12. ГОРИЗОНТ ═══════════ */

  test("стена: горизонт жизни из настроек — сетка, счётчик и mergeLife по years", async () => {
    const { w } = await boot();
    /* Дата рождения нужна уже здесь: без неё карточка показывает
       приглашение, а не сетку, и проверки ниже ничего бы не значили. */
    w.eval(`state.life = { birth: "1995-06-15", at: 1, epochs: { items: [], at: 0 }, marks: { items: [], at: 0 } }; lifeState()`);
    /* По умолчанию — 74 года из настроек. */
    eq(w.eval("lifeYears()"), 74, "горизонт по умолчанию не 74");
    eq(w.eval("lifeGrid('1995-06-15', '2026-12-05').total"), 74 * 52, "сетка не по горизонту");

    /* Запись: вне 60…100 — ошибка, внутри — сохраняется со своей меткой. */
    ok(/invalid/.test(w.eval(`JSON.stringify(writeLifeYears(59))`)), "59 лет приняты");
    ok(/invalid/.test(w.eval(`JSON.stringify(writeLifeYears(101))`)), "101 год принят");
    ok(/invalid/.test(w.eval(`JSON.stringify(writeLifeYears("не число"))`)), "мусор принят");
    w.eval("writeLifeYears(90)");
    eq(w.eval("state.life.years"), 90, "горизонт не сохранился");
    ok(w.eval("state.life.yearsAt") > 0, "нет метки времени горизонта");
    eq(w.eval("lifeGrid('1995-06-15', '2026-12-05').total"), 90 * 52, "сетка не пересчиталась под горизонт");
    eq(w.eval("lifeWeeksLived('1900-01-01', '2026-12-05')"), 90 * 52, "счётчик не по горизонту");
    /* Веха за новым горизонтом исчезает, а внутри — остаётся. */
    eq(w.eval(`markWeekIndex("2026-12-05", "1900-01-01")`), null, "неделя за горизонтом посчиталась");
    w.eval("writeLifeYears(74)");

    /* Карточка: поле с горизонтом и пояснение про среднее, не прогноз. */
    w.eval("switchTab('profile')");
    await sleep(150);
    w.eval("renderLife()");
    await sleep(100);
    const card = w.document.getElementById("lifeCard");
    ok(card.querySelector("#lifeYears"), "нет поля горизонта");
    eq(card.querySelector("#lifeYears").value, "74", "поле не показывает горизонт");
    eq(card.querySelector("#lifeYears").min, "60", "минимум не 60");
    eq(card.querySelector("#lifeYears").max, "100", "максимум не 100");
    ok(/средняя продолжительность жизни мужчин/.test(card.textContent), "нет пояснения про среднее");
    ok(/среднее, а не прогноз/.test(card.textContent), "нет оговорки «не прогноз»");

    /* Карточка перерисована под 74 — перепроверяем поле после перерисовки:
       раньше renderLife отдавал кэш и в поле оставалось старое значение. */
    w.eval("renderLife()");
    await sleep(200);
    eq(w.document.getElementById("lifeYears").value, "74", "поле не показывает текущий горизонт");

    /* Всё, что ниже, работает со свежим узлом: карточка могла быть
       пересоздана, и старая ссылка осталась бы на отвязанном узле. */
    const fresh = () => w.document.getElementById("lifeCard");
    const yearsInput = () => fresh().querySelector("#lifeYears");
    eq(yearsInput().value, "74", "поле горизонта не в актуальной карточке");

    /* Через интерфейс: меняем поле и сохраняем. */
    w.eval(`document.getElementById("lifeYears").value = "85"`);
    w.eval(`document.querySelector("[data-years-save]").click()`);
    await sleep(150);
    eq(w.eval("state.life.years"), 85, "горизонт не сохранился кнопкой");
    /* Кнопка перерисовывает карточку сама — проверяем это, а не кэш. */
    eq(w.document.getElementById("lifeCard").dataset.html.length > 0, true, "карточка не перерисована");
    /* Карточка перерисовывается целиком: ждём, пока в ней появится 85 строк,
       а не фиксированную паузу — рендер 4420 клеток не мгновенный. */
    let rows = 0;
    for (let i = 0; i < 40; i++) {
      rows = fresh().querySelectorAll(".life-row").length;
      if (rows === 85) break;
      await sleep(50);
    }
    eq(rows, 85, `строк не 85: ${rows} (html ${fresh().innerHTML.length})`);

    /* mergeLife: годы побеждают по своему yearsAt, независимо от birth и списков. */
    const run = (local, remote) =>
      JSON.parse(w.eval(`JSON.stringify(mergeLife(${JSON.stringify(local)}, ${JSON.stringify(remote)}))`));
    let r = run({ birth: "1995-06-15", at: 10, years: 90, yearsAt: 500 }, { birth: "1995-06-15", at: 20, years: 70, yearsAt: 400 });
    eq(r.merged.years, 90, "не взяли свой более поздний горизонт");
    eq(r.localWon, true, "свой горизонт не досылаем");
    r = run({ birth: "1995-06-15", at: 10, years: 70, yearsAt: 400 }, { birth: "1995-06-15", at: 20, years: 90, yearsAt: 500 });
    eq(r.merged.years, 90, "не взяли серверный горизонт");
    eq(r.localWon, false, "серверный горизонт собрались досылать");
    /* Равное время — наш. */
    r = run({ birth: "1995-06-15", at: 1, years: 88, yearsAt: 100 }, { birth: "1995-06-15", at: 1, years: 66, yearsAt: 100 });
    eq(r.merged.years, 88, "при равном yearsAt не наш горизонт");
    /* Только у одной стороны. */
    r = run({ birth: "1995-06-15", at: 1 }, { birth: "1995-06-15", at: 1, years: 80, yearsAt: 5 });
    eq(r.merged.years, 80, "серверный горизонт потерялся");
    r = run({ birth: "1995-06-15", at: 1, years: 80, yearsAt: 5 }, { birth: "1995-06-15", at: 1 });
    eq(r.merged.years, 80, "свой горизонт потерялся");
    eq(r.localWon, true, "свой горизонт не досылаем");
    /* Мусор за границы не считается горизонтом. */
    r = run({ birth: "1995-06-15", at: 1, years: 500, yearsAt: 100 }, { birth: "1995-06-15", at: 1, years: 80, yearsAt: 50 });
    eq(r.merged.years, 80, "мусорный горизонт перебил настоящий");
    /* Старые данные без years остаются рабочими. */
    r = run({ birth: "1995-06-15", at: 1 }, { birth: "1995-06-15", at: 1 });
    eq(r.merged.years, undefined, "появился горизонт из пустоты");
    eq(w.eval("clampYears(undefined)"), 74, "без горизонта не подставилось 74");
  });

  /* ═══════════ §13. ВЫРАВНИВАНИЕ ПОДПИСЕЙ ВОЗРАСТА ═══════════ */

  test("стена: подписи возраста стоят у своих строк, а не выше", async () => {
    const { w } = await boot();
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: [], at: 0 }, marks: { items: [], at: 0 } }; lifeState()`);
    w.eval("switchTab('profile')");
    await sleep(150);
    w.eval("renderLife()");
    await sleep(120);
    const card = w.document.getElementById("lifeCard");
    const ages = [...card.querySelectorAll(".life-age")];
    eq(ages.length, 74, "подписей возраста не по числу лет");

    /* Баг был в том, что колонка возраста стояла выше своих строк. Теперь
       колонка и сетка — соседи в одной сцене, и у обоих верхний край
       совпадает с низом строки номеров недель: позиция берётся из одних
       координат, а не из padding, который легко забыть. */
    const col = card.querySelector(".life-age-col");
    const nums = card.querySelector(".life-week-nums");
    const scene = card.querySelector(".life-scene");
    ok(col && nums && scene, "нет сцены, колонки возраста или строки номеров");
    const numH = parseFloat(card.querySelector(".life-graph").style.getPropertyValue("--life-num") || "0") || parseFloat(nums.style.height || "0");
    eq(parseFloat(col.style.top || "0"), numH, "колонка возраста не начинается под строкой номеров");
    eq(nums.style.height, numH + "px", "высота строки номеров не совпадает с метрикой");
    /* Сетка и номера — в одном контейнере, и он сдвинут на левый край
       сетки: значит своих отступов у них быть не может. */
    const body = card.querySelector(".life-grid-body");
    ok(body, "нет контейнера сетки");
    /* Переменные метрик живут на .life-graph (одна на все режимы), а не на
       сцене: так их видит и разметка, и обработчик движения. */
    const graph = card.querySelector(".life-graph");
    const gv = (k) => parseFloat(graph.style.getPropertyValue(k) || "0");
    eq(parseFloat(body.style.left || "0"), gv("--life-left") + gv("--life-age"), "сетка сдвинута не на leftPad+ageW");
    eq(card.querySelector(".life-grid").style.paddingLeft || "", "", "у сетки свой padding-left — координаты разъедутся");
    eq(card.querySelector(".life-week-nums").style.paddingLeft || "", "", "у номеров недель свой padding-left");

    /* Каждая подпись — в своей строке: data-age и текст сходятся,
       подпись «25» на 25-м месте. */
    const labeled = ages.map((a, i) => ({ i, age: a.dataset.age, text: a.textContent.trim() }));
    labeled.forEach((x) => eq(String(x.i), x.age, "подписи возраста не по порядку"));
    eq(labeled[25].text, "25", "подпись 25 не на 25-й строке");
    eq(labeled[25].i, 25, "подпись 25 съехала");
    eq(labeled[0].text, "0", "первая подпись не 0");
    eq(labeled[70].text, "70", "подпись 70 не на 70-й строке");
    /* Пустые строки не подписаны — иначе сетка пестрела бы цифрами. */
    eq(labeled.filter((x) => x.text).length, 15, "подписаны не только кратные пяти");

    /* Высота строк одинаковая: иначе подпись «плывёт» относительно клеток. */
    /* Строка сетки и подпись возраста — обе высотой в шаг (клетка + зазор):
       тогда строка i начинается ровно на i*pitch и в SVG, и в разметке, и
       подпись «25» стоит у 25-й строки, а не на полтора пикселя выше. */
    const row = card.querySelector(".life-row");
    eq(row.style.height, ages[0].style.height, "высота строки сетки и подписи возраста разная");
    eq(ages.every((a) => a.style.height === ages[0].style.height), true, "высота подписей возраста разная");
    const pitchPx = parseFloat(card.querySelector(".life-graph").style.getPropertyValue("--life-pitch") || "0");
    eq(parseFloat(row.style.height), pitchPx, "высота строки не равна шагу сетки");
    /* Сцена и SVG одной высоты — иначе низ сетки и кольца расходятся. */
    eq(scene.style.height, card.querySelector(".life-svg").getAttribute("height") + "px", "сцена и SVG разной высоты");
  });

  /* ═══════════ §14. ФОРМА ЭПОХИ ═══════════ */

  test("стена: в форме эпохи дата пустая, цвет не выбран, случайная эпоха не создаётся", async () => {
    const { w } = await boot();
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: [], at: 0 }, marks: { items: [], at: 0 } }; lifeState()`);
    w.eval("switchTab('profile')");
    await sleep(150);
    w.eval("renderLife()");
    await sleep(100);
    let card = w.document.getElementById("lifeCard");

    eq(card.querySelector("#epochStart").value, "", "дата начала подставлена заранее");
    eq(card.querySelectorAll('input[name="lifeColor"]:checked').length, 0, "цвет выбран заранее");

    /* Нажатие «Добавить» без данных ничего не создаёт и говорит почему. */
    w.eval(`(function(){ window.__toasts = []; window.toast = function (m) { window.__toasts.push(String(m)); }; })()`);
    w.eval(`document.querySelector("[data-epoch-add]").click()`);
    await sleep(60);
    eq(w.eval("state.life.epochs.items.length"), 0, "случайная эпоха создалась");
    ok(w.eval("__toasts.join(' | ')").length > 0, "ничего не сказали про пустую дату");

    /* Дата есть, цвета нет — тоже не создаём. */
    w.eval(`document.getElementById("epochName").value = "учёба"`);
    w.eval(`document.getElementById("epochStart").value = "2020-01-01"`);
    w.eval(`document.querySelector("[data-epoch-add]").click()`);
    await sleep(60);
    eq(w.eval("state.life.epochs.items.length"), 0, "эпоха без цвета создалась");
    ok(/цвет/i.test(w.eval("__toasts.join(' | ')")), "про цвет не сказали");

    /* Всё на месте — создаётся. */
    w.eval(`document.querySelector('input[name="lifeColor"][value="c4"]').checked = true`);
    w.eval(`document.querySelector("[data-epoch-add]").click()`);
    await sleep(150);
    eq(w.eval("state.life.epochs.items.length"), 1, "эпоха с датой и цветом не создалась");
    eq(w.eval("state.life.epochs.items[0].color"), "c4", "цвет эпохи не тот");

    /* После перерисовки форма снова чистая. */
    card = w.document.getElementById("lifeCard");
    eq(card.querySelector("#epochStart").value, "", "дата осталась после добавления");
    eq(card.querySelectorAll('input[name="lifeColor"]:checked').length, 0, "цвет остался выбранным");
  });

  /* ═══════════ §15. УЗКИЙ РЕЖИМ ═══════════ */

  test("стена: на телефоне без выносок — номер на кружке и список под сеткой", async () => {
    const { w } = await boot();
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: [
      { id: "a", name: "школа", start: "2001-09-01", color: "c1" }
    ], at: 3 }, marks: { items: [
      { id: "m1", date: "2021-03-01", text: "первый оффер" },
      { id: "m2", date: "2019-05-05", text: "переезд" },
    ], at: 4 } }; lifeState()`);

    const narrow = w.eval(`lifeGraphHTML({ mode: "narrow", cell: 6, today: "2026-12-05" })`);
    ok(!/class="life-svg"/.test(narrow), "в узком режиме рисуются выноски");
    ok(/life-mark-list/.test(narrow), "нет списка вех под сеткой");
    eq((narrow.match(/life-mark-num/g) || []).length >= 2, true, "у вех нет номеров");
    /* Список: номер, дата в привычном виде и текст. */
    ok(/1[\s\S]{0,200}05\.05\.2019[\s\S]{0,120}переезд/.test(narrow), "в списке нет номера, даты и текста");
    ok(!/Поверни телефон/.test(narrow), "подсказка про поворот попала в сетку");

    /* Легенда эпох в узком режиме остаётся. */
    ok(/life-legend/.test(narrow) && /школа/.test(narrow), "в узком режиме нет легенды эпох");

    /* В обычной карточке (jsdom без раскладки) режим широкий — с выносками. */
    const wide = w.eval(`lifeGraphHTML({ mode: "card", cell: 10, today: "2026-12-05" })`);
    ok(/class="life-svg"/.test(wide), "в карточке нет выносок");
  });

  /* ═══════════ §16. РАЗВЕРНУТЫЙ ГРАФИК ═══════════ */

  test("стена: график разворачивается на весь экран и закрывается тремя способами", async () => {
    const { w } = await boot();
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: [
      { id: "a", name: "школа", start: "2001-09-01", color: "c1" }
    ], at: 3 }, marks: { items: [{ id: "m1", date: "2021-03-01", text: "оффер" }], at: 4 } }; lifeState()`);
    w.eval("switchTab('profile')");
    await sleep(150);
    w.eval("renderLife()");
    await sleep(120);

    const body = w.document.body;
    eq(body.style.overflow || "", "", "прокрутка была заблокирована до открытия");

    /* Открытие кнопкой в шапке карточки. */
    w.eval(`document.querySelector("[data-life-expand]").focus()`);
    w.eval(`document.querySelector("[data-life-expand]").click()`);
    await sleep(150);
    let overlay = w.document.getElementById("lifeOverlay");
    ok(overlay, "оверлей не открылся");
    eq(w.document.querySelectorAll("#lifeOverlay").length, 1, "оверлеев больше одного");
    eq(body.style.overflow, "hidden", "прокрутка страницы не заблокирована");
    const dialog = overlay.querySelector('[role="dialog"]');
    ok(dialog, "нет role=dialog");
    eq(dialog.getAttribute("aria-modal"), "true", "нет aria-modal");
    ok(/Прожито недель: \d+ из \d+/.test(overlay.textContent), "в оверлее нет счётчика недель");
    ok(!/осталось жить/i.test(overlay.textContent), "в оверлее появилось «осталось жить»");

    /* В развёрнутом режиме клетка крупнее, чем в карточке. */
    const cardCell = parseFloat(w.eval(`document.querySelector("#lifeCard .life-cell").style.width`));
    const fullCell = parseFloat(w.eval(`document.querySelector("#lifeOverlay .life-cell").style.width`));
    ok(fullCell > cardCell, `клетка в оверлее не крупнее карточки: ${fullCell} ≤ ${cardCell}`);
    /* Клетка — не фиксированные 16 px, а максимальная, при которой сцена
       влезает в окно: в jsdom окно 1024 px, и полная сцена на 16 px в него
       не помещается. Поэтому проверяем не «ровно 16», а «влезает и
       не мельче разумного». */
    const overlayScene = parseFloat(w.eval(`document.querySelector("#lifeOverlay .life-scene").style.width`));
    ok(overlayScene <= w.innerWidth, `сцена оверлея шире окна: ${overlayScene} > ${w.innerWidth}`);
    ok(fullCell >= 8, `клетка в оверлее слишком мелкая: ${fullCell}`);
    /* Потолок влезания: «+» упирается в него и гаснет. */
    const cap = Number(w.eval("lifeFullCellCap()"));
    ok(fullCell <= cap, `клетка больше влезающего потолка: ${fullCell} > ${cap}`);

    /* Выноски есть даже в «узком» окне — там jsdom вообще без ширины. */
    ok(overlay.querySelectorAll(".life-callout").length > 0, "в развёрнутом режиме нет выносок");
    ok(overlay.querySelectorAll(".life-band").length > 0, "в развёрнутом режиме нет подписей эпох");

    /* Кнопки размера клетки пересчитывают раскладку. Потолок зависит от
       окна, поэтому проверяем поведение, а не конкретные числа: «−»
       уменьшает, «+» увеличивает до потолка и дальше упирается. */
    const cellNow = () => parseFloat(w.eval(`document.querySelector("#lifeOverlay .life-cell").style.width`));
    const before = cellNow();
    w.eval(`document.querySelector('[data-life-zoom="-1"]').click()`);
    await sleep(120);
    eq(cellNow(), before - 2, "мельче не стало");
    w.eval(`document.querySelector('[data-life-zoom="1"]').click()`);
    await sleep(120);
    eq(cellNow(), before, "крупнее не стало");
    /* Выше потолка «+» не пускает: сцена остаётся внутри окна. */
    for (let i = 0; i < 12; i++) w.eval(`document.querySelector('[data-life-zoom="1"]').click()`);
    await sleep(150);
    ok(cellNow() <= cap, `зум вылез за потолок: ${cellNow()} > ${cap}`);
    ok(parseFloat(w.eval(`document.querySelector("#lifeOverlay .life-scene").style.width`)) <= w.innerWidth, "сцена оверлея вылезла за окно");
    /* Кнопка «+» гаснет на потолке, «−» — на минимуме. */
    eq(w.eval(`document.querySelector('[data-life-zoom="1"]').disabled`), true, "«+» не гаснет на потолке");
    for (let i = 0; i < 20; i++) w.eval(`document.querySelector('[data-life-zoom="-1"]').click()`);
    await sleep(150);
    eq(w.eval(`document.querySelector('[data-life-zoom="-1"]').disabled`), true, "«−» не гаснет на минимуме");
    eq(cellNow(), 4, "мельче 4 px клетка не должна опускаться");

    /* Нажатие по кружку вехи показывает текст и оверлей не закрывает. */
    w.eval(`(function(){ window.__toasts = []; window.toast = function (m) { window.__toasts.push(String(m)); }; })()`);
    w.eval(`document.querySelector("#lifeOverlay [data-mark-week]").click()`);
    await sleep(120);
    ok(w.eval("__toasts.join(' | ')").includes("оффер"), "нажатие на веху не показало текст");
    ok(w.document.getElementById("lifeOverlay"), "нажатие на веху закрыло график");

    /* Повторное открытие не плодит оверлеи. */
    w.eval("openLifeOverlay(); openLifeOverlay();");
    await sleep(80);
    w.eval(`document.querySelector("#lifeCard [data-life-expand]").click()`);
    await sleep(80);
    eq(w.document.querySelectorAll("#lifeOverlay").length, 1, "оверлеи наплодились");

    /* Закрытие кнопкой ✕: фокус возвращается на «Развернуть». */
    w.eval(`document.querySelector("[data-life-close]").click()`);
    await sleep(120);
    eq(w.document.getElementById("lifeOverlay"), null, "крестик не закрыл");
    eq(body.style.overflow, "", "прокрутка страницы не вернулась");
    eq(w.document.activeElement && w.document.activeElement.dataset ? w.document.activeElement.dataset.lifeExpand !== undefined : false, true, "фокус не вернулся на «Развернуть»");

    /* Закрытие по Esc. */
    w.eval("openLifeOverlay()");
    await sleep(100);
    w.eval(`document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await sleep(120);
    eq(w.document.getElementById("lifeOverlay"), null, "Esc не закрыл");

    /* Закрытие по фону. */
    w.eval("openLifeOverlay()");
    await sleep(100);
    w.eval(`document.querySelector("[data-life-backdrop]").click()`);
    await sleep(120);
    eq(w.document.getElementById("lifeOverlay"), null, "фон не закрыл");
    eq(body.style.overflow, "", "после фона прокрутка не вернулась");

    /* Нажатие по свободному месту сетки в карточке тоже разворачивает. */
    w.eval(`document.querySelector("#lifeCard .life-svg").dispatchEvent(new window.MouseEvent("click", { bubbles: true }))`);
    await sleep(120);
    ok(w.document.getElementById("lifeOverlay"), "нажатие по сетке не развернуло");
    w.eval("closeLifeOverlay()");
    await sleep(60);
    eq(w.document.getElementById("lifeOverlay"), null, "после нажатия по сетке оверлей не закрылся");
  });

  /* ═══════════ §17. ШИРИНА КАРТОЧКИ ═══════════ */

  test("стена: карточка жизни на две колонки, клетка не мельче 6 px, узкий режим по ширине", async () => {
    const { w } = await boot();
    /* read() в этой обвязке не передаётся — файл читаем обычным fs из
       каталога тестов, тот же, что и у обвязки. */
    const css = readCss("styles.css");
    ok(/\.life-card\s*\{[^}]*grid-column:\s*span 2/.test(css), "карточка не занимает две колонки");
    ok(/@media \(max-width: 900px\)[\s\S]{0,400}\.life-card\s*\{[^}]*grid-column:\s*auto/.test(css), "на узком экране карточка не на всю ширину");

    /* Ширина от карточки: широкая — две колонки с выносками, узкая — без. */
    const wide = JSON.parse(w.eval(`JSON.stringify(lifeCardLayout({ clientWidth: 1000 }))`));
    eq(wide.mode, "card", "широкая карточка не в режиме карточки");
    ok(wide.cell >= 6, `клетка мельче 6 px: ${wide.cell}`);
    const narrow = JSON.parse(w.eval(`JSON.stringify(lifeCardLayout({ clientWidth: 420 }))`));
    eq(narrow.mode, "narrow", "узкая карточка не в узком режиме");
    ok(narrow.cell >= 4, "в узком режиме клетка слишком мелкая");

    /* Горизонт 100 лет при узкой карточке не ломает размер: клетка не
       уходит в отрицательные значения. */
    w.eval(`state.life = { birth: "1950-06-15", at: 1, years: 100, yearsAt: 2, epochs: { items: [], at: 0 }, marks: { items: [], at: 0 } }; lifeState()`);
    const veryNarrow = JSON.parse(w.eval(`JSON.stringify(lifeCardLayout({ clientWidth: 300 }))`));
    ok(veryNarrow.cell >= 4, `при 100 годах клетка мельче 4 px: ${veryNarrow.cell}`);
    eq(veryNarrow.mode, "narrow", "300 px — не узкий режим");
  });

  /* ═══════════ §18. НАВЕДЕНИЕ ═══════════ */

  test("стена: наведение на веху показывает линию и кольцо, на эпоху — один слой подсветки", async () => {
    const { w } = await boot();
    /* jsdom не знает PointerEvent. Событие с нужными полями — этого хватает:
       обработчик читает только type, target, relatedTarget и координаты. */
    w.eval(`window.PointerEvent = class PointerEvent extends window.MouseEvent {
      constructor(type, init) { super(type, Object.assign({ bubbles: true, cancelable: true }, init)); this.pointerType = (init && init.pointerType) || "mouse"; }
    };`);
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: [
      { id: "ep-shkola", name: "школа", start: "2001-09-01", color: "c1" },
      { id: "ep-rabota", name: "работа", start: "2020-02-01", color: "c6" },
    ], at: 3 }, marks: { items: [
      { id: "m1", date: "2021-03-01", text: "первый оффер" },
    ], at: 4 } }; lifeState()`);
    w.eval("switchTab('profile')");
    await sleep(150);
    w.eval("renderLife()");
    await sleep(150);
    const card = w.document.getElementById("lifeCard");

    /* Подпись вехи видна всегда; линия и кольцо спрятаны до наведения. */
    const group = card.querySelector("[data-callout]");
    ok(group, "подписи вехи нет в SVG");
    ok(group.querySelector(".life-callout-line"), "у вехи нет линии");
    ok(group.querySelector(".life-callout-back"), "у линии нет тёмной подложки");
    ok(group.querySelector(".life-callout-ring"), "у вехи нет кольца");
    ok(group.querySelector(".life-callout-hit"), "у подписи нет зоны наведения");

    /* Мишень кружка — сам бейдж на клетке, а не отдельный невидимый круг:
       бейдж лежит в клетке и ловит мышь вместе с ней. */
    const badge = card.querySelector(".life-mark[data-mark-id]");
    ok(badge, "на клетке нет бейджа вехи с data-mark-id");
    eq(badge.dataset.markId, "m1", "бейдж не знает своей вехи");
    eq(card.querySelectorAll(".life-mark-hit").length, 0, "осталась старая невидимая мишень");

    /* Ничего не подсвечено до наведения. */
    eq(card.querySelector(".life-graph").getAttribute("data-lit-mark"), null, "до наведения веха уже активна");
    eq(card.querySelectorAll(".life-band-layer.life-band-layer-on").length, 0, "до наведения эпоха уже подсвечена");

    /* Наведение на подпись вехи: класс на группе, id на графике. */
    w.eval(`document.querySelector("#lifeCard [data-callout]").dispatchEvent(new window.PointerEvent("pointerover", { bubbles: true }))`);
    await sleep(60);
    ok(card.querySelector(".life-callout.life-hover"), "наведение на подпись не подсветило веху");
    eq(card.querySelector(".life-graph").getAttribute("data-lit-mark"), "m1", "график не узнал, какая веха активна");

    /* Наведение на бейдж у клетки — та же веха. */
    w.eval(`document.querySelector("#lifeCard .life-mark[data-mark-id]").dispatchEvent(new window.PointerEvent("pointerover", { bubbles: true }))`);
    await sleep(60);
    ok(card.querySelector(".life-callout.life-hover"), "наведение на бейдж не подсветило подпись вехи");
    ok(card.querySelector(".life-mark.life-hover"), "бейдж под наведением не отмечен");

    /* Наведение на подпись эпохи: включается ОДИН слой подсветки, не клетки. */
    w.eval(`document.querySelector('#lifeCard [data-band="ep-shkola"] .life-band-hit').dispatchEvent(new window.PointerEvent("pointerover", { bubbles: true }))`);
    await sleep(60);
    eq(card.querySelector(".life-graph").getAttribute("data-lit-band"), "ep-shkola", "подсветилась не та эпоха");
    ok(card.querySelector('[data-band="ep-shkola"]').classList.contains("life-band-hover"), "подпись эпохи не выделена");
    const on = card.querySelectorAll(".life-band-layer.life-band-layer-on");
    eq(on.length, 1, "включился не один слой подсветки");
    eq(on[0].dataset.bandLayer, "ep-shkola", "включился слой чужой эпохи");
    eq(card.querySelector(".life-graph").getAttribute("data-lit-mark"), null, "подсветка вехи не снялась");
    eq(card.querySelectorAll(".life-cell.life-hover").length, 0, "для эпохи красятся клетки по одной");

    /* Слой эпохи — путь-лесенка с evenodd: внешний прямоугольник минус
       контур эпохи. Значит заливка не закрашивает саму эпоху. */
    const layer = card.querySelector('[data-band-layer="ep-shkola"]');
    const shade = layer.querySelector(".life-band-shade");
    eq(shade.getAttribute("fill-rule"), "evenodd", "затемнение без evenodd закрасит саму эпоху");
    const d = shade.getAttribute("d");
    ok(d.split("M").length - 1 >= 2, "в затемнении нет контура эпохи (только прямоугольник)");
    ok(layer.querySelector(".life-band-outline"), "у эпохи нет контура");

    /* Над сеткой не осталось filter: подсветка не перерисовывает клетки. */
    const css = w.eval(`[...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch (e) { return []; } }).map((r) => r.cssText).join("\\n")`);
    const lifeRules = css.split("\n").filter((r) => /life-(cell|grid|graph|band)/.test(r));
    eq(lifeRules.filter((r) => /filter\s*:/.test(r)).length, 0, "на клетках или слоях остался filter");
    eq(lifeRules.filter((r) => /box-shadow/.test(r) && /life-cell/.test(r)).length, 0, "на клетках остался box-shadow при наведении");

    /* Уход с графика снимает всё. */
    w.eval(`document.querySelector("#lifeCard .life-graph").dispatchEvent(new window.PointerEvent("pointerleave", { bubbles: true }))`);
    await sleep(60);
    eq(card.querySelector(".life-graph").getAttribute("data-lit-band"), null, "подсветка эпохи осталась после ухода");
    eq(card.querySelectorAll(".life-band-hover").length, 0, "подпись эпохи осталась выделенной");
    eq(card.querySelectorAll(".life-callout.life-hover").length, 0, "веха осталась активной");

    /* Движение по сетке не тормозит: 60 движений не трогают клетки. */
    const ms = w.eval(`(function(){
      const body = document.querySelector("#lifeCard .life-grid-body");
      const t0 = performance.now();
      for (let i = 0; i < 60; i++) body.dispatchEvent(new window.PointerEvent("pointermove", { bubbles: true, clientX: 200 + i, clientY: 60 }));
      return performance.now() - t0;
    })()`);
    ok(ms < 900, `движение по сетке слишком медленное: ${Math.round(ms)} мс на 60 движений`);

    /* Узкий режим: выносок нет вовсе — там список под сеткой. */
    const narrow = w.eval(`lifeGraphHTML({ mode: "narrow", cell: 6, today: "2026-12-05" })`);
    ok(!/life-svg/.test(narrow), "в узком режиме остался слой выносок");
  });

  /* ═══════════ §19. ГЕОМЕТРИЯ ОСЕЙ ═══════════ */

  test("стена: возраст вплотную к сетке, SVG и сетка в одной сцене, кольцо в центре клетки", async () => {
    const { w } = await boot();
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: [] }, 
      marks: { items: [{ id: "m1", date: "2021-03-01", text: "оффер" }], at: 4 } }; lifeState()`);
    const html = w.eval(`lifeGraphHTML({ mode: "card", cell: 12, today: "2026-12-05" })`);
    const leftPad = Number(/--life-left:(\d+)px/.exec(html)[1]);
    const ageW = Number(/--life-age:(\d+)px/.exec(html)[1]);
    const cell = 12;
    const pitch = cell + 2;

    /* Одна сцена: SVG и сетка — соседи внутри .life-scene, а не в разных
       контейнерах со своими отступами. Отсюда и берётся совпадение
       координат. */
    const scene = /<div class="life-scene"[^>]*style="width:(\d+)px;height:(\d+)px"/.exec(html);
    ok(scene, "нет сцены с явной шириной и высотой");
    const sceneW = Number(scene[1]);
    ok(/life-scene[^]*?<svg class="life-svg" width="(\d+)"/.test(html), "SVG не в сцене");
    ok(/life-scene[^]*?life-grid-body/.test(html), "сетка не в сцене");
    eq(Number(/<svg class="life-svg" width="(\d+)"/.exec(html)[1]), sceneW, "SVG уже сцены — часть графика обрежется");

    /* Своих отступов у сетки и номеров нет: сдвиг задан один раз. */
    eq(/life-grid"[^>]*padding-left/.test(html), false, "у сетки свой padding-left");
    eq(/life-week-nums"[^>]*padding-left/.test(html), false, "у номеров недель свой padding-left");
    eq(/life-grid-wrap/.test(html), false, "осталась старая обёртка life-grid-wrap");

    /* Возраст — сразу левее сетки: его левый край = leftPad, ширина 24,
       значит сетка начинается ровно на leftPad+24. */
    const ageCol = /class="life-age-col" style="left:(\d+)px;top:(-?\d+)px;width:(\d+)px/.exec(html);
    ok(ageCol, "колонка возраста не позиционирована явно");
    eq(Number(ageCol[1]), leftPad, "возраст не сразу после зоны выносок");
    eq(Number(ageCol[3]), ageW, "ширина колонки возраста не из метрик");
    eq(Number(ageCol[2]), 12, "возраст не начинается под строкой номеров");
    const body = /class="life-grid-body" style="left:(\d+)px;top:0"/.exec(html);
    ok(body, "сетка не позиционирована");
    eq(Number(body[1]), leftPad + ageW, "сетка не начинается ровно после колонки возраста");
    eq(Number(body[1]), leftPad + ageW, "между возрастом и сеткой дырка");

    /* Кольцо вехи — ровно в центре клетки. */
    const svg = html.slice(html.indexOf("<svg"), html.indexOf("</svg>"));
    const ring = /<circle class="life-callout-ring" cx="([\d.]+)" cy="([\d.]+)"/.exec(svg);
    ok(ring, "кольца нет");
    const week = w.eval(`markWeekIndex("2021-03-01", "1995-06-15")`);
    const expectX = leftPad + ageW + (week % 52) * pitch + cell / 2;
    const expectY = 12 + Math.floor(week / 52) * pitch + cell / 2;
    eq(Number(ring[1]), expectX, "кольцо не по центру недели по X");
    eq(Number(ring[2]), expectY, "кольцо не по центру недели по Y");
    const r = Number(/class="life-callout-ring"[^>]*r="([\d.]+)"/.exec(svg)[1]);
    ok(r * 2 > cell, `кольцо меньше клетки: ${r}`);

    /* Подписи эпох — справа от сетки, но внутри ширины сцены. */
    /* Зона подписей — из константы, а не числом: она подстраивается под
       читаемость подписей (сейчас 150), и тест не должен падать от каждой
       её правки. */
    const bandW = w.eval(`LIFE_BAND_W`);
    eq(sceneW, leftPad + ageW + 52 * pitch - 2 + bandW + 4, "ширина сцены не сходится с метриками");
  });

  /* ═══════════ §20. СЛОИ: НАВЕДЕНИЕ НЕ ПРЯЧЕТСЯ ПОД СЕТКОЙ ═══════════ */

  test("стена: линии и кольца лежат над клетками, мишени не под сеткой", async () => {
    const { w } = await boot();
    const css = readCss("styles.css");
    /* Раскладка через z-index: svg выше клеток, клетки — обычные блоки. */
    const svgRule = /\.life-svg\s*\{[^}]*\}/.exec(css);
    ok(svgRule, "нет правила для .life-svg");
    const z = Number(/z-index:\s*(\d+)/.exec(svgRule[0])[1]);
    ok(z >= 2, `SVG не поверх сетки: z-index ${z}`);
    ok(/pointer-events:\s*none/.test(svgRule[0]), "SVG ловит мышь и блокирует мишени");
    /* Слой эпохи анимируется только прозрачностью: никаких filter. */
    const layerRule = /\.life-band-layer\s*\{[^}]*\}/.exec(css);
    ok(layerRule, "нет правила .life-band-layer");
    eq(/filter/.test(layerRule[0]), false, "у слоя подсветки есть filter");
    ok(/opacity:\s*0/.test(layerRule[0]), "слой подсветки виден без наведения");

    /* Цвет вехи — одна подстановка: --mk: var(--life-c5), а не var(--life-var(...)). */
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: [] },
      marks: { items: [{ id: "m1", date: "2021-03-01", text: "оффер" }], at: 4 } }; lifeState()`);
    const html = w.eval(`lifeGraphHTML({ mode: "card", cell: 12, today: "2026-12-05" })`);
    ok(!/var\(--life-var\(/.test(html), "цвет вехи подставлен дважды — он не отрисуется");
    const mk = /--mk: var\((--life-[a-z0-9]+)\)/.exec(html);
    ok(mk, "у вехи нет цвета палитры");

    /* Бейдж вехи — цель наведения и лежит внутри клетки. */
    ok(/<i class="life-cell[^"]*"[^>]*><span class="life-mark" data-mark-week="\d+" data-mark-id="m1"/.test(html), "бейдж вехи не внутри клетки");
    /* Никаких невидимых кругов-мишеней в клетках не осталось. */
    eq(/life-mark-hit/.test(html), false, "вернулась невидимая мишень life-mark-hit");
  });

  /* ═══════════ §21. СЛОЙ ПОДСВЕТКИ: ПЕРЕКЛЮЧЕНИЕ И КОНТУР ═══════════ */

  test("стена: подсветка эпохи переключается, а не копится, и гаснет при уходе", async () => {
    const { w } = await boot();
    w.eval(`window.PointerEvent = class PointerEvent extends window.MouseEvent {
      constructor(t, i) { super(t, Object.assign({ bubbles: true, cancelable: true }, i)); this.pointerType = (i && i.pointerType) || "mouse"; }
    };`);
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: [
      { id: "e1", name: "детство", start: "1995-06-15", color: "c1" },
      { id: "e2", name: "школа", start: "2001-09-01", color: "c3" },
      { id: "e3", name: "работа", start: "2020-02-01", color: "c6" },
    ], at: 3 }, marks: { items: [], at: 0 } }; lifeState()`);
    w.eval("switchTab('profile')");
    await sleep(150);
    w.eval("renderLife()");
    await sleep(150);
    const card = w.document.getElementById("lifeCard");

    /* Слои не должны копиться: каждый переход включает ровно один, а уход
       с графика гасит все. Раньше класс жизни добавлялся новой эпохе и не
       снимался со старой — затемнение по 66 % ложилось слоями, сетка
       чернела, контур первой эпохи оставался навсегда. Тест #114 этого не
       ловил: он наводил только на одну эпоху и не смотрел слои после ухода. */
    const litIds = () => [...card.querySelectorAll(".life-band-layer-on")].map((n) => n.dataset.bandLayer);
    const hoverBand = (id) => w.eval(`document.querySelector('#lifeCard [data-band="${id}"] .life-band-hit').dispatchEvent(new window.PointerEvent("pointerover", { bubbles: true }))`);

    eq(litIds().length, 0, "до наведения что-то подсвечено");
    for (const id of ["e1", "e2", "e3"]) {
      hoverBand(id);
      await sleep(40);
      eq(litIds().join(","), id, `наведение на ${id}: горит не только она — ${litIds().join(",")}`);
      eq(card.querySelectorAll(".life-band-hover").length, 1, `наведение на ${id}: выделено несколько подписей`);
    }
    /* Назад — тоже ровно один, а не «предыдущий остался». */
    hoverBand("e1");
    await sleep(40);
    eq(litIds().join(","), "e1", "возврат на первую эпоху не переключил слой");

    w.eval(`document.querySelector("#lifeCard .life-graph").dispatchEvent(new window.PointerEvent("pointerleave", { bubbles: true }))`);
    await sleep(60);
    eq(litIds().length, 0, "после ухода с графика слои остались гореть");
    eq(card.querySelectorAll(".life-band-hover").length, 0, "после ухода подпись осталась выделенной");

    /* Контур эпохи — ОДИН замкнутый многоугольник, а не рамка вокруг каждой
       строки: именно отдельные прямоугольники на каждую строку и обводились,
       давая «штуки» поперёк графика. */
    const m = JSON.parse(w.eval(`JSON.stringify(lifeMetrics({ mode: "card", cell: 12 }))`));
    const outline = w.eval(`lifeBandOutline(324, 1290, ${JSON.stringify(m)}, 12)`);
    eq(outline.split("M").length - 1, 1, "в контуре эпохи больше одного подпути");
    ok(outline.trim().endsWith("Z"), "контур не замкнут");
    /* Многолетняя эпоха: 8 вершин лесенки (верх, правый спуск, низ, левый
       подъём), из них первая задаётся буквой M, значит 7 отрезков L. */
    eq(outline.split("L").length - 1, 7, `контур многострочной эпохи не из 8 вершин: ${outline.split("L").length - 1} отрезков`);
    /* Одна строка — простой прямоугольник из 4 точек. */
    const oneRow = w.eval(`lifeBandOutline(52, 104, ${JSON.stringify(m)}, 12)`);
    eq(oneRow.split("L").length - 1, 3, "эпоха в одну строку должна быть прямоугольником из 4 вершин (M + 3 L)");
    /* Границы идут по середине зазора, а не по краю клетки: контур не
       липнет к клеткам и не залезает в соседнюю эпоху. */
    ok(/M210 25L936 25/.test(oneRow), `контур не по границам сетки: ${oneRow}`);

    /* Затемнение использует тот же контур (дырка внутри), а не набор
       прямоугольников по строкам: иначе зазоры внутри эпохи остаются
       тёмными полосками. */
    const html = w.eval(`lifeGraphHTML({ mode: "card", cell: 12, today: "2026-12-05" })`);
    const shade = /class="life-band-shade" d="([^"]+)"/.exec(html)[1];
    eq(shade.split("M").length - 1, 2, "в затемнении не два подпути (фон и дырка эпохи)");
    ok(shade.includes("H"), "затемнение не замкнуто по внешнему прямоугольнику");
  });

  /* ═══════════ §23. ЭПОХА КЛЕТКИ = ЭПОХА ПОЛОСЫ ═══════════ */

  test("стена: цвет клетки и рамка эпохи считаются по одному правилу", async () => {
    const { w } = await boot();
    /* 11 эпох, как у реального человека, и почти все начинаются В СЕРЕДИНЕ
       недели: 01.09 попадает на разные дни. Именно на таких датах старое
       расхождение и вылезало — «чужая» клетка внутри рамки эпохи. */
    const items = [
      { id: "e1", name: "Ранние года", start: "1995-06-15", color: "c1" },
      { id: "e2", name: "Начальная школа", start: "2002-09-01", color: "c2" },
      { id: "e3", name: "Средняя школа", start: "2008-09-01", color: "c3" },
      { id: "e4", name: "Колледж", start: "2013-09-01", color: "c4" },
      { id: "e5", name: "Вуз", start: "2017-09-01", color: "c5" },
      { id: "e6", name: "Свободное плавание", start: "2021-09-01", color: "c6" },
      { id: "e7", name: "Яндекс стажка", start: "2024-06-01", color: "c7" },
      { id: "e8", name: "Доставка", start: "2024-09-02", color: "c8" },
      { id: "e9", name: "Чил", start: "2024-11-04", color: "c9" },
      { id: "e10", name: "HR", start: "2025-01-06", color: "c10" },
      { id: "e11", name: "Поиск работы", start: "2025-03-03", color: "c11" },
    ];
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: ${JSON.stringify(items)}, at: 1 }, marks: { items: [], at: 0 } }; lifeState()`);

    const model = JSON.parse(w.eval(`JSON.stringify(lifeGraphModel("1995-06-15", "2026-12-05", 74))`));
    const cells = model.grid.years.flat();
    eq(cells.length, 74 * 52, "сетка неполная");

    /* Главное: для КАЖДОЙ недели id и цвет клетки совпадают с полосой.
       Раньше это расходилось ровно на границах — по клетке на эпоху. */
    const bad = cells.filter((c) => {
      const b = w.eval(`(function(){ const x = lifeBandAtWeek(${JSON.stringify(model.bands)}, ${c.n}); return x ? JSON.stringify({id:x.id,color:x.color}) : "null"; })()`);
      const band = bad_json(b);
      if (!band) return c.epochBand !== null || c.epoch !== null;
      return band.id !== c.epochBand || band.color !== c.epoch;
    });
    function bad_json(str) {
      return str === "null" ? null : JSON.parse(str);
    }
    eq(bad.length, 0, `клетки не совпадают с полосами: ${bad.slice(0, 5).map((c) => c.n).join(", ")}`);

    /* И с другой стороны: множество недель каждой эпохи — ровно [from, to). */
    model.bands.forEach((band) => {
      const mine = cells.filter((c) => c.epochBand === band.id).map((c) => c.n);
      eq(mine.length, band.to - band.from, `у эпохи «${band.name}» не ${band.to - band.from} недель`);
      eq(Math.min(...mine), band.from, `у «${band.name}» цвет начинается не с from`);
      eq(Math.max(...mine), band.to - 1, `у «${band.name}» цвет кончается не на to-1`);
      /* Дырок внутри диапазона нет: подряд идущие номера. */
      const contiguous = mine.every((n, i) => i === 0 || n === mine[i - 1] + 1);
      ok(contiguous, `в неделях «${band.name}» дырка`);
    });

    /* Границы стыкуются без зазоров и наложений. */
    for (let i = 1; i < model.bands.length; i++) {
      eq(model.bands[i].from, model.bands[i - 1].to, `эпохи «${model.bands[i - 1].name}» и «${model.bands[i].name}» не стыкуются`);
    }

    /* Отдельно проверяем тот самый случай со скриншота: «Яндекс стажка»
       начинается 2024-06-01, но неделя 1511 началась 2024-05-30. Клетка
       должна быть цвета «Яндекса», а не «Свободного плавания». */
    const yandex = model.bands.find((b) => b.name === "Яндекс стажка");
    const svob = model.bands.find((b) => b.name === "Свободное плавание");
    const boundary = cells.find((c) => c.n === yandex.from);
    eq(boundary.epochBand, yandex.id, "клетка на границе «Яндекса» чужого цвета");
    eq(boundary.epoch, yandex.color, "цвет клетки на границе не «Яндекса»");
    eq(svob.to, yandex.from, "«Свободное плавание» залезает в «Яндекс»");
    eq(cells.find((c) => c.n === svob.to - 1).epochBand, svob.id, "последняя неделя «Свободного плавания» уже не его");

    /* Ховер по сетке спрашивает ту же полосу — значит подсветит ту эпоху,
       чей цвет у клетки. */
    eq(w.eval(`lifeBandAtWeek(${JSON.stringify(model.bands)}, ${yandex.from}).id`), yandex.id, "ховер по сетке выбрал не ту эпоху");
    eq(w.eval(`lifeBandAtWeek(${JSON.stringify(model.bands)}, ${svob.from}).id`), svob.id, "ховер не нашёл «Свободное плавание»");

    /* И на живой разметке: у клетки на границе — класс своей эпохи. */
    w.eval("switchTab('profile')");
    await sleep(150);
    w.eval("renderLife()");
    await sleep(150);
    const card = w.document.getElementById("lifeCard");
    /* Считаем только КЛЕТКИ: класс life-ep-cN есть ещё у чипов легенды и
       у плашек эпох, они к сетке не относятся. */
    const litCells = [...card.querySelectorAll(`.life-cell.life-ep-${yandex.color}`)];
    ok(litCells.length > 0, "на сетке нет клеток цвета «Яндекса»");
    eq(litCells.length, yandex.to - yandex.from, "клеток цвета «Яндекса» не столько, сколько недель в полосе");
    /* Ни одна клетка не несёт класс эпохи, которой нет в полосах. */
    const knownColors = new Set(model.bands.map((b) => b.color));
    const stray = [...card.querySelectorAll(".life-cell")].filter((el) => {
      const ep = [...el.classList].find((c) => /^life-ep-c\d+$/.test(c));
      return ep && !knownColors.has(ep.replace("life-ep-", ""));
    });
    eq(stray.length, 0, `клетки с цветом вне полос: ${stray.length}`);
  });

  /* ═══════════ §24. ПОДПИСИ ЭПОХ НЕ НАЛЕЗАЮТ ═══════════ */

  test("стена: подписи эпох раскладываются и не пересекаются", async () => {
    const { w } = await boot();
    /* Реальные эпохи: пять последних укладываются в одну-две строки сетки
       (недели, а не годы). Именно они и налезали друг на друга — у всех
       был один и тот же midY. */
    const items = [
      { id: "e1", name: "Ранние года", start: "1995-06-15", color: "c1" },
      { id: "e2", name: "Начальная школа", start: "2002-09-01", color: "c2" },
      { id: "e3", name: "Средняя школа", start: "2008-09-01", color: "c3" },
      { id: "e4", name: "Колледж", start: "2013-09-01", color: "c4" },
      { id: "e5", name: "Вуз", start: "2017-09-01", color: "c5" },
      { id: "e6", name: "Свободное плавание", start: "2021-09-01", color: "c6" },
      { id: "e7", name: "Яндекс стажка", start: "2024-06-01", color: "c7" },
      { id: "e8", name: "Доставка", start: "2024-09-02", color: "c8" },
      { id: "e9", name: "Чил", start: "2024-11-04", color: "c9" },
      { id: "e10", name: "HR", start: "2025-01-06", color: "c10" },
      { id: "e11", name: "Поиск работы", start: "2025-03-03", color: "c11" },
    ];
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: ${JSON.stringify(items)}, at: 1 }, marks: { items: [], at: 0 } }; lifeState()`);

    const model = JSON.parse(w.eval(`JSON.stringify(lifeGraphModel("1995-06-15", "2026-12-05", 74))`));
    const m = JSON.parse(w.eval(`JSON.stringify(lifeMetrics({ mode: "card", cell: 12 }))`));
    const sceneH = w.eval(`lifeMetrics({ mode: "card", cell: 12 }).heightFor(74)`);
    const placed = JSON.parse(w.eval(`JSON.stringify(bandLabelLayout(${JSON.stringify(model.bands)}, ${JSON.stringify(m)}, { x: ${m.gridRight}, width: ${m.rightPad - 6}, sceneH: ${sceneH} }))`));

    eq(placed.length, 11, "разложены не все подписи");

    /* 1. Попарно не пересекаются — свойство самого алгоритма, проверяем
       прямоугольниками, а не «на глаз». */
    let clashes = 0;
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const b = placed[j];
        const overlap = !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
        if (overlap) clashes++;
      }
    }
    eq(clashes, 0, `подписи налезают друг на друга: ${clashes} пар`);

    /* 2. Все внутри сцены по вертикали и справа от сетки по горизонтали. */
    ok(placed.every((p) => p.y >= m.numH - 0.5), "подпись вылезла выше сетки");
    ok(placed.every((p) => p.y + p.h <= sceneH + 0.5), "подпись вылезла ниже сцены");
    ok(placed.every((p) => p.x >= m.gridRight), "подпись левее правого края сетки");
    ok(placed.every((p) => p.x + p.w <= m.width + 0.5), "подпись вылезла за ширину сцены");

    /* 3. Порядок сверху вниз совпадает с порядком эпох (по времени начала). */
    const byId = {};
    model.bands.forEach((b) => (byId[b.id] = b));
    const order = placed.map((p) => byId[p.id].from);
    eq(order.every((f, i) => i === 0 || f >= order[i - 1]), true, "подписи идут не в порядке эпох");

    /* 4. У каждой подписи есть выноска к своей полосе, и она начинается
       ровно на правом краю сетки. */
    placed.forEach((p) => {
      ok(p.leader, `у «${p.name}» нет выноски`);
      eq(p.leader.x1, m.gridRight, `выноска «${p.name}» не от края сетки`);
      /* Якорь — середина полосы: выноска ведёт именно к своей эпохе. */
      const band = byId[p.id];
      const firstRow = Math.floor(band.from / 52);
      const lastRow = Math.floor((band.to - 1) / 52);
      const expectAnchor = m.numH + ((firstRow + lastRow + 1) / 2) * m.rowH - m.rowH / 2;
      eq(Math.round(p.leader.y1 * 100) / 100, Math.round(expectAnchor * 100) / 100, `якорь выноски «${p.name}» не в середине полосы`);
    });

    /* 5. Длинные названия переносятся на две строки и не режутся до огрызка. */
    const long = placed.find((p) => p.name === "Свободное плавание");
    ok(long, "длинной подписи нет в раскладке");
    ok(long.lines.length >= 1 && long.lines.length <= 2, `у «Свободное плавание» ${long.lines.length} строк`);
    ok(long.lines.join(" ").includes("Свобод"), "длинное название потеряло начало");
    ok(!/^[^а-яё]*$/.test(long.lines[0]), "строка подписи пустая");

    /* 5б. Эпоха, в которой живём сейчас, тянется до конца сетки: её «хвост» —
       будущее, закрашенное бледным. Якорить подпись по всей полосе нельзя —
       она уезжает к 50-й строке, далеко от остальных. Якорь считается по
       ПРОЖИТОЙ части [from, today+1), и у подписи появляется «· сейчас». */
    const todayWeekW = w.eval(`markWeekIndex("2026-12-05", "1995-06-15")`);
    const withToday = JSON.parse(w.eval(`JSON.stringify(bandLabelLayout(${JSON.stringify(model.bands)}, ${JSON.stringify(m)}, { x: ${m.gridRight}, width: ${m.rightPad - 6}, sceneH: ${sceneH}, todayWeek: ${todayWeekW} }))`));
    const current = withToday.find((p) => p.id === "e11");
    ok(current, "нет подписи текущей эпохи");
    eq(current.now, true, "текущая эпоха не помечена");
    eq(current.anchorTo, todayWeekW + 1, "якорь текущей эпохи не по прожитую часть");
    /* Якорь — центр прожитого отрезка, а не середины всей полосы. */
    const rowFrom = Math.floor(current.from / 52);
    const rowTo = Math.floor((current.anchorTo - 1) / 52);
    const expectAnchor = m.numH + ((rowFrom + rowTo + 1) / 2) * m.rowH - m.rowH / 2;
    eq(Math.round(current.anchorY * 100) / 100, Math.round(expectAnchor * 100) / 100, "якорь текущей эпохи не в центре прожитого отрезка");
    /* И это заметно выше середины всей полосы — иначе правка бессмысленна. */
    const wholeAnchor = m.numH + ((rowFrom + Math.floor((current.to - 1) / 52) + 1) / 2) * m.rowH - m.rowH / 2;
    ok(current.anchorY < wholeAnchor - 100, `якорь не сдвинулся к прожитому: ${current.anchorY} против ${wholeAnchor}`);
    /* Пометка «· сейчас» стоит в тексте, а полное имя — без неё. */
    ok(current.lines.join(" ").includes("сейчас"), "нет пометки «сейчас» в подписи");
    eq(current.name, "Поиск работы", "пометка попала в имя эпохи");
    eq(current.lines.join(" ").replace(" · сейчас", ""), "Поиск работы", "название исказилось пометкой");
    /* Пометка не обрезается раньше названия: она цела даже у длинного имени. */
    const longNow = JSON.parse(w.eval(`JSON.stringify(bandLabelLayout([{ id: "lng", name: "Работа и переезды в другую страну", color: "c1", from: 1550, to: 3848 }], ${JSON.stringify(m)}, { x: ${m.gridRight}, width: ${m.rightPad - 6}, sceneH: ${sceneH}, todayWeek: ${todayWeekW} }))`));
    ok(longNow[0].lines.join(" ").includes("сейчас"), "пометка обрезалась у длинного названия");
    eq(longNow[0].lines.length, 2, "длинное название с пометкой вылезло за две строки");

    /* Прошлые эпохи не изменились: явный todayWeek ничего им не делает. */
    const pastBefore = placed.find((p) => p.id === "e1");
    const pastAfter = withToday.find((p) => p.id === "e1");
    eq(pastAfter.anchorY, pastBefore.anchorY, "у прошлой эпохи сдвинулся якорь");
    eq(pastAfter.now, false, "прошлая эпоха помечена как текущая");

    /* Эпоха из будущего якорится по всей своей полосе. */
    const futureBand = [{ id: "fut", name: "Планы", color: "c2", from: 2000, to: 2100 }];
    const futPlaced = JSON.parse(w.eval(`JSON.stringify(bandLabelLayout(${JSON.stringify(futureBand)}, ${JSON.stringify(m)}, { x: ${m.gridRight}, width: ${m.rightPad - 6}, sceneH: ${sceneH}, todayWeek: ${todayWeekW} }))`));
    eq(futPlaced[0].now, false, "будущая эпоха помечена как текущая");
    eq(futPlaced[0].anchorTo, 2100, "будущая эпоха якорится не по всей полосе");

    /* Сцена целиком с текущей эпохой: по-прежнему без наложений и внутри. */
    let clashNow = 0;
    for (let i = 0; i < withToday.length; i++) {
      for (let j = i + 1; j < withToday.length; j++) {
        const a = withToday[i];
        const b = withToday[j];
        if (!(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)) clashNow++;
      }
    }
    eq(clashNow, 0, `с текущей эпохой подписи налезают: ${clashNow} пар`);
    ok(withToday.every((p) => p.y >= m.numH - 0.5 && p.y + p.h <= sceneH + 0.5), "с текущей эпохой подпись вылезла за сцену");

    /* 6. Сцена с одной эпохой: подпись стоит у её середины, без сдвигов. */
    const one = JSON.parse(w.eval(`JSON.stringify([{ id: "solo", name: "эпоха", color: "c1", from: 0, to: 520 }])`));
    const soloLayout = JSON.parse(w.eval(`JSON.stringify(bandLabelLayout(${JSON.stringify(one)}, ${JSON.stringify(m)}, { x: ${m.gridRight}, width: 140, sceneH: ${sceneH} }))`));
    eq(soloLayout.length, 1, "одна эпоха — не одна подпись");
    const solo = soloLayout[0];
    eq(Math.round((solo.y + solo.h / 2) * 10) / 10, Math.round(solo.anchorY * 10) / 10, "подпись одинокой эпохи не у её середины");

    /* 7. На живой разметке каждая плашка лежит в своей области и помечена
       своей эпохой: наведение не должно промахиваться. */
    w.eval("switchTab('profile')");
    await sleep(150);
    w.eval("renderLife()");
    await sleep(150);
    const card = w.document.getElementById("lifeCard");
    const hits = [...card.querySelectorAll(".life-band-hit")].map((r) => ({
      band: r.closest("[data-band]").dataset.band,
      x: Number(r.getAttribute("x")),
      y: Number(r.getAttribute("y")),
      w: Number(r.getAttribute("width")),
      h: Number(r.getAttribute("height")),
    }));
    eq(hits.length, 11, "на сетке не 11 областей наведения");
    let liveClashes = 0;
    for (let i = 0; i < hits.length; i++) {
      for (let j = i + 1; j < hits.length; j++) {
        const a = hits[i];
        const b = hits[j];
        if (!(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)) liveClashes++;
      }
    }
    eq(liveClashes, 0, `области наведения подписей налезают: ${liveClashes} пар`);
    /* Старая вертикальная подпись не вернулась. */
    const liveHtml = w.eval(`lifeGraphHTML({ mode: "card", cell: 12, today: "2026-12-05" })`);
    eq(/rotate\(-90\)/.test(liveHtml), false, "подпись эпохи снова вертикальная");
    /* Пометка «· сейчас» доехала до разметки, и полное имя осталось в title. */
    ok(/· сейчас/.test(liveHtml), "в разметке нет пометки «сейчас»");
    ok(/title="Поиск работы"/.test(liveHtml), "полное имя эпохи потерялось из title");
  });

  /* ═══════════ §25. ПАЛИТРА ═══════════ */

  test("стена: в палитре 12 цветов, старые c1–c8 остаются валидными", async () => {
    const { w } = await boot();
    const palette = JSON.parse(w.eval(`JSON.stringify(LIFE_PALETTE)`));
    eq(palette.length, 12, "в палитре не 12 цветов");
    eq(palette.slice(0, 8), ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"], "старые цвета переименованы");
    eq(new Set(palette).size, 12, "в палитре есть повторы");
    /* Каждому цвету есть человеческое имя — оно в подсказке формы. */
    const names = JSON.parse(w.eval(`JSON.stringify(LIFE_COLOR_NAMES)`));
    palette.forEach((c) => ok(names[c], `у цвета ${c} нет имени`));

    /* Все 12 цветов рисуются: класс на сетке и правило в стилях. */
    const css = readCss("styles.css");
    palette.forEach((c) => ok(new RegExp(`\\.life-ep-${c}\\s*\\{[^}]*background`).test(css), `в стилях нет цвета ${c}`));

    /* Одиннадцать эпох — все 11 цветов разные, «Чил» больше не совпадает
       с «Ранними годами». */
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: [], at: 1 }, marks: { items: [], at: 0 } }; lifeState()`);
    for (let i = 0; i < 11; i++) {
      w.eval(`addEpoch("эпоха ${i + 1}", "${2000 + i}-01-01", "${"c1"}")`);
    }
    /* Форма даёт выбрать каждый цвет, и он сохраняется как есть. */
    eq(w.eval(`addEpoch("проверка", "2015-05-05", "c11").items.slice(-1)[0].color`), "c11", "новый цвет не сохранился");
    /* Неизвестный цвет подменяется первым, а не ломает раскраску. */
    eq(w.eval(`addEpoch("странный", "2016-05-05", "c99").items.slice(-1)[0].color`), "c1", "неизвестный цвет не подменён");
    /* Старые данные с c8 читаются. */
    const kept = w.eval(`(function(){ const e = lifeEpochs().find((x) => x.name === "проверка"); return e ? e.color : null; })()`);
    eq(kept, "c11", "эпоха с новым цветом пропала из списка");
  });

  /* ═══════════ §22. ОДНА ФУНКЦИЯ РАЗМЕРА КЛЕТКИ ═══════════ */

  test("стена: размер клетки считается одной функцией, а не копиями чисел", async () => {
    const { w } = await boot();
    w.eval(`state.life = { birth: "1995-06-15", at: 1, years: 74, yearsAt: 2, epochs: { items: [] }, marks: { items: [] } }; lifeState()`);
    /* Метрики — единственный источник: ширина сцены складывается из них. */
    const m = JSON.parse(w.eval(`JSON.stringify(lifeMetrics({ mode: "card", cell: 12 }))`));
    eq(m.width, m.leftPad + m.ageW + m.gridW + m.rightPad + 4, "ширина сцены не из метрик");
    eq(m.gridX, m.leftPad + m.ageW, "левый край сетки не из метрик");

    /* Клетка карточки подбирается так, чтобы сцена влезла в её ширину: если
       бы в карточке считали по старым числам (без возраста и зон), сцена
       вылезала бы за край. Проверяем на нескольких ширинах. */
    const widths = [760, 820, 900, 1024, 1280];
    widths.forEach((pw) => {
      const lay = JSON.parse(w.eval(`JSON.stringify(lifeCardLayout({ clientWidth: ${pw} }))`));
      if (lay.mode !== "card") return;
      const mm = JSON.parse(w.eval(`JSON.stringify(lifeMetrics({ mode: "card", cell: ${lay.cell} }))`));
      ok(mm.width <= pw - 36 + 2, `при ${pw} px сцена ${mm.width} не влезает в карточку`);
      ok(lay.cell >= 4, `при ${pw} px клетка мельче 4: ${lay.cell}`);
    });

    /* Узкий режим: сцена без выносок и возраста — только сетка. */
    const n = JSON.parse(w.eval(`JSON.stringify(lifeMetrics({ mode: "narrow", cell: 8 }))`));
    eq(n.leftPad, 0, "в узком режиме остались выноски");
    eq(n.ageW, 0, "в узком режиме остался возраст");
    eq(n.rightPad, 0, "в узком режиме остались подписи эпох");

    /* Номер недели по координатам: зазор относится к ближайшей клетке,
       поэтому центр клетки и её правый край дают один и тот же номер. */
    const at = (x, y) => w.eval(`lifeWeekAtPoint(${x}, ${y}, { cell: 12, gap: 2, pitch: 14, gridX: 0 }, 3848)`);
    eq(at(6, 6), 0, "центр первой клетки не нулевая неделя");
    eq(at(11, 6), 0, "правая половина клетки уехала в соседнюю");
    eq(at(15, 6), 1, "зазор не относится к ближайшей клетке");
    eq(at(6, 20), 52, "вторая строка не начинается с 52-й недели");
    eq(at(-4, 6), null, "левее сетки номер всё равно считается");
    eq(at(6, -3), null, "выше сетки номер всё равно считается");

    /* Эпоха по номеру недели: полуинтервал [from, to). */
    w.eval(`window.__bands = [{ id: "a", from: 324, to: 1290 }, { id: "b", from: 1290, to: 1700 }]`);
    eq(w.eval(`lifeBandAtWeek(window.__bands, 324).id`), "a", "первая неделя эпохи не в ней");
    eq(w.eval(`lifeBandAtWeek(window.__bands, 1289).id`), "a", "последняя неделя эпохи выпала");
    eq(w.eval(`lifeBandAtWeek(window.__bands, 1290).id`), "b", "неделя начала следующей эпохи ушла в предыдущую");
    eq(w.eval(`lifeBandAtWeek(window.__bands, 5000)`), null, "за пределами эпох что-то нашлось");
  });

}

/* Поведенческие тесты «Старта дня»: метка первого рабочего действия дня,
   границы бонуса и карточка на главной. Гоняют настоящий код
   (index.html + data.js + app.js + daystart.js + levels.js в jsdom). */

export function register({ test, eq, ok, boot, sleep, read }) {
  /* ═══════════ §1. ГРАНИЦЫ БОНУСА ═══════════ */

  test("старт дня: бонус по границам — 06:00 и 09:59 дают 15, 10:00 и 11:59 — 8, 12:00 и позже — 0", async () => {
    const { w } = await boot();
    /* Время собираем локальными часами: startBonusFor читает getHours()/
       getMinutes(), а не UTC. Так тест не зависит от часового пояса машины. */
    const bonusAt = (h, m) => w.eval(`startBonusFor(new Date(2026, 4, 10, ${h}, ${m}, 0).toISOString())`);
    eq(bonusAt(6, 0), 15, "06:00");
    eq(bonusAt(9, 59), 15, "09:59");
    eq(bonusAt(10, 0), 8, "10:00");
    eq(bonusAt(11, 59), 8, "11:59");
    eq(bonusAt(12, 0), 0, "12:00");
    eq(bonusAt(18, 30), 0, "18:30");
    /* Мусор вместо времени — не бонус и не падение. */
    eq(w.eval('startBonusFor("не дата")'), 0, "мусор");
    eq(w.eval("startBonusFor(null)"), 0, "null");
  });

  /* ═══════════ §2. МЕТКА СТАВИТСЯ ОДИН РАЗ ═══════════ */

  test("старт дня: метка ставится один раз за день и не перезаписывается", async () => {
    const { w } = await boot();
    eq(w.eval("JSON.stringify(state.dayStartAt)"), "{}", "при открытии метки быть не должно");

    /* Первое рабочее действие — минуты блока. */
    w.eval('addHours(todayKey(), "ulbi", 15)');
    await sleep(60);
    const first = w.eval("JSON.stringify(state.dayStartAt)");
    ok(first !== "{}", "метка не появилась после первого действия");
    const stamp = JSON.parse(first)[w.eval("todayKey()")];
    ok(typeof stamp === "string" && Number.isFinite(new Date(stamp).getTime()), `метка не ISO-время: ${stamp}`);

    /* Ещё действия — метка та же, старые не удаляются. */
    w.__advance(3 * 60 * 60 * 1000);
    w.eval('addHours(todayKey(), "leetcode", 30)');
    await sleep(60);
    eq(w.eval("JSON.stringify(state.dayStartAt)"), first, "метка перезаписалась вторым действием");
    eq(w.eval("Object.keys(state.dayStartAt).length"), 1, "записей за день больше одной");
  });

  /* ═══════════ §3. ОТКРЫТИЕ САЙТА — НЕ СТАРТ ═══════════ */

  test("старт дня: просто открыть сайт — не старт, а запуск таймера — старт", async () => {
    const { w } = await boot();
    await sleep(120);
    eq(w.eval("JSON.stringify(state.dayStartAt)"), "{}", "метка появилась от одного открытия");

    w.eval('startTimer("jobs")');
    await sleep(120);
    const key = w.eval("todayKey()");
    ok(w.eval(`Boolean(state.dayStartAt[todayKey()])`), "запуск таймера не поставил метку");
    ok(Number.isFinite(new Date(w.eval(`state.dayStartAt[todayKey()]`)).getTime()), `метка не время: ${key}`);
  });

  /* ═══════════ §4. XP НЕ ХРАНИТСЯ ═══════════ */

  test("старт дня: XP считается из метки, а не хранится, и только за день с работой", async () => {
    const { w } = await boot();
    eq(w.eval("__vpLevels.computeXp().parts.start"), 0, "пустой день дал бонус");

    w.eval('addHours(todayKey(), "ulbi", 15)');
    await sleep(60);
    const xp = JSON.parse(w.eval("JSON.stringify(__vpLevels.computeXp())"));
    const bonus = w.eval(`startBonusFor(state.dayStartAt[todayKey()])`);
    eq(xp.parts.start, bonus, "бонус в XP не совпал с меткой");
    ok(xp.parts.start > 0, "бонус не попал в общий счёт");
    eq(xp.stats.starts, 1, "ранний старт не посчитан");

    /* Метка без минут (пустой день) бонуса не даёт: старт — это работа. */
    const key = w.eval("todayKey()");
    w.eval(`state.hours = {}; state.dayStartAt[${JSON.stringify(key)}] = "2026-01-04T07:00:00"; __vpLevels.computeXp()`);
    eq(w.eval("__vpLevels.computeXp().parts.start"), 0, "бонус начислен за день без минут");

    /* Никакого отдельного хранилища XP: только dayStartAt. */
    const raw = w.eval(`localStorage.getItem("vp-tracker-v1")`);
    ok(!/xp|bonus/i.test(raw), "в localStorage появилось поле XP или бонуса");
  });

  /* ═══════════ §5. РАБОТА ДО ОБНОВЛЕНИЯ ═══════════ */

  test("старт дня: работа до обновления сайта не превращается в вечерний старт", async () => {
    const { w } = await boot();
    const key = w.eval("todayKey()");
    /* Часы сдвигаем на вечер того же дня: иначе «утро 07:40» на машине,
       где сейчас ночь, лежало бы в будущем и тест зависел бы от часа запуска. */
    const evening = new Date();
    evening.setHours(19, 0, 0, 0);
    w.__setSkew(evening.getTime() - Date.now());
    await sleep(30);
    /* День, где минуты записаны утром, а метки ещё нет — так выглядит
       устройство, обновившее сайт после утренней работы. */
    const morning = w.eval(`(function(){
      const d = new Date(); d.setHours(7, 40, 0, 0);
      return d.toISOString();
    })()`);
    w.eval(`(function(){
      state.hours[${JSON.stringify(key)}] = { ulbi: { min: 45, minAt: new Date(${JSON.stringify(morning)}).getTime() } };
      state.dayStartAt = {};
    })()`);
    w.eval("save()");
    await sleep(60);

    const stamp = w.eval(`state.dayStartAt[todayKey()]`);
    ok(stamp, "метка не появилась при уже накопленных минутах");
    const got = w.eval(`new Date(state.dayStartAt[todayKey()]).getHours()`);
    eq(got, 7, "метка ушла на вечер вместо утра");
    eq(w.eval(`startBonusFor(state.dayStartAt[todayKey()])`), 15, "утренняя работа не дала бонус");
  });

  /* ═══════════ §6. КАРТОЧКА ═══════════ */

  test("старт дня: карточка на главной — обратный отсчёт и кнопка таймера", async () => {
    const { w } = await boot();
    /* Карточка создаётся при загрузке и стоит перед плашкой «Сейчас». */
    const card = w.document.getElementById("startCard");
    ok(card, "карточки #startCard нет на странице");
    ok(card.classList.contains("start-card"), "у карточки нет класса start-card");
    ok(!card.hidden, "карточка спрятана на сегодняшнем дне");
    const nowCard = w.document.getElementById("nowCard");
    ok(nowCard && card.nextElementSibling === nowCard, "карточка стоит не перед плашкой «Сейчас»");

    const text = card.textContent.replace(/\s+/g, " ");
    ok(/Старт дня/.test(text), "в карточке нет заголовка «Старт дня»");
    ok(/до \d{2}:\d{2}/.test(text), `в карточке нет обратного отсчёта до окна: ${text.slice(0, 120)}`);

    /* Кнопка запускает таймер по блоку из расписания. */
    const btn = card.querySelector("[data-start-timer]");
    ok(btn, "в карточке нет кнопки таймера");
    const blockId = btn.dataset.startTimer;
    ok(blockId, "у кнопки нет блока");
    btn.click();
    await sleep(150);
    ok(w.eval(`Boolean(timerFor(todayKey(), ${JSON.stringify(blockId)}))`), "кнопка не запустила таймер");
    ok(w.eval("Boolean(state.dayStartAt[todayKey()])"), "кнопка не поставила метку старта");

    /* После старта карточка показывает акцентное «день начат». */
    ok(card.classList.contains("start-done"), `карточка не в состоянии start-done: ${card.className}`);
    ok(/День начат в \d{2}:\d{2}/.test(card.textContent.replace(/\s+/g, " ")), "нет отметки времени старта");
  });
}

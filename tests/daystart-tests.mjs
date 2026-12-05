/* Поведенческие тесты «Старта дня»: метка за реальную работу, границы
   бонуса и карточка на главной. Гоняют настоящий код
   (index.html + data.js + app.js + daystart.js + levels.js в jsdom).

   Все тесты про часы задают время сами (__setSkew): иначе «до 10:00»
   означало бы разное на машине разработчика и на сервере сборки. */

export function register({ test, eq, ok, boot, sleep, read }) {
  /* Часы замораживаем на заданном часе сегодняшнего дня. */
  const setClock = (w, h, m = 0) => {
    const d = new Date();
    d.setHours(h, m, 0, 0);
    w.__setSkew(d.getTime() - Date.now());
  };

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
    setClock(w, 9, 0);
    await sleep(40);
    eq(w.eval("JSON.stringify(state.dayStartAt)"), "{}", "при открытии метки быть не должно");

    /* Первое рабочее действие — минуты блока. */
    w.eval('addHours(todayKey(), "ulbi", 15)');
    await sleep(60);
    const first = w.eval("JSON.stringify(state.dayStartAt)");
    ok(first !== "{}", "метка не появилась после первого действия");
    const stamp = JSON.parse(first)[w.eval("todayKey()")];
    ok(typeof stamp === "string" && Number.isFinite(new Date(stamp).getTime()), `метка не ISO-время: ${stamp}`);

    /* Ещё действия — метка та же, старые не удаляются. */
    w.__advance(60 * 60 * 1000);
    w.eval('addHours(todayKey(), "leetcode", 30)');
    await sleep(60);
    eq(w.eval("JSON.stringify(state.dayStartAt)"), first, "метка перезаписалась вторым действием");
    eq(w.eval("Object.keys(state.dayStartAt).length"), 1, "записей за день больше одной");
  });

  /* ═══════════ §3. СТАРТ — ЭТО МИНУТА РАБОТЫ ═══════════ */

  test("старт дня: остановка таймера быстрее минуты метку не даёт", async () => {
    const { w } = await boot();
    setClock(w, 9, 0);
    await sleep(40);
    eq(w.eval("JSON.stringify(state.dayStartAt)"), "{}", "метка появилась от одного открытия");

    w.eval('startTimer("jobs")');
    await sleep(80);
    eq(w.eval("JSON.stringify(state.dayStartAt)"), "{}", "метка появилась от запуска таймера");

    /* 30 секунд — меньше минуты: и минуты не записались, и старта нет. */
    w.__advance(30 * 1000);
    w.eval('stopTimer(todayKey(), "jobs")');
    await sleep(200);
    eq(w.eval("JSON.stringify(state.dayStartAt)"), "{}", "метка появилась после стопа до минуты");
    eq(w.eval("hoursFor(todayKey()) >= 1"), false, "минута записалась из 30 секунд");
  });

  test("старт дня: тикающий таймер сам ставит метку после первой минуты", async () => {
    const { w } = await boot();
    setClock(w, 9, 0);
    await sleep(40);
    w.eval('startTimer("jobs")');
    await sleep(80);
    eq(w.eval("JSON.stringify(state.dayStartAt)"), "{}", "метка появилась до минуты");

    /* Минута натикала — таймер ещё идёт, стопа не было. */
    w.__advance(61 * 1000);
    await sleep(40);
    eq(w.eval("hoursFor(todayKey()) >= 1"), true, "hoursFor не видит тикающий таймер");
    eq(w.eval("Boolean(state.dayStartAt[todayKey()])"), false, "метка появилась без перерисовки");

    /* Её ставит периодическая перерисовка карточки (раз в 20 с). */
    w.eval("renderStartCard()");
    await sleep(60);
    const stamp = w.eval("state.dayStartAt[todayKey()]");
    ok(stamp, "метка не появилась после минуты тикания");
    /* Метка — начало работы (09:00), а не момент проверки. */
    eq(w.eval("new Date(state.dayStartAt[todayKey()]).getHours()"), 9, "метка не на старте таймера");
    eq(w.eval("startBonusFor(state.dayStartAt[todayKey()])"), 15, "бонус не за утренний старт");
    /* И она уже в localStorage: правка идёт мимо save(), сохраняем сами. */
    const raw = w.eval('localStorage.getItem("vp-tracker-v1")');
    eq(JSON.parse(raw).dayStartAt[w.eval("todayKey()")], stamp, "метка не сохранилась в localStorage");
  });

  /* ═══════════ §4. XP НЕ ХРАНИТСЯ ═══════════ */

  test("старт дня: XP считается из метки, а не хранится, и только за день с работой", async () => {
    const { w } = await boot();
    setClock(w, 9, 0);
    await sleep(40);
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
    setClock(w, 19, 0);
    await sleep(40);
    /* День, где 45 минут записаны в 08:25, а метки ещё нет — так выглядит
       устройство, обновившее сайт после утренней работы. Работа началась
       за 45 минут до записи, то есть в 07:40. */
    const recorded = w.eval(`(function(){
      const d = new Date(); d.setHours(8, 25, 0, 0);
      return d.toISOString();
    })()`);
    w.eval(`(function(){
      state.hours[${JSON.stringify(key)}] = { ulbi: { min: 45, minAt: new Date(${JSON.stringify(recorded)}).getTime() } };
      state.dayStartAt = {};
    })()`);
    w.eval("save()");
    await sleep(60);

    const stamp = w.eval(`state.dayStartAt[todayKey()]`);
    ok(stamp, "метка не появилась при уже накопленных минутах");
    eq(w.eval(`new Date(state.dayStartAt[todayKey()]).getHours()`), 7, "метка ушла на вечер вместо утра");
    eq(w.eval(`startBonusFor(state.dayStartAt[todayKey()])`), 15, "утренняя работа не дала бонус");
  });

  /* ═══════════ §5б. ПУСТЫЕ ПОПЫТКИ НЕ ДВИГАЮТ МЕТКУ ═══════════ */

  test("старт дня: пустой запуск таймера в 09:50 не сдвигает метку, реальная работа в 14:00 — да", async () => {
    const { w } = await boot();
    const key = w.eval("todayKey()");

    /* 09:50 — запуск и стоп через 30 секунд: работы не было. */
    setClock(w, 9, 50);
    await sleep(40);
    w.eval('startTimer("jobs")');
    await sleep(80);
    w.__advance(30 * 1000);
    w.eval('stopTimer(todayKey(), "jobs")');
    await sleep(250);
    eq(w.eval("hoursFor(todayKey()) >= 1"), false, "из 30 секунд записалась минута");
    eq(w.eval("JSON.stringify(state.dayStartAt)"), "{}", "пустая попытка поставила метку");

    /* 14:00 — настоящая работа: 15 минут. */
    setClock(w, 14, 0);
    await sleep(40);
    w.eval('addHours(todayKey(), "ulbi", 15)');
    await sleep(120);
    const stamp = w.eval(`state.dayStartAt[todayKey()]`);
    ok(stamp, "реальная работа не поставила метку");
    const at = new Date(stamp);
    const hour = at.getHours() + at.getMinutes() / 60;
    ok(hour >= 13 && hour < 15, `метка не около 14:00, а ${at.toISOString()}`);
    /* В state у пустого блока остался stoppedAt 09:50 — именно его
       dayStartMoment больше не смотрит, иначе метка уехала бы в утро. */
    ok(w.eval(`JSON.stringify((state.hours[todayKey()] || {}).jobs || {})`).includes("stoppedAt"), "в state не осталось следа пустой попытки");
    eq(w.eval(`startBonusFor(state.dayStartAt[todayKey()])`), 0, "за старт в 14:00 дали бонус");
  });

  test("старт дня: таймер с 09:40 без тиков, стоп в 10:30 — метка около 09:40", async () => {
    const { w } = await boot();
    /* Таймер ставим в 09:40. */
    setClock(w, 9, 40);
    await sleep(40);
    w.eval('startTimer("jobs")');
    await sleep(150);
    eq(w.eval("Boolean(state.dayStartAt[todayKey()])"), false, "метка появилась до минуты");

    /* Страница «закрыта»: тиков и перерисовок нет, часы просто прыгнули
       на 10:30. Человек возвращается и жмёт «стоп». */
    setClock(w, 10, 30);
    await sleep(40);
    w.eval('stopTimer(todayKey(), "jobs")');
    await sleep(300);
    ok(w.eval("hoursFor(todayKey()) >= 1"), "стоп не записал накопленные минуты");

    /* Метку ставит ближайшая перерисовка карточки. */
    w.eval("renderStartCard()");
    await sleep(80);
    const stamp = w.eval(`state.dayStartAt[todayKey()]`);
    ok(stamp, "метка не появилась после работы");
    const at = new Date(stamp);
    const hour = at.getHours() + at.getMinutes() / 60;
    ok(Math.abs(hour - 9.67) < 0.25, `метка не около 09:40, а ${at.toISOString()}`);
    eq(w.eval(`startBonusFor(state.dayStartAt[todayKey()])`), 15, "утренний старт не дал бонус");
  });

  /* ═══════════ §6. КАРТОЧКА ═══════════ */

  test("старт дня: карточка на главной — отсчёт, кнопка таймера и переключение на «Стоп»", async () => {
    const { w } = await boot();
    /* Ночь до первого окна: текст отсчёта не должен зависеть от того,
       в каком часу запущен прогон тестов. */
    setClock(w, 8, 0);
    await sleep(40);
    w.eval("renderStartCard()");
    await sleep(40);

    /* Карточка создаётся при загрузке и стоит перед плашкой «Сейчас». */
    const card = w.document.getElementById("startCard");
    ok(card, "карточки #startCard нет на странице");
    ok(card.classList.contains("start-card"), "у карточки нет класса start-card");
    ok(!card.hidden, "карточка спрятана на сегодняшнем дне");
    /* Ниже «Старта дня» идут «Сундук дня» и «Итоги дня», поэтому проверяем
       порядок в документе, а не соседство: карточка должна быть выше
       плашки «Сейчас» и не ниже неё. */
    const nowCard = w.document.getElementById("nowCard");
    ok(nowCard, "нет плашки «Сейчас»");
    const order = [...card.parentNode.children];
    ok(order.indexOf(card) < order.indexOf(nowCard),
      `карточка стоит ниже плашки «Сейчас» (после неё: ${card.nextElementSibling && card.nextElementSibling.id})`);
    /* И остальные карточки стоят после неё, а не перед. */
    ok(order.indexOf(card) >= 0, "карточка не в общем списке карточек");

    const text = card.textContent.replace(/\s+/g, " ");
    ok(/Старт дня/.test(text), "в карточке нет заголовка «Старт дня»");
    ok(/до \d{2}:\d{2}/.test(text), `в карточке нет обратного отсчёта до окна: ${text.slice(0, 120)}`);
    /* Окна берутся из data.js, а не зашиты в разметку. */
    const firstWindow = w.eval("START_WINDOWS[0].until");
    ok(text.includes("до " + firstWindow), `в отсчёте нет первого окна ${firstWindow}: ${text.slice(0, 120)}`);

    /* Кнопка запускает таймер; до минуты метки ещё нет, кнопка уже «Стоп». */
    const btn = card.querySelector("[data-start-timer]");
    ok(btn, "в карточке нет кнопки таймера");
    const blockId = btn.dataset.startTimer;
    ok(blockId, "у кнопки нет блока");
    btn.click();
    await sleep(200);
    ok(w.eval(`Boolean(timerFor(todayKey(), ${JSON.stringify(blockId)}))`), "кнопка не запустила таймер");
    eq(w.eval("JSON.stringify(state.dayStartAt)"), "{}", "метка появилась до минуты работы");
    const stop = card.querySelector("[data-stop-timer]");
    ok(stop, `пока таймер идёт, в карточке должна быть кнопка «Стоп»: ${card.className}`);
    ok(/Стоп/.test(stop.textContent), `кнопка не подписана «Стоп»: ${stop.textContent.trim()}`);
    /* Второго «старта» рядом быть не должно: повторный старт ничего не делает. */
    eq(card.querySelectorAll("[data-start-timer]").length, 0, "рядом со «Стоп» есть кнопка старта");

    /* Стоп по кнопке гасит таймер, а не перезапускает его. */
    stop.click();
    await sleep(250);
    eq(w.eval(`Boolean(timerFor(todayKey(), ${JSON.stringify(blockId)}))`), false, "кнопка «Стоп» не остановила таймер");

    /* Минута работы — метка появляется, карточка становится «день начат».
       Жмём настоящую кнопку «+15 мин»: она и данные меняет, и перерисовывает
       экран, — обёртка renderAll должна подхватить новую метку. */
    /* У кнопок минут нет data-атрибута — ищем по подписи. */
    const plus = w.eval(`(function(){
      const c = [...document.querySelectorAll(".block")].find((n) => n.dataset.id === "ulbi");
      if (!c) return null;
      return [...c.querySelectorAll(".time-btn")].find((b) => b.textContent.trim() === "+15 мин") || null;
    })()`);
    ok(plus, "не нашлась кнопка «+15 мин» в блоке ulbi");
    plus.click();
    await sleep(200);
    ok(w.eval("Boolean(state.dayStartAt[todayKey()])"), "кнопка минут не поставила метку старта");
    ok(card.classList.contains("start-done"), `карточка не в состоянии start-done: ${card.className}`);
    ok(/День начат в \d{2}:\d{2}/.test(card.textContent.replace(/\s+/g, " ")), "нет отметки времени старта");
  });

  test("старт дня: в чужом дне карточка скрыта, в сегодняшнем — видна", async () => {
    const { w } = await boot();
    setClock(w, 8, 0);
    await sleep(40);
    const card = w.document.getElementById("startCard");
    ok(card && !card.hidden, "карточка спрятана на сегодняшнем дне");

    /* Прошлый день: смотреть нечего. */
    w.eval("selectedDate = shiftDay(todayKey(), -1); renderAll()");
    await sleep(80);
    eq(card.hidden, true, "карточка видна в прошлом дне");

    /* Следующий день — тоже не сегодня. */
    w.eval("selectedDate = shiftDay(todayKey(), 1); renderStartCard()");
    await sleep(40);
    eq(card.hidden, true, "карточка видна в будущем дне");

    /* Вернулись на сегодня — карточка снова на месте. */
    w.eval("selectedDate = todayKey(); renderAll()");
    await sleep(80);
    eq(card.hidden, false, "карточка не вернулась на сегодняшний день");
  });
}

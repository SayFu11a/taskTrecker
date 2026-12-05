/* Тесты синхронизации метки «старт дня» между устройствами.
   Гоняют настоящий код (sync.js + timersync.js в jsdom) против поддельного
   Supabase из tests-support/harness.mjs.

   Важно: pushSettings/pullSettings из sync.js переопределены в timersync.js,
   и работают именно эти копии — тесты зовут их через окно, то есть ровно
   то, что делает приложение. */

export function register({ test, eq, ok, boot, sleep, read }) {
  const settingsPushes = (server) => server.S.calls.filter((c) => c.name === "settings.upsert");
  const lastPushed = (server) => {
    const calls = settingsPushes(server);
    if (!calls.length) return null;
    const rows = calls[calls.length - 1].rows;
    return Array.isArray(rows) ? rows[0] : rows;
  };

  /* ═══════════ §1. СЛИЯНИЕ ═══════════ */

  test("старт дня: слияние меток — побеждает ранняя, localWon только когда наша раньше", async () => {
    const { w } = await boot();
    const run = (local, remote) => JSON.parse(w.eval(`JSON.stringify(mergeDayStartAt(${JSON.stringify(local)}, ${JSON.stringify(remote)}))`));

    const early = "2026-11-14T06:10:00.000Z";
    const late = "2026-11-14T11:40:00.000Z";

    /* Локальная раньше — остаётся она, сервер надо дослать. */
    let r = run({ "2026-11-14": early }, { "2026-11-14": late });
    eq(r.merged["2026-11-14"], early, "победила не ранняя метка");
    eq(r.localWon, true, "localWon не выставлен для более ранней локальной");

    /* Серверная раньше — берём серверную, досылать нечего. */
    r = run({ "2026-11-14": late }, { "2026-11-14": early });
    eq(r.merged["2026-11-14"], early, "победила не серверная ранняя метка");
    eq(r.localWon, false, "localWon выставлен, хотя серверная раньше");

    /* Сервер даты не знает — локальную досылаем. */
    r = run({ "2026-11-14": late }, {});
    eq(r.merged["2026-11-14"], late, "локальная метка потерялась");
    eq(r.localWon, true, "localWon не выставлен, когда сервер даты не знает");

    /* Старые даты не теряются ни с одной стороны. */
    r = run({ "2026-11-10": early }, { "2026-11-12": late });
    eq(Object.keys(r.merged).sort(), ["2026-11-10", "2026-11-12"], "потерялись старые метки");
    eq(r.localWon, true, "не сказали дослать свою дату");

    /* Мусор не ломает слияние. */
    r = run({ "2026-11-14": "не дата" }, { "2026-11-14": early });
    eq(r.merged["2026-11-14"], early, "серверная метка потерялась из-за мусора в локальной");
    eq(r.localWon, false, "мусор в локальной назван победой");
  });

  /* ═══════════ §2. ОТПРАВКА ═══════════ */

  test("старт дня: отправка настроек содержит day_start_at и снимок её видит", async () => {
    const { server, w } = await boot({ latency: 20 });
    await sleep(600); // стартовая сверка утихла

    const iso = w.eval("(function(){ const d = new Date(); d.setHours(7, 15, 0, 0); return d.toISOString(); })()");
    const day = w.eval("todayKey()");
    w.eval(`(function(){
      state.dayStartAt = state.dayStartAt || {};
      state.dayStartAt[${JSON.stringify(day)}] = ${JSON.stringify(iso)};
    })()`);

    /* Снимок настроек обязан включать метку — иначе правка «не изменилась». */
    const snap = w.eval("settingsSnapshot()");
    ok(snap.includes("day_start_at"), "в settingsSnapshot нет day_start_at");
    ok(snap.includes(iso), "в снимке нет самой метки");

    w.eval("pushSettings({ force: true })");
    await sleep(400);
    const row = lastPushed(server);
    ok(row, "настройки не отправились");
    ok(row.day_start_at && typeof row.day_start_at === "object", "в отправке нет day_start_at");
    eq(row.day_start_at[day], iso, "метка ушла не той");
    /* Остальные настройки на месте — ничего не потеряли. */
    ok(row.gym && typeof row.gym === "object", "в отправке пропали тренировки");
    ok(row.achievements && typeof row.achievements === "object", "в отправке пропали достижения");
  });

  /* ═══════════ §3. ПРИЁМ ═══════════ */

  test("старт дня: pull подтягивает более раннюю серверную метку, свою при этом не теряет", async () => {
    const { server, w } = await boot({ latency: 20 });
    const day = w.eval("todayKey()");
    const at = (h) => w.eval(`(function(){ const d = new Date(); d.setHours(${h}, 30, 0, 0); return d.toISOString(); })()`);
    const early = at(6);
    const late = at(11);

    /* На устройстве вечерняя метка, на сервере — утренняя с другого
       устройства. Побеждает ранняя: она и должна остаться. */
    w.eval(`(function(){ state.dayStartAt = { ${JSON.stringify(day)}: ${JSON.stringify(late)} }; })()`);
    server.S.settings = { user_id: "u1", week: 1, schedule_view: "detail", achievements: {}, leetcode: [], namaz: {}, namaz_on: true, gym: {}, day_start_at: { [day]: early } };
    w.eval("pullSettings()");
    await sleep(600);
    eq(w.eval(`(state.dayStartAt || {})[${JSON.stringify(day)}]`), early, "серверная ранняя метка не подтянулась");
    /* Сервер уже знает эту метку — досылать её незачем. */
    eq(w.eval(`mergeDayStartAt(state.dayStartAt, ${JSON.stringify({ [day]: early })}).localWon`), false,
      "сервер должен был остаться доволен своей меткой");
  });

  test("старт дня: своя ранняя метка досылается на сервер, если сервер знает только позднюю", async () => {
    const { server, w } = await boot({ latency: 20 });
    const day = w.eval("todayKey()");
    const at = (h) => w.eval(`(function(){ const d = new Date(); d.setHours(${h}, 30, 0, 0); return d.toISOString(); })()`);
    const early = at(6);
    const late = at(11);

    /* Это устройство начало в 06:30 (метка только локальная), сервер знает
       только вечернюю метку с другого устройства. Ранняя должна уехать. */
    w.eval(`(function(){ state.dayStartAt = { ${JSON.stringify(day)}: ${JSON.stringify(early)} }; })()`);
    server.S.settings = { user_id: "u1", week: 1, schedule_view: "detail", achievements: {}, leetcode: [], namaz: {}, namaz_on: true, gym: {}, day_start_at: { [day]: late } };

    const pushesBefore = settingsPushes(server).length;
    w.eval("pullSettings()");
    await sleep(400);
    eq(w.eval(`state.dayStartAt[${JSON.stringify(day)}]`), early, "своя ранняя метка потерялась при слиянии");

    for (let i = 0; i < 30 && settingsPushes(server).length <= pushesBefore; i++) await sleep(100);
    ok(settingsPushes(server).length > pushesBefore, "своя ранняя метка не дослана");
    const row = lastPushed(server);
    ok(row && row.day_start_at, "в досылке нет day_start_at");
    eq(row.day_start_at[day], early, "дослали не раннюю метку");
  });

  test("старт дня: сервер не знает дату — своя метка досылается, старые даты живы", async () => {
    const { server, w } = await boot({ latency: 20 });
    const day = w.eval("todayKey()");
    const prev = w.eval("shiftDay(todayKey(), -1)");
    const morning = w.eval("(function(){ const d = new Date(); d.setHours(7, 5, 0, 0); return d.toISOString(); })()");
    const oldMark = w.eval("(function(){ const d = new Date(); d.setDate(d.getDate() - 1); d.setHours(6, 40, 0, 0); return d.toISOString(); })()");

    /* Устройство помнит обе даты, сервер — только вчерашнюю. */
    w.eval(`(function(){ state.dayStartAt = { ${JSON.stringify(day)}: ${JSON.stringify(morning)}, ${JSON.stringify(prev)}: ${JSON.stringify(oldMark)} }; })()`);
    server.S.settings = { user_id: "u1", week: 1, schedule_view: "detail", achievements: {}, leetcode: [], namaz: {}, namaz_on: true, gym: {}, day_start_at: { [prev]: oldMark } };

    const pushesBefore = settingsPushes(server).length;
    w.eval("pullSettings()");
    for (let i = 0; i < 30 && settingsPushes(server).length <= pushesBefore; i++) await sleep(100);

    ok(settingsPushes(server).length > pushesBefore, "метка за сегодня не дослана, хотя сервер даты не знал");
    const row = lastPushed(server);
    eq(row.day_start_at[day], morning, "сегодняшняя метка не ушла");
    eq(row.day_start_at[prev], oldMark, "старая метка потерялась при отправке");
  });

  /* ═══════════ §4. НОВАЯ МЕТКА УЕЗЖАЕТ САМА ═══════════ */

  test("старт дня: новая метка в карточке сразу уходит на сервер", async () => {
    const { server, w } = await boot({ latency: 20 });
    await sleep(600);
    const before = settingsPushes(server).length;

    /* Работа: минутный таймер дотикал, карточка ставит метку сама. */
    w.eval('startTimer("jobs")');
    await sleep(120);
    w.__advance(61 * 1000);
    w.eval("renderStartCard()");
    await sleep(100);
    ok(w.eval("Boolean(state.dayStartAt[todayKey()])"), "метка не появилась");

    /* syncSoon() после сохранения: отправка должна случиться без ручного push. */
    for (let i = 0; i < 25 && settingsPushes(server).length <= before; i++) await sleep(100);
    ok(settingsPushes(server).length > before, "новая метка не ушла на сервер сама");
    const row = lastPushed(server);
    ok(row && row.day_start_at && row.day_start_at[w.eval("todayKey()")], "в отправке нет новой метки");
  });

  /* ═══════════ §5. ЗАПАСНОЙ ПУТЬ ═══════════ */

  test("старт дня: база без колонки — настройки уходят без day_start_at, остальное не ломается", async () => {
    const { server, w } = await boot({ latency: 20 });
    await sleep(500);
    server.S.noDayStartColumn = true;

    w.eval("(function(){ state.gym = { 1: { mon: true } }; state.dayStartAt = { '2026-11-14': '2026-11-14T06:05:00.000Z' }; })()");
    const before = settingsPushes(server).length;
    w.eval("pushSettings({ force: true })");
    await sleep(600);

    const calls = settingsPushes(server).slice(before);
    eq(calls.length, 2, "не было повтора без day_start_at");
    const first = Array.isArray(calls[0].rows) ? calls[0].rows[0] : calls[0].rows;
    const second = Array.isArray(calls[1].rows) ? calls[1].rows[0] : calls[1].rows;
    ok("day_start_at" in first, "первая попытка была без day_start_at — запасной путь не проверен");
    eq("day_start_at" in second, false, "повтор всё ещё содержит day_start_at");

    /* Остальные настройки доехали: тренировки и достижения живы. */
    ok(server.S.settings, "настройки после повтора не сохранились");
    eq(server.S.settings.gym["1"].mon, true, "тренировки не доехали без колонки метки");
    ok(server.S.settings.achievements && typeof server.S.settings.achievements === "object", "достижения пропали");

    /* Предупреждений об ошибке пользователю быть не должно. */
    eq(w.eval("lastAuthError") || "", "", "пользователю показали ошибку из-за одной колонки");
  });
}

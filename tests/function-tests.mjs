/* Тесты Edge Function send-reminders: слои дня и то, что видно снаружи.

   Главное здесь — утечка: функция публичная (verify_jwt = false), а в тексте
   утреннего пуша лежит план человека. Поэтому dry-ответ без секрета крона
   не должен содержать ни текстов, ни user_id. */

export function register({ test, eq, ok }) {
  const MSK = 180 * 60_000;
  const mskKey = (ms) => {
    const d = new Date(ms + MSK);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
  };

  /* Свежая функция и пустая база. Модуль Node кэширует, поэтому чистка
     базы идёт явно — иначе один тест подписки другого. */
  const fn = async (opts = {}) => {
    const { makeFn, resetFnDb } = await import("../tests-support/fn-harness.mjs");
    await resetFnDb();
    return makeFn(opts);
  };

  /* Два человека с подписками; у первого есть план за вчера. */
  const seed = async () => {
    const { DB } = await import("../tests-support/fake-supabase.mjs");
    const yesterday = mskKey(Date.now() - 86_400_000);
    DB.push_subscriptions = [
      { user_id: "aaaaaaaa-1111-2222-3333-444444444444", endpoint: "ep-1", subscription: { endpoint: "ep-1" }, device_id: "dev-1" },
      { user_id: "bbbbbbbb-5555-6666-7777-888888888888", endpoint: "ep-2", subscription: { endpoint: "ep-2" }, device_id: "dev-2" },
    ];
    DB.settings = [
      { user_id: "aaaaaaaa-1111-2222-3333-444444444444", day_plan: { [yesterday]: { text: "разобрать две задачи", block: "leetcode", at: "", editedAt: "" } } },
      { user_id: "bbbbbbbb-5555-6666-7777-888888888888", day_plan: {} },
    ];
    return { DB, yesterday };
  };

  /* Сдвиг часов функции: at-минуты по МСК сегодня — чтобы «сейчас» в функции
     совпало с проверяемым слотом. Считается от текущего момента, поэтому
     тест не зависит от времени запуска (как и остальные). */
  const skewToMsk = (minsMsk) => {
    const nowMsk = Date.now() + MSK;
    const dayMsk = nowMsk - (nowMsk % 86_400_000);
    /* МСК уже внутри dayMsk — второй раз прибавлять нельзя. */
    return dayMsk + minsMsk * 60_000 - MSK - Date.now();
  };

  const CRON = { Authorization: "Bearer test-cron-secret" };
  const countQueries = (DB) => DB.calls.filter((c) => c.table === "settings").length;

  /* ═══════════ §1. АНОНИМНЫЙ DRY НЕ ВИДИТ ЛИЧНОГО ═══════════ */

  test("функция: анонимный ?dry=1 не отдаёт preview — ни user_id, ни плана", async () => {
    const f = await fn();
    await seed();

    for (const at of ["09:05", "18:05", "10:05"]) {
      const r = await f.call(`/?dry=1&at=${at}`);
      eq(r.status, 200, `at=${at} должен отвечать 200`);
      ok(!("preview" in r.body), `preview утёк в анонимный dry (at=${at})`);
      const text = JSON.stringify(r.body);
      ok(!text.includes("разобрать две задачи"), `текст плана утёк наружу (at=${at})`);
      ok(!/user_id|aaaaaaaa-|bbbbbbbb-/.test(text), `user_id утёк наружу (at=${at})`);
      /* Счётчики остаются: диагностика без токена как была. */
      ok(typeof r.body.wouldSend === "number", `пропал wouldSend (at=${at})`);
      ok(typeof r.body.subscriptions === "number", `пропал subscriptions (at=${at})`);
      ok(typeof r.body.skippedAlreadyDone === "number", `пропал skippedAlreadyDone (at=${at})`);
      eq(r.body.block, at === "09:05" ? "start-day" : at === "18:05" ? "evening-plan" : "ulbi", `не тот слот (at=${at})`);
    }
  });

  test("функция: preview по секрету крона есть и без user_id — только номер", async () => {
    const f = await fn();
    await seed();

    const r = await f.call("/?dry=1&at=09:05", CRON);
    eq(r.status, 200, "крон должен получать 200");
    ok(Array.isArray(r.body.preview), "по секрету крона preview пропал");
    eq(r.body.preview.length, 2, "в preview не все получатели");
    /* Порядковые номера вместо идентификаторов. */
    eq(r.body.preview.map((p) => p.n), [1, 2], "нет индексов в preview");
    ok(!("user" in r.body.preview[0]), "в preview остался user");
    ok(!/user_id|aaaaaaaa-|bbbbbbbb-/.test(JSON.stringify(r.body)), "в preview есть user_id");
    /* Текст — тот самый: план за вчера попал в утренний слот. */
    eq(r.body.preview[0].title, "🌅 Старт дня", "не тот заголовок");
    ok(r.body.preview[0].body.includes("разобрать две задачи"), `в тексте не план: ${r.body.preview[0].body}`);
    ok(!r.body.preview[1].body.includes("разобрать две задачи"), "чужой план попал не тому человеку");

    /* Чужой токен — не крон. */
    const wrong = await f.call("/?dry=1&at=09:05", { Authorization: "Bearer not-the-secret" });
    ok(!("preview" in wrong.body), "preview отдался на неверный токен");
  });

  /* ═══════════ §2. СЛОИ ДНЯ ═══════════ */

  test("функция: утренний слот молчит у того, кто уже начал, и берёт план за вчера", async () => {
    const f = await fn();
    const { DB, yesterday } = await seed();
    /* Первый уже начал (5 минут), второй — нет. */
    DB.days = [{ user_id: "aaaaaaaa-1111-2222-3333-444444444444", date: mskKey(Date.now()), hours: { ulbi: { min: 5, minAt: 1 } } }];

    const r = await f.call("/?dry=1&at=09:05", CRON);
    eq(r.body.skippedAlreadyDone, 1, "начавшего не пропустили");
    eq(r.body.wouldSend, 1, "должен остаться один");
    eq(r.body.preview.length, 1, "в preview не один");
    eq(r.body.preview[0].body, "Начни с таймера: до 10:00 бонус +15 XP", "не запасной текст");
    ok(!r.body.preview[0].body.includes("разобрать"), "начавшему всё равно показали план");

    /* Тот же день, но план за вчера есть у обоих: у второго — свой. */
    DB.days = [];
    DB.settings[1].day_plan = { [yesterday]: { text: "созвон и резюме", block: "jobs", at: "", editedAt: "" } };
    const r2 = await f.call("/?dry=1&at=09:05", CRON);
    eq(r2.body.wouldSend, 2, "после сброса минут должны быть оба");
    eq(r2.body.preview.map((p) => p.body), ["Главное сегодня: разобрать две задачи", "Главное сегодня: созвон и резюме"], "тексты перепутались");
  });

  test("функция: вечерний слот молчит у того, кто уже записал план на завтра", async () => {
    const f = await fn();
    /* Реальная отправка: «сейчас» в функции двигаем на 09:05 МСК.
       at сюда не годится — он работает только с dry=1. */
    f.setSkew(skewToMsk(9 * 60 + 5));
    const { DB } = await seed();
    const today = mskKey(Date.now());
    DB.settings[0].day_plan = { ...DB.settings[0].day_plan, [today]: { text: "главное на завтра", block: "jobs", at: "", editedAt: "" } };

    const r = await f.call("/?dry=1&at=18:05", CRON);
    eq(r.body.block, "evening-plan", "не вечерний слот");
    eq(r.body.skippedAlreadyDone, 1, "записавшего план не пропустили");
    eq(r.body.wouldSend, 1, "должен остаться один");
    eq(r.body.preview[0].body, "Запиши главное на завтра: до 21:00 бонус +10 XP", "не тот текст");

    /* Текст короче трёх символов планом не считается. */
    DB.settings[1].day_plan = { [today]: { text: "ок", block: "", at: "", editedAt: "" } };
    const r2 = await f.call("/?dry=1&at=18:05", CRON);
    eq(r2.body.wouldSend, 1, "«ок» засчитали за план");
  });

  /* ═══════════ §3. ОБЫЧНЫЕ БЛОКИ ═══════════ */

  test("функция: блоки расписания работают как раньше и настроек не читают", async () => {
    const f = await fn();
    const { DB } = await seed();

    const r = await f.call("/?dry=1&at=10:05", CRON);
    eq(r.body.block, "ulbi", "не тот блок");
    eq(r.body.preview[0].body, "Два часа основного маршрута. Начни с одного урока.", "текст блока изменился");
    eq(countQueries(DB), 0, "для обычного блока читались настройки");

    /* Вне активных блоков и слоёв. */
    const out = await f.call("/?dry=1&at=13:30", CRON);
    eq(out.body.reason, "вне активных блоков", "13:30 должно быть пусто");

    /* Не первый тик. */
    const late = await f.call("/?dry=1&at=09:59", CRON);
    ok(late.body.wouldSend === 2 || late.body.slot === "09:00", "09:59 сломалось");
    const notFirst = await f.call("/?dry=1&at=10:20", CRON);
    eq(notFirst.body.reason, "не первый тик блока", "10:20 должно быть «не первый тик»");
  });

  /* ═══════════ §4. AT ═══════════ */

  test("функция: at понимает только HH:MM и только с dry", async () => {
    const f = await fn();
    await seed();
    for (const bad of ["25:00", "утро", "9", "09:60", "-1:00"]) {
      const r = await f.call(`/?dry=1&at=${encodeURIComponent(bad)}`);
      eq(r.status, 400, `«${bad}» должно быть 400`);
    }
    /* Без dry — нужен токен, как и раньше. */
    const noToken = await f.call("/?at=09:05");
    eq(noToken.status, 401, "at без dry пропустил без токена");
    /* Без at — настоящее время: подмены нет. Ответ зависит от того, куда
       попал запуск (в блок, в «не первый тик» или вне блоков) — поэтому
       проверяем главное: это не ошибка, и подмены at нет. */
    const plain = await f.call("/?dry=1");
    eq(plain.status, 200, "dry без at сломался");
    ok(!("at" in plain.body) || plain.body.at === null, "at подставился сам");
  });

  /* ═══════════ §5. ОТПРАВКА ═══════════ */

  test("функция: отправка по крону — по устройству, с журналом и чисткой мёртвых", async () => {
    const f = await fn();
    /* Реальная отправка: «сейчас» в функции двигаем на 09:05 МСК.
       at сюда не годится — он работает только при dry=1.
       Сдвиг считаем ДО setSkew: внутри подменённого Date он считался бы
       от уже сдвинутого времени и складывался бы дважды. */
    const shift = skewToMsk(9 * 60 + 5);
    f.setSkew(shift);
    const { DB } = await seed();
    const { pushes } = await import("../tests-support/fake-webpush.mjs");
    pushes.length = 0;
    /* Второе устройство того же человека и мёртвая подписка. */
    DB.push_subscriptions.push(
      { user_id: "aaaaaaaa-1111-2222-3333-444444444444", endpoint: "ep-1b", subscription: { endpoint: "ep-1b" }, device_id: "dev-1" },
      { user_id: "cccccccc-9999-8888-7777-666666666666", endpoint: "ep-dead", subscription: { endpoint: "ep-dead" }, device_id: "dev-3" }
    );

    const r = await f.call("/", CRON);
    eq(r.status, 200, "отправка не прошла");
    /* По воскресеньям функция молчит по задумке. Тогда проверяем именно это,
       а остальное — через force=1, который выходной игнорирует. */
    const isSunday = new Date().getDay() === 0;
    if (isSunday) {
      eq(r.body.reason, "воскресенье", "в воскресенье функция должна молчать");
      eq(pushes.length, 0, "в воскресенье ушёл push");
      const forced = await f.call("/?force=1&slot=09:00", CRON);
      eq(forced.status, 200, "force в воскресенье не работает");
      eq(pushes.length, 2, `force не отправил двум устройствам: ${pushes.length}`);
      f.setSkew(0);
      return;
    }
    eq(r.body.slot, "09:00", "не утренний слот");
    eq(pushes.length, 2, `не два push: ${pushes.length}`);
    eq(new Set(pushes.map((p) => p.payload.title)), new Set(["🌅 Старт дня"]), "не тот заголовок");
    eq(r.body.removed, 1, "мёртвая подписка не удалена");
    eq(DB.reminder_log.map((l) => l.slot).sort(), ["start-day", "start-day"], "журнал не тот");

    /* Второй заход в тот же слот — всех уже поздравили. */
    pushes.length = 0;
    const again = await f.call("/", CRON);
    eq(again.body.sent, 0, "повторная отправка в тот же слот");
    f.setSkew(0);
  });
}

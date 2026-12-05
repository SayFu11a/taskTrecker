// Supabase Edge Function: напоминания по расписанию.
//
// Крон (pg_cron) дёргает функцию раз в 15 минут. Функция смотрит московское время,
// находит текущий блок, проверяет в базе, у кого этот блок ещё НЕ отмечен,
// и шлёт push только им. Мёртвые подписки (404/410) удаляет.
//
// Кроме блоков есть два «слоя дня» (SPECIAL_SLOTS): утренний «Старт дня» 09:00–10:00
// и вечерний «Итоги дня» 18:00–19:00. Их текст зависит от настроек человека
// (settings.day_plan), поэтому настройки читаются одним запросом по всем подписчикам.
// Для проверки в любое время ?dry=1&at=HH:MM подменяет «сейчас» по МСК.
// preview (готовый текст пуша) отдаётся только по секрету крона: в утреннем
// слоте лежит план человека, а dry доступен без токена.
//
// verify_jwt = false: шлюз Supabase пропускает запрос, а проверка стоит внутри.
//   крон     — Authorization: Bearer <PUSH_CRON_SECRET> (секрет продублирован в Vault);
//   человек  — кнопка «Проверить» в трекере, его access token;
//   без токена — только диагностика ?dry=1.
// CORS открыт: функцию зовут с https://profession-tracker.vercel.app.

import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const VAPID_PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY")!;
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY")!;
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "mailto:tracker@example.com";
const CRON_SECRET = Deno.env.get("PUSH_CRON_SECRET") ?? "";

webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

/* Europe/Moscow = UTC+3 круглый год */
const TZ_OFFSET_MIN = 180;

/* Те же блоки, что в data.js (TIMELINE) — держать синхронно. */
const SLOTS = [
  { from: "10:00", to: "12:00", block: "ulbi", title: "🎓 Ulbi TV + практика", body: "Два часа основного маршрута. Начни с одного урока." },
  { from: "12:15", to: "13:00", block: "interviews", title: "🗣️ Собеседования", body: "Одна тема, отвечай вслух." },
  { from: "14:00", to: "15:00", block: "leetcode", title: "🧩 LeetCode", body: "Одна задача. Честные 20–30 минут сам." },
  { from: "15:15", to: "16:15", block: "jobs", title: "📮 hh.ru и вакансии", body: "2–3 качественных отклика лучше 20 массовых." },
  { from: "16:30", to: "17:00", block: "news", title: "📡 Новости Frontend", body: "15–20 минут — и всё." },
  { from: "17:00", to: "18:00", block: "review", title: "🔁 Повторение / проект", body: "Своя практика закрепляет лучше конспектов." },
];

/* «Слои дня»: не блоки расписания, а два напоминания про сам день.
   Текст у них зависит от человека (план на завтра), поэтому body здесь — запасной:
   его подменяет bodyFor() в зависимости от settings.day_plan.
   Правила общие: только первый тик, один раз в день (reminder_log), не в воскресенье. */
const SPECIAL_SLOTS = [
  { from: "09:00", to: "10:00", block: "start-day", kind: "start" },
  { from: "18:00", to: "19:00", block: "evening-plan", kind: "evening" },
] as const;

const SPECIAL_TITLES: Record<string, string> = {
  "start-day": "🌅 Старт дня",
  "evening-plan": "🌙 Итоги дня",
};

const START_FALLBACK_BODY = "Начни с таймера: до 10:00 бонус +15 XP";
const EVENING_BODY = "Запиши главное на завтра: до 21:00 бонус +10 XP";

const TEST_SLOT = {
  from: "test",
  block: "__test__",
  title: "✅ Уведомления работают",
  body: "Это проверка. Настоящие напоминания придут в начале блока.",
};

/* Минимальный порог блока из data.js (mins.min) — «сделано» = натикало хотя бы столько. */
const MIN_MINUTES: Record<string, number> = {
  ulbi: 20,
  interviews: 10,
  leetcode: 10,
  jobs: 10,
  news: 5,
  review: 5,
  sport: 7,
};

/* Старые уровни → какой порог считать сделанным. Для «сделано» достаточно
   минимума, поэтому любая отметка закрывает блок. */
const LEGACY_DONE: Record<string, boolean> = { min: true, norm: true, max: true };

/* Запись блока в базе: { min, timer? } (новый формат) или просто число (старый). */
function minutesOfRecord(rec: unknown): number {
  if (typeof rec === "number") return rec > 0 ? rec : 0;
  if (rec && typeof rec === "object" && "min" in rec) {
    const m = Number((rec as { min: unknown }).min);
    return Number.isFinite(m) && m > 0 ? m : 0;
  }
  return 0;
}

/* Минуты идущего таймера — чтобы не напоминать о том, чем человек занят прямо сейчас. */
function runningMinutes(rec: unknown): number {
  if (!rec || typeof rec !== "object") return 0;
  const timer = (rec as { timer?: { startedAt?: string } }).timer;
  const startedAt = timer?.startedAt;
  if (!startedAt) return 0;
  const ts = new Date(startedAt).getTime();
  if (!Number.isFinite(ts)) return 0;
  return Math.max(0, Math.floor((Date.now() - ts) / 60_000));
}

/* ─────────── слои дня: план и минуты ─────────── */

type DayPlan = Record<string, { text?: string; block?: string; at?: string; editedAt?: string } | null>;

/* Ключ дня по Москве (UTC+3): в базе days.date — дата по МСК, план — тоже. */
function mskDateKey(ms: number): string {
  const d = new Date(ms + TZ_OFFSET_MIN * 60_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/* Вчерашний ключ по МСК: план, записанный вчера, — это план на сегодня. */
function mskYesterdayKey(ms: number): string {
  return mskDateKey(ms - 24 * 60 * 60_000);
}

/* Есть ли за день текст плана (остатки старого формата не в счёт). */
function planText(plan: unknown, dateKey: string): string {
  if (!plan || typeof plan !== "object") return "";
  const rec = (plan as DayPlan)[dateKey];
  const text = rec && typeof rec.text === "string" ? rec.text.trim() : "";
  return text.length >= 3 ? text : "";
}

/* Минуты за день по всем блокам: только записи с min > 0 (старый формат — число). */
function dayHasMinutes(hours: unknown): boolean {
  if (!hours || typeof hours !== "object") return false;
  for (const rec of Object.values(hours as Record<string, unknown>)) {
    if (minutesOfRecord(rec) > 0) return true;
    if (timerRunning(rec)) return true;
  }
  return false;
}

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const pad = (n: string | number) => String(n).padStart(2, "0");

/* Ключ устройства для дедупликации доставки. Дубли режутся по устройству,
   а не по человеку: у одного человека Chrome и iPhone — два устройства, и
   оба должны получить напоминание. Подписки без device_id (строки до
   миграции) считаются отдельными устройствами по endpoint. */
function deviceKeyOf(row: Record<string, unknown>): string {
  return row.device_id ? "dev:" + String(row.device_id) : "ep:" + String(row.endpoint);
}

/* Напоминание нужно только в первом тике блока. Крон ходит раз в 15 минут,
   поэтому «первый тик» — это mins в [from, from+15). */
const SLOT_TICK_MIN = 15;
function isFirstTick(mins: number, from: string): boolean {
  return mins - minutesOf(from) < SLOT_TICK_MIN;
}

/* Блок «уже начат»: есть минуты, идёт таймер или стоит старая отметка уровня.
   Идущий таймер считается начатым даже с нулём минут: человек уже занят
   блоком, напоминать ему не о чем. */
function timerRunning(rec: unknown): boolean {
  if (!rec || typeof rec !== "object") return false;
  const startedAt = (rec as { timer?: { startedAt?: string } }).timer?.startedAt;
  if (!startedAt) return false;
  return Number.isFinite(new Date(startedAt).getTime());
}

function blockStarted(rec: unknown, legacyLevel: unknown, minNeed: number): boolean {
  if (timerRunning(rec)) return true;
  const minutes = minutesOfRecord(rec) + runningMinutes(rec);
  if (minutes > 0 && minutes >= minNeed) return true;
  return Boolean(LEGACY_DONE[legacyLevel as string]) && Boolean(legacyLevel);
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const url = new URL(req.url);
  const dry = url.searchParams.get("dry") === "1";
  const isTest = url.searchParams.get("test") === "1";
  const force = url.searchParams.get("force") === "1";
  const slotParam = url.searchParams.get("slot");
  /* ?dry=1&at=HH:MM — «сейчас» подменяется по МСК, чтобы проверять слоты
     в любое время. Только диагностика: send без dry с at не работает. */
  const atParam = dry ? parseAt(url.searchParams.get("at")) : null;
  if (dry && url.searchParams.get("at") && atParam === null) {
    return json({ error: "at должен быть в виде HH:MM по МСК" }, 400);
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  /* Кто просит */
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  const isCron = CRON_SECRET.length > 0 && token === CRON_SECRET;

  let onlyUserId: string | null = null;

  if (isTest) {
    if (!token) return json({ error: "нужен токен пользователя" }, 401);
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) return json({ error: "токен не принят" }, 401);
    onlyUserId = data.user.id;
  } else if (!isCron) {
    /* Раньше здесь без токена пропускался ?dry=1, а ?force=1 — нет: диагностика
       остаётся открытой, но принудительную отправку может дёрнуть только крон,
       иначе любой человек мог бы рассылать push всем подписчикам. */
    if (!dry) return json({ error: "нужен токен: крон — секрет, человек — вход через Google" }, 401);
  }

  if (force && !isCron && !isTest) {
    return json({ error: "принудительная отправка — только по секрету крона" }, 403);
  }

  /* Московское «сейчас»: либо настоящее, либо подменённое через at=HH:MM (dry). */
  const nowMsk = new Date(Date.now() + TZ_OFFSET_MIN * 60_000);
  const mins = atParam ?? nowMsk.getUTCHours() * 60 + nowMsk.getUTCMinutes();
  const weekday = (nowMsk.getUTCDay() + 6) % 7;
  const dateKey = mskDateKey(Date.now());

  /* Воскресенье — выходной (ручной прогон и тест — можно) */
  if (weekday === 6 && !isTest && !dry && !force) return json({ sent: 0, reason: "воскресенье" });

  /* Напоминание — только в ПЕРВОМ тике блока (минуты в [from, from+15)),
     иначе крон (раз в 15 минут) слал одно и то же на каждом тике, пока блок не набран.
     Вместе с журналом reminder_log это даёт «одно напоминание на блок». */
  /* Сначала блоки расписания, потом слои дня: интервалы не пересекаются
     (09:00–10:00 и 18:00–19:00 свободны от блоков), порядок — на всякий случай. */
  const spec = isTest ? null : SPECIAL_SLOTS.find((s) => mins >= minutesOf(s.from) && mins < minutesOf(s.to));

  let slot = isTest
    ? TEST_SLOT
    : SLOTS.find((s) => mins >= minutesOf(s.from) && mins < minutesOf(s.to))
      ?? (spec ? { from: spec.from, to: spec.to, block: spec.block, title: SPECIAL_TITLES[spec.block], body: "" } : undefined);

  if (!isTest && slot && !force && !isFirstTick(mins, slot.from)) {
    return json({ sent: 0, reason: "не первый тик блока", slot: slot.from, mins });
  }

  if (force && !isTest) {
    slot = (slotParam ? SLOTS.find((s) => s.from === slotParam) : slot) ?? SLOTS[0];
  }

  if (!slot) return json({ sent: 0, reason: "вне активных блоков", mins });

  /* Подписки: все (крон) или только свои (тест) */
  let query = supabase.from("push_subscriptions").select("user_id, endpoint, subscription, device_id");
  if (onlyUserId) query = query.eq("user_id", onlyUserId);

  const { data: subs, error } = await query;
  if (error) return json({ error: error.message }, 500);

  if (onlyUserId && !(subs ?? []).length) {
    return json({ error: "нет подписки на этом устройстве — сначала включи уведомления" }, 409);
  }

  /* Текст для слоёв дня берём из настроек, а для блоков он уже в SLOTS. */
  const specForBody = !isTest && slot.block !== "__test__" && !SLOTS.some((s) => s.block === slot.block)
    ? SPECIAL_SLOTS.find((s) => s.block === slot.block)
    : undefined;

  /* Кому напоминание уже не нужно: блок отмечен */
  const skip = new Set<string>();
  const ids = [...new Set((subs ?? []).map((r) => r.user_id as string))];

  /* Настройки — ОДНИМ запросом по всем подписчикам: нужны day_plan для слоёв дня,
     а на человека отдельный запрос в цикле — это N+1 и лишний расход квоты. */
  const settingsById = new Map<string, { day_plan?: unknown }>();
  if (ids.length && specForBody) {
    const { data: settingsRows } = await supabase
      .from("settings")
      .select("user_id, day_plan")
      .in("user_id", ids);
    for (const row of settingsRows ?? []) settingsById.set(row.user_id as string, row);
  }

  /* Тело push: у утреннего слота — план на сегодня (если записан вчера), иначе
     призыв начать с таймера; у вечернего — призыв записать план. */
  const bodyFor = (userId: string): string => {
    if (!specForBody) return slot.body;
    if (specForBody.kind === "evening") return EVENING_BODY;
    const plan = settingsById.get(userId)?.day_plan;
    const text = planText(plan, mskYesterdayKey(Date.now()));
    return text ? `Главное сегодня: ${text}` : START_FALLBACK_BODY;
  };

  if (ids.length && slot.block !== "__test__" && !specForBody) {
    /* Читаем минуты (hours), а не старые уровни (blocks): трекер пишет время.
       Блок считаем сделанным, если минут набралось хотя бы на его «минимум».
       Идущий таймер тоже считается — прибавляем его минуты к записанным. */
    const { data: days } = await supabase
      .from("days")
      .select("user_id, hours, blocks")
      .eq("date", dateKey)
      .in("user_id", ids);

    const minNeed = MIN_MINUTES[slot.block] ?? 0;

    for (const row of days ?? []) {
      const userId = row.user_id as string;
      const hours = (row.hours ?? {}) as Record<string, unknown>;
      /* строки, записанные до перехода на минуты, содержат только blocks с уровнями */
      const legacy = (row.blocks ?? {}) as Record<string, string>;
      if (blockStarted(hours[slot.block], legacy[slot.block], minNeed)) skip.add(userId);
    }
  }

  /* Слои дня: кому не нужно.
     — утро: уже были минуты (или идёт таймер) — напоминать «старт» поздно;
     — вечер: на завтра план уже записан (в settings.day_plan за сегодня).
     Время записи плана не смотрим: запись могла прийти с другого устройства,
     и «в 19:05 уже поздно» — не наше дело, важно что план есть. */
  if (ids.length && specForBody) {
    if (specForBody.kind === "start") {
      const { data: days } = await supabase
        .from("days")
        .select("user_id, hours")
        .eq("date", dateKey)
        .in("user_id", ids);
      for (const row of days ?? []) {
        if (dayHasMinutes(row.hours)) skip.add(row.user_id as string);
      }
    } else {
      for (const uid of ids) {
        if (planText(settingsById.get(uid)?.day_plan, dateKey)) skip.add(uid);
      }
    }
  }

  /* Один раз за блок: в reminder_log пишем (пользователь, дата, блок),
     повторная отправка в тот же блок в тот же день не делается.
     force=1 (ручной прогон) журнал игнорирует. */
  if (!isTest && !force && slot.block !== "__test__" && ids.length) {
    const { data: logRows } = await supabase
      .from("reminder_log")
      .select("user_id")
      .eq("date", dateKey)
      .eq("slot", slot.block)
      .in("user_id", ids);
    for (const row of logRows ?? []) skip.add(row.user_id as string);
  }

  const targets = (subs ?? []).filter((r) => !skip.has(r.user_id as string));

  if (dry) {
    const base = {
      dry: true,
      date: dateKey,
      mins,
      at: atParam !== null ? url.searchParams.get("at") : null,
      slot: slot.from,
      block: slot.block,
      subscriptions: (subs ?? []).length,
      wouldSend: targets.length,
      skippedAlreadyDone: skip.size,
    };

    /* preview — готовый текст пуша для первых получателей. ТОЛЬКО по секрету
       крона: у утреннего слота в тексте лежит план человека («Главное сегодня:
       …»), а функция публичная (verify_jwt = false) и её адрес виден в sync.js.
       Анонимный dry остаётся диагностикой: счётчики, без текстов и без user_id.
       Внутри preview тоже нет user_id — только порядковый номер. */
    if (!isCron) return json(base);

    return json({
      ...base,
      preview: targets.slice(0, 5).map((r, i) => ({
        n: i + 1,
        title: slot.title,
        body: bodyFor(r.user_id as string),
      })),
    });
  }

  let sent = 0;
  let removed = 0;
  const failures: string[] = [];
  const sentTo = new Set<string>();
  for (const row of targets) {
    /* дубли режутся по устройству, а не по человеку (см. deviceKeyOf) */
    const key = deviceKeyOf(row as Record<string, unknown>);
    if (sentTo.has(key)) continue;
    try {
      await webpush.sendNotification(
        row.subscription as never,
        JSON.stringify({ title: slot.title, body: bodyFor(row.user_id as string), tag: `vp-${slot.from}`, url: "./" })
      );
      sent++;
      sentTo.add(key);
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await supabase.from("push_subscriptions").delete().eq("endpoint", row.endpoint as string);
        removed++;
      } else {
        failures.push(`${status ?? "?"}: ${(e as Error).message}`);
      }
    }
  }

  /* Запоминаем, кому уже напомнили. Если запись не удалась — не страшно:
     следующий тик попробует снова, а дублей всё равно не будет из-за
     «только первый тик». В журнале — люди, которым доставка реально ушла
     (хотя бы на одно устройство). */
  const notified = new Set<string>();
  for (const row of targets) if (sentTo.has(deviceKeyOf(row as Record<string, unknown>))) notified.add(row.user_id as string);
  if (!isTest && notified.size) {
    await supabase.from("reminder_log").upsert(
      [...notified].map((uid) => ({ user_id: uid, date: dateKey, slot: slot.block })),
      { onConflict: "user_id,date,slot" }
    );
  }

  return json({ sent, removed, slot: slot.from, date: dateKey, failures });
});

/* ?at=HH:MM → минуты от полуночи. null — если строка не время. */
function parseAt(raw: string | null): number | null {
  if (!raw) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h > 23 || min > 59) return null;
  return h * 60 + min;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...CORS },
  });
}

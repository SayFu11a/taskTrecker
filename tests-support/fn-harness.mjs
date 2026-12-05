/* Песочница для Edge Function send-reminders: тот же index.ts, что на проде,
   с заглушками вместо Deno-импортов.

   Зачем: функция публичная (verify_jwt = false), и в её ответе бывает план
   человека. Проверять такие вещи надо на настоящем коде, а не на копии.

   Deno здесь нет, поэтому:
   - импорты npm:… подменяются на файлы из этого каталога;
   - Deno.env/Deno.serve — крошечная подделка, handler возвращается наружу;
   - TypeScript срезается встроенным stripTypeScriptTypes (Node 22). */

import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./harness.mjs";

const FAKE_SUPABASE = pathToFileURL(join(ROOT, "tests-support", "fake-supabase.mjs")).href;
const FAKE_WEBPUSH = pathToFileURL(join(ROOT, "tests-support", "fake-webpush.mjs")).href;

const FN_PATH = join(ROOT, "supabase", "functions", "send-reminders", "index.ts");

/* Исходник → JS-модуль на диске. Счётчик в URL заставляет Node выполнить
   модуль заново: Deno.serve вызывается на верхнем уровне, а кэш модулей
   отдал бы старый handler с прежним замыканием и прежним Deno. */
let moduleUrl = null;
let loadCount = 0;
function moduleOf() {
  if (moduleUrl) return moduleUrl;
  const src = readFileSync(FN_PATH, "utf8");
  let js = stripTypeScriptTypes(src, { mode: "strip" });
  js = js.replace(/from\s+"npm:@supabase\/supabase-js@2"/g, `from ${JSON.stringify(FAKE_SUPABASE)}`);
  js = js.replace(/from\s+"npm:web-push@3\.6\.7"/g, `from ${JSON.stringify(FAKE_WEBPUSH)}`);
  const dir = mkdtempSync(join(tmpdir(), "vp-fn-"));
  const file = join(dir, "send-reminders.mjs");
  writeFileSync(file, js);
  moduleUrl = pathToFileURL(file).href;
  return moduleUrl;
}

/* Настоящий Date: снимается при первой загрузке харнесса, до любых подмен. */
export const REAL_DATE = Date;

/* Сброс перед каждым тестом: чистая база и вернувшиеся часы. Если прошлый
   тест упал между подменой Date и её снятием, следующий получил бы сдвинутое
   время и падал бы «не по делу». */
export async function resetFnDb() {
  globalThis.Date = REAL_DATE;
  const fake = await import("./fake-supabase.mjs");
  fake.resetDb();
}

/* Поднимает функцию. env — «секреты» Supabase, skewMs — сдвиг часов при
   загрузке (для module-level кода), дальше — через setSkew. */
export async function makeFn({ env = {}, skewMs = 0 } = {}) {
  const skewRef = { ms: skewMs };
  const fullEnv = {
    VAPID_PUBLIC_KEY: "test-public",
    VAPID_PRIVATE_KEY: "test-private",
    PUSH_CRON_SECRET: "test-cron-secret",
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role",
    ...env,
  };

  let handler = null;
  globalThis.Deno = {
    env: { get: (k) => fullEnv[k] },
    serve: (fn) => {
      handler = fn;
      return {};
    },
  };

  const realDate = REAL_DATE;
  if (skewMs) {
    globalThis.Date = class extends realDate {
      constructor(...a) {
        if (a.length) super(...a);
        else super(realDate.now() + skewMs);
      }
      static now() {
        return realDate.now() + skewMs;
      }
    };
  }

  try {
    await import(moduleOf() + `?load=${++loadCount}`);
  } finally {
    if (skewMs) globalThis.Date = realDate;
  }

  if (typeof handler !== "function") throw new Error("Deno.serve не был вызван — функция не загрузилась");

  return {
    /* Сдвиг часов без перезагрузки модуля: функция берёт время и из
       Date.now(), и из new Date(), поэтому подменяется весь класс. */
    setSkew(ms) {
      skewRef.ms = ms;
    },
    /* call("/?dry=1?at=09:05", { Authorization: "Bearer …" }) → { status, body } */
    async call(query, headers = {}) {
      const Real = realDate;
      if (skewRef.ms) {
        globalThis.Date = class extends Real {
          constructor(...a) {
            if (a.length) super(...a);
            else super(Real.now() + skewRef.ms);
          }
          static now() {
            return Real.now() + skewRef.ms;
          }
        };
      }
      try {
        const res = await handler(new Request("https://example.supabase.co/functions/v1/send-reminders" + query, { headers }));
        return { status: res.status, body: await res.json() };
      } finally {
        globalThis.Date = Real;
      }
    },
  };
}

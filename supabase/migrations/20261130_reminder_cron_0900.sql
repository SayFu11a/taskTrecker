-- Крон напоминаний: добавить утренний слот 09:00 МСК.
--
-- Было:  */15 7-17 * * 1-6  (UTC) = 10:00–20:45 МСК
-- Стало: */15 6-17 * * 1-6  (UTC) = 09:00–20:45 МСК
--
-- Меняем ТОЛЬКО час начала: минуты (*/15) и конец (-17) не трогаем.
-- Зачем: функция получила слот «Старт дня» 09:00–10:00 МСК, а первый тик
-- старого расписания — 10:00 МСК, то есть окно 09:00–09:45 не обслуживалось.
--
-- Саму функцию не пересоздаём: расписание живёт в cron.job, команда та же
-- (select public.push_reminders_tick()). Ищем задачу по команде, а не по jobid:
-- jobid в разных проектах разный.

do $$
declare
  job record;
  patched int := 0;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron не включён: расписание не меняем';
    return;
  end if;

  for job in
    select jobid, schedule
    from cron.job
    where command like '%push_reminders_tick%'
  loop
    -- только если расписание ещё старого вида: повторный прогон не должен
    -- ничего портить, а ручная настройка — затираться
    if job.schedule = '*/15 7-17 * * 1-6' then
      perform cron.alter_job(job_id := job.jobid, schedule := '*/15 6-17 * * 1-6');
      patched := patched + 1;
      raise notice 'задача % : */15 7-17 * * 1-6 -> */15 6-17 * * 1-6', job.jobid;
    else
      raise notice 'задача % уже с расписанием %, не трогаем', job.jobid, job.schedule;
    end if;
  end loop;

  if patched = 0 and not exists (select 1 from cron.job where command like '%push_reminders_tick%') then
    raise notice 'задачи push_reminders_tick в cron.job нет — расписание не создано';
  end if;
end;
$$;

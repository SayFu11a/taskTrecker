-- Откат: вернуть крону прежний час начала.
--
-- Стало:  */15 6-17 * * 1-6  (UTC) = 09:00–20:45 МСК
-- Было:   */15 7-17 * * 1-6  (UTC) = 10:00–20:45 МСК
--
-- Откатывать имеет смысл только вместе с откатом функции: без слота
-- «Старт дня» тик в 06:00 UTC просто не найдёт слот и вернёт sent: 0.
-- Минуты (*/15) и конец (-17) не трогаем — как и при прямом применении.

do $$
declare
  job record;
  patched int := 0;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron не включён: откатывать нечего';
    return;
  end if;

  for job in
    select jobid, schedule
    from cron.job
    where command like '%push_reminders_tick%'
  loop
    if job.schedule = '*/15 6-17 * * 1-6' then
      perform cron.alter_job(job_id := job.jobid, schedule := '*/15 7-17 * * 1-6');
      patched := patched + 1;
      raise notice 'задача % : */15 6-17 * * 1-6 -> */15 7-17 * * 1-6 (откат)', job.jobid;
    else
      raise notice 'задача % с расписанием %, откат не нужен', job.jobid, job.schedule;
    end if;
  end loop;

  if patched = 0 then
    raise notice 'расписание не менялось — откат пустой';
  end if;
end;
$$;

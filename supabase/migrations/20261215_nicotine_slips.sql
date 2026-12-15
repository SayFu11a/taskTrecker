-- Срывы — отдельные события; существующие dose/reuse/ritual остаются валидны.
alter table public.nicotine_events
  drop constraint nicotine_events_kind_check,
  add constraint nicotine_events_kind_check
    check (kind in ('dose','reuse','ritual_water','ritual_gum','ritual_move','teeth_morning','teeth_evening','slip'));

alter table public.nicotine_events
  drop constraint nicotine_events_slot_check,
  add constraint nicotine_events_slot_check
    check (slot in ('breakfast','lunch','snack','dinner','late_dinner','other'));

-- Создаём частичный индекс до удаления полного: защита от дубликатов для
-- всех прежних видов событий не прерывается во время миграции.
create unique index nicotine_events_user_day_slot_kind_partial_uidx
  on public.nicotine_events (user_id, day, slot, kind)
  where kind <> 'slip';

drop index public.nicotine_events_user_day_slot_kind_uidx;
alter index public.nicotine_events_user_day_slot_kind_partial_uidx
  rename to nicotine_events_user_day_slot_kind_uidx;

-- Политики RLS и права не меняются: они уже охватывают эти строки.

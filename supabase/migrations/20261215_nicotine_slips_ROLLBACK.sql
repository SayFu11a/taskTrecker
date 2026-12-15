-- Откат безопасно прекращается, если новые значения уже использованы.
do $$
begin
  if exists (
    select 1 from public.nicotine_events
    where kind = 'slip' or slot = 'other'
  ) then
    raise exception 'Нельзя откатить nicotine_slips: сначала перенесите/удалите события kind=slip или slot=other';
  end if;
end $$;

-- Восстанавливаем полный индекс до удаления частичного.
create unique index nicotine_events_user_day_slot_kind_rollback_uidx
  on public.nicotine_events (user_id, day, slot, kind);
drop index public.nicotine_events_user_day_slot_kind_uidx;
alter index public.nicotine_events_user_day_slot_kind_rollback_uidx
  rename to nicotine_events_user_day_slot_kind_uidx;

alter table public.nicotine_events
  drop constraint nicotine_events_kind_check,
  add constraint nicotine_events_kind_check
    check (kind in ('dose','reuse','ritual_water','ritual_gum','ritual_move','teeth_morning','teeth_evening'));

alter table public.nicotine_events
  drop constraint nicotine_events_slot_check,
  add constraint nicotine_events_slot_check
    check (slot in ('breakfast','lunch','snack','dinner','late_dinner'));

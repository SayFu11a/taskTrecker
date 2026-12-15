-- «Бросаю никотин»: только пользовательские события и настройки плана.
create table if not exists public.nicotine_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  day date not null,
  slot text not null check (slot in ('breakfast','lunch','snack','dinner','late_dinner')),
  kind text not null check (kind in ('dose','reuse','ritual_water','ritual_gum','ritual_move','teeth_morning','teeth_evening')),
  created_at timestamptz not null default now()
);
create index if not exists nicotine_events_user_day_created_idx
  on public.nicotine_events (user_id, day, created_at desc);
-- По одному событию каждого вида на слот в день: защита от повторного
-- нажатия и гонок при одновременном использовании двух устройств.
create unique index if not exists nicotine_events_user_day_slot_kind_uidx
  on public.nicotine_events (user_id, day, slot, kind);

create table if not exists public.nicotine_plan (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  start_date date not null,
  slot_order text[] not null default array['breakfast','snack','late_dinner','lunch','dinner']::text[],
  constraint nicotine_plan_slot_order_valid check (
    cardinality(slot_order) = 5
    and slot_order @> array['breakfast','lunch','snack','dinner','late_dinner']::text[]
    and slot_order <@ array['breakfast','lunch','snack','dinner','late_dinner']::text[]
  )
);

alter table public.nicotine_events enable row level security;
alter table public.nicotine_plan enable row level security;

revoke all on public.nicotine_events from anon, authenticated;
revoke all on public.nicotine_plan from anon, authenticated;
grant select, insert, update, delete on public.nicotine_events to authenticated;
grant select, insert, update, delete on public.nicotine_plan to authenticated;

drop policy if exists nicotine_events_select_own on public.nicotine_events;
drop policy if exists nicotine_events_insert_own on public.nicotine_events;
drop policy if exists nicotine_events_update_own on public.nicotine_events;
drop policy if exists nicotine_events_delete_own on public.nicotine_events;
create policy nicotine_events_select_own on public.nicotine_events for select to authenticated using (auth.uid() = user_id);
create policy nicotine_events_insert_own on public.nicotine_events for insert to authenticated with check (auth.uid() = user_id);
create policy nicotine_events_update_own on public.nicotine_events for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy nicotine_events_delete_own on public.nicotine_events for delete to authenticated using (auth.uid() = user_id);

drop policy if exists nicotine_plan_select_own on public.nicotine_plan;
drop policy if exists nicotine_plan_insert_own on public.nicotine_plan;
drop policy if exists nicotine_plan_update_own on public.nicotine_plan;
drop policy if exists nicotine_plan_delete_own on public.nicotine_plan;
create policy nicotine_plan_select_own on public.nicotine_plan for select to authenticated using (auth.uid() = user_id);
create policy nicotine_plan_insert_own on public.nicotine_plan for insert to authenticated with check (auth.uid() = user_id);
create policy nicotine_plan_update_own on public.nicotine_plan for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy nicotine_plan_delete_own on public.nicotine_plan for delete to authenticated using (auth.uid() = user_id);

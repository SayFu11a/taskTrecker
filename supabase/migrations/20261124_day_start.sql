-- Метка «старт дня» на сервере (клиент v46).
-- До этого дня dayStartAt жил только в localStorage: телефон и ПК ставили
-- метку независимо, и уровень на устройствах расходился.
--
-- Что здесь: одна колонка settings.day_start_at — {"YYYY-MM-DD": "ISO"}.
-- Ничего не удаляется и не переписывается: add column if not exists,
-- существующие строки получают '{}'. Безопасно запускать повторно.

alter table public.settings
  add column if not exists day_start_at jsonb not null default '{}'::jsonb;

-- Подсказка планировщику не нужна: выборка всегда по первичному ключу
-- user_id, индексов не добавляем.

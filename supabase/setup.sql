-- ============================================================================
-- Noctis Dominion — configuração da tabela de saves (Supabase / PostgreSQL)
-- Rode no SQL Editor do Supabase. É idempotente: pode ser executado de novo.
-- NÃO apaga dados existentes.
-- ============================================================================

create table if not exists public.player_saves (
  user_id        uuid primary key references auth.users(id) on delete cascade,
  character_name text,
  faction        text,
  level          integer,
  max_abyss_floor integer,
  prestige_count integer,
  save_data      jsonb not null,
  updated_at     timestamptz not null default now()
);

-- O jogo usa upsert com onConflict 'user_id': precisa de chave única nessa coluna.
-- (Se a tabela já existia sem PK, garante um índice único.)
create unique index if not exists player_saves_user_id_key on public.player_saves (user_id);

-- Mantém updated_at confiável mesmo se o cliente não enviar.
create or replace function public.touch_player_saves()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists trg_touch_player_saves on public.player_saves;
create trigger trg_touch_player_saves
  before insert or update on public.player_saves
  for each row execute function public.touch_player_saves();

-- Segurança em nível de linha: cada jogador só enxerga e altera o próprio save.
alter table public.player_saves enable row level security;

drop policy if exists "saves_select_own" on public.player_saves;
drop policy if exists "saves_insert_own" on public.player_saves;
drop policy if exists "saves_update_own" on public.player_saves;
drop policy if exists "saves_delete_own" on public.player_saves;

create policy "saves_select_own" on public.player_saves
  for select to authenticated using (auth.uid() = user_id);
create policy "saves_insert_own" on public.player_saves
  for insert to authenticated with check (auth.uid() = user_id);
create policy "saves_update_own" on public.player_saves
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "saves_delete_own" on public.player_saves
  for delete to authenticated using (auth.uid() = user_id);

-- (Opcional) limite de tamanho do save: 2 MB.
-- alter table public.player_saves add constraint save_size_chk check (pg_column_size(save_data) < 2097152);

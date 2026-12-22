create table if not exists public.stock_opname_chat_messages (
  id text primary key check (length(id) between 1 and 100),
  sender_id uuid not null,
  sender_name text not null default 'Pengguna' check (length(sender_name) <= 80),
  text text not null default '' check (length(text) <= 1000),
  mentions jsonb not null default '[]'::jsonb check (jsonb_typeof(mentions) = 'array'),
  reply_to jsonb,
  attachments jsonb not null default '[]'::jsonb check (jsonb_typeof(attachments) = 'array'),
  created_at timestamptz not null,
  edited_at timestamptz
);

create index if not exists stock_opname_chat_messages_created_at_idx
  on public.stock_opname_chat_messages (created_at desc);

create table if not exists public.stock_opname_chat_reads (
  user_id uuid primary key,
  read_at timestamptz not null
);

create table if not exists public.stock_opname_chat_settings (
  id text primary key check (id = 'legacy'),
  legacy_migrated_at timestamptz not null
);

alter table public.stock_opname_chat_messages enable row level security;
alter table public.stock_opname_chat_reads enable row level security;
alter table public.stock_opname_chat_settings enable row level security;

revoke all on public.stock_opname_chat_messages from anon, authenticated;
revoke all on public.stock_opname_chat_reads from anon, authenticated;
revoke all on public.stock_opname_chat_settings from anon, authenticated;

grant select, insert, delete on public.stock_opname_chat_messages to authenticated;
grant update (text, mentions, edited_at) on public.stock_opname_chat_messages to authenticated;
grant select, insert, update, delete on public.stock_opname_chat_reads to authenticated;
grant select, insert, update on public.stock_opname_chat_settings to authenticated;

drop policy if exists stock_opname_chat_messages_select on public.stock_opname_chat_messages;
create policy stock_opname_chat_messages_select
  on public.stock_opname_chat_messages for select to authenticated
  using (true);

drop policy if exists stock_opname_chat_messages_insert on public.stock_opname_chat_messages;
create policy stock_opname_chat_messages_insert
  on public.stock_opname_chat_messages for insert to authenticated
  with check (
    auth.jwt() ->> 'app_role' = 'owner'
    or (
      sender_id = auth.uid()
      and sender_name = auth.jwt() ->> 'chat_sender_name'
      and created_at >= now() - interval '24 hours'
      and created_at <= now() + interval '5 minutes'
    )
  );

drop policy if exists stock_opname_chat_messages_update on public.stock_opname_chat_messages;
create policy stock_opname_chat_messages_update
  on public.stock_opname_chat_messages for update to authenticated
  using (auth.jwt() ->> 'app_role' = 'owner' or sender_id = auth.uid())
  with check (
    auth.jwt() ->> 'app_role' = 'owner'
    or (sender_id = auth.uid() and sender_name = auth.jwt() ->> 'chat_sender_name')
  );

drop policy if exists stock_opname_chat_messages_delete on public.stock_opname_chat_messages;
create policy stock_opname_chat_messages_delete
  on public.stock_opname_chat_messages for delete to authenticated
  using (
    auth.jwt() ->> 'app_role' = 'owner'
    or (sender_id = auth.uid() and created_at >= now() - interval '1 hour')
  );

drop policy if exists stock_opname_chat_reads_select on public.stock_opname_chat_reads;
create policy stock_opname_chat_reads_select
  on public.stock_opname_chat_reads for select to authenticated
  using (user_id = auth.uid() or auth.jwt() ->> 'app_role' = 'owner');

drop policy if exists stock_opname_chat_reads_insert on public.stock_opname_chat_reads;
create policy stock_opname_chat_reads_insert
  on public.stock_opname_chat_reads for insert to authenticated
  with check (user_id = auth.uid() or auth.jwt() ->> 'app_role' = 'owner');

drop policy if exists stock_opname_chat_reads_update on public.stock_opname_chat_reads;
create policy stock_opname_chat_reads_update
  on public.stock_opname_chat_reads for update to authenticated
  using (user_id = auth.uid() or auth.jwt() ->> 'app_role' = 'owner')
  with check (user_id = auth.uid() or auth.jwt() ->> 'app_role' = 'owner');

drop policy if exists stock_opname_chat_reads_delete on public.stock_opname_chat_reads;
create policy stock_opname_chat_reads_delete
  on public.stock_opname_chat_reads for delete to authenticated
  using (user_id = auth.uid() or auth.jwt() ->> 'app_role' = 'owner');

drop policy if exists stock_opname_chat_settings_select on public.stock_opname_chat_settings;
create policy stock_opname_chat_settings_select
  on public.stock_opname_chat_settings for select to authenticated
  using (true);

drop policy if exists stock_opname_chat_settings_owner_write on public.stock_opname_chat_settings;
create policy stock_opname_chat_settings_owner_write
  on public.stock_opname_chat_settings for all to authenticated
  using (auth.jwt() ->> 'app_role' = 'owner')
  with check (auth.jwt() ->> 'app_role' = 'owner');

alter table public.stock_opname_chat_messages replica identity full;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'stock_opname_chat_messages'
  ) then
    alter publication supabase_realtime add table public.stock_opname_chat_messages;
  end if;
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'stock_opname_chat_reads'
  ) then
    alter publication supabase_realtime add table public.stock_opname_chat_reads;
  end if;
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'stock_opname_chat_settings'
  ) then
    alter publication supabase_realtime add table public.stock_opname_chat_settings;
  end if;
end
$$;

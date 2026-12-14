-- Familien-To-do: Datenbank, Zugriffsschutz, Auto-Löschung, Push-Auslöser.
-- Idempotent genug, um es erneut auszuführen.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Wer darf rein: genau die Einträge in dieser Tabelle.
create table if not exists public.members (
  email text primary key,
  person text not null unique check (person in ('marco', 'julia'))
);
alter table public.members enable row level security;

create or replace function public.my_person() returns text
language sql stable security definer set search_path = public as $$
  select person from public.members where email = lower(auth.jwt() ->> 'email')
$$;

drop policy if exists members_read on public.members;
create policy members_read on public.members for select to authenticated
  using (public.my_person() is not null);

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) > 0),
  lead text not null default 'offen' check (lead in ('marco', 'julia', 'offen')),
  prio text not null default 'medium' check (prio in ('high', 'medium', 'low')),
  effort int check (effort in (5, 15, 30, 45, 60)),
  status text not null default 'offen' check (status in ('offen', 'doing', 'review', 'done')),
  comment text,
  due date,
  done_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);
alter table public.tasks enable row level security;

drop policy if exists tasks_all on public.tasks;
create policy tasks_all on public.tasks for all to authenticated
  using (public.my_person() is not null)
  with check (public.my_person() is not null);

-- done_at / updated_* / created_by serverseitig setzen.
create or replace function public.tasks_stamp() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(public.my_person(), new.created_by);
  end if;
  new.updated_at := now();
  new.updated_by := coalesce(public.my_person(), new.updated_by);
  if new.status = 'done' and (tg_op = 'INSERT' or old.status <> 'done') then
    new.done_at := now();
  elsif new.status <> 'done' then
    new.done_at := null;
  end if;
  return new;
end $$;
drop trigger if exists tasks_stamp on public.tasks;
create trigger tasks_stamp before insert or update on public.tasks
  for each row execute function public.tasks_stamp();

-- Push-Abos und Einstellungen pro Gerät.
create table if not exists public.push_subs (
  endpoint text primary key,
  person text not null check (person in ('marco', 'julia')),
  sub jsonb not null,
  notify_new boolean not null default true,
  notify_assigned boolean not null default true,
  notify_due boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.push_subs enable row level security;
drop policy if exists push_own on public.push_subs;
create policy push_own on public.push_subs for all to authenticated
  using (person = public.my_person())
  with check (person = public.my_person());

-- Geheimnisse nur für den Server (keine Policies => für App-Nutzer unsichtbar).
create table if not exists public.app_secrets (
  key text primary key,
  value text not null
);
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;

-- Realtime für Live-Updates.
do $$ begin
  alter publication supabase_realtime add table public.tasks;
exception when duplicate_object then null; end $$;

-- Ruft die Edge Function "notify" auf.
create or replace function public.call_notify(payload jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  fn_url text := (select value from public.app_secrets where key = 'notify_url');
  secret text := (select value from public.app_secrets where key = 'hook_secret');
begin
  if fn_url is null then return; end if;
  perform net.http_post(
    url := fn_url,
    body := payload,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', secret)
  );
end $$;
revoke execute on function public.call_notify(jsonb) from public, anon, authenticated;

create or replace function public.tasks_notify() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.call_notify(jsonb_build_object('type', 'new', 'task', to_jsonb(new)));
  elsif new.lead is distinct from old.lead and new.lead in ('marco', 'julia') then
    perform public.call_notify(jsonb_build_object('type', 'assigned', 'task', to_jsonb(new)));
  end if;
  return null;
end $$;
drop trigger if exists tasks_notify on public.tasks;
create trigger tasks_notify after insert or update of lead on public.tasks
  for each row execute function public.tasks_notify();

-- Täglich: erledigte Aufgaben älter als 14 Tage löschen (03:00 UTC).
select cron.schedule('delete-old-done', '0 3 * * *',
  $$delete from public.tasks where status = 'done' and done_at < now() - interval '14 days'$$);

-- Täglich 07:00 UTC (08:00 MEZ): an Aufgaben erinnern, die heute oder morgen fällig sind.
select cron.schedule('due-reminders', '0 7 * * *',
  $$select public.call_notify('{"type":"due"}'::jsonb)$$);

-- ===== Anhänge (Fotos, Dateien) =====
alter table public.tasks add column if not exists attachments jsonb not null default '[]';
insert into storage.buckets (id, name, public, file_size_limit)
  values ('attachments', 'attachments', false, 26214400)
  on conflict (id) do nothing;
drop policy if exists attachments_members on storage.objects;
create policy attachments_members on storage.objects for all to authenticated
  using (bucket_id = 'attachments' and public.my_person() is not null)
  with check (bucket_id = 'attachments' and public.my_person() is not null);
-- Täglich 03:30 UTC: Dateien gelöschter Aufgaben entfernen.
select cron.schedule('cleanup-files', '30 3 * * *',
  $$select public.call_notify('{"type":"cleanup"}'::jsonb)$$);

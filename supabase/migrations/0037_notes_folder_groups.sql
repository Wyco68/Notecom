-- The reader's own sidebar organisation: named groups of folders, and folders
-- hidden from the sidebar.
--
-- Both are a view preference of one reader. They grant, hide or delete nothing
-- for anyone else: a folder in a group or hidden is still a folder the reader
-- can open, search and generate into, and its owner and members see no change.
-- Rows are keyed by folder id, so a shared folder can sit in one reader's
-- "Year 2" group and in another's "Networking" group at the same time.

create table public.notes_folder_groups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  created_at timestamptz not null default now()
);

-- One "Networking" per reader, whatever the case or padding it was typed in.
create unique index notes_folder_groups_user_name
  on public.notes_folder_groups (user_id, lower(btrim(name)));

create table public.notes_folder_prefs (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  folder_id uuid not null references public.notes_folders (id) on delete cascade,
  -- Deleting a group returns its folders to the main list; it deletes no folder.
  group_id uuid references public.notes_folder_groups (id) on delete set null,
  hidden boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, folder_id)
);

create index notes_folder_prefs_folder on public.notes_folder_prefs (folder_id);
create index notes_folder_prefs_group on public.notes_folder_prefs (group_id);

alter table public.notes_folder_groups enable row level security;
alter table public.notes_folder_prefs enable row level security;

-- Groups: each reader's own rows, all four commands.
create policy notes_folder_groups_select on public.notes_folder_groups
  for select to authenticated using (user_id = (select auth.uid()));
create policy notes_folder_groups_insert on public.notes_folder_groups
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy notes_folder_groups_update on public.notes_folder_groups
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy notes_folder_groups_delete on public.notes_folder_groups
  for delete to authenticated using (user_id = (select auth.uid()));

-- Preferences: own rows, only for a folder the reader can see (the same rule
-- that puts it in their sidebar), and only into a group of their own. The
-- group check reads notes_folder_groups under its own RLS, so another
-- reader's group id is simply not found.
create policy notes_folder_prefs_select on public.notes_folder_prefs
  for select to authenticated using (user_id = (select auth.uid()));
create policy notes_folder_prefs_insert on public.notes_folder_prefs
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and public.notes_can_read_folder(folder_id)
    and (group_id is null or exists (select 1 from public.notes_folder_groups g where g.id = group_id))
  );
create policy notes_folder_prefs_update on public.notes_folder_prefs
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and public.notes_can_read_folder(folder_id)
    and (group_id is null or exists (select 1 from public.notes_folder_groups g where g.id = group_id))
  );
create policy notes_folder_prefs_delete on public.notes_folder_prefs
  for delete to authenticated using (user_id = (select auth.uid()));

revoke all on public.notes_folder_groups from anon;
revoke all on public.notes_folder_prefs from anon;

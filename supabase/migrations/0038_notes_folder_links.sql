-- Invite links: the easy way in between friends.
--
-- Until now every way into a folder took a round trip through the other
-- person: an invitation needed the invitee to follow the inviter first (a
-- follow request, then an accept), and a join request needed the owner to
-- approve it. Sharing notes with a classmate took four steps on two screens;
-- for someone without an account it took signing up, finding the folder by
-- search and waiting.
--
-- A link is a manager's standing invitation, carried by a URL: anyone signed in
-- who opens it and presses Join becomes a member with the link's role. It is
-- an explicit grant by someone who may already invite — so it is one more
-- membership-writing RPC, not a way around them.
--
-- - One live link per folder and role. Asking for the link again returns the
--   same one, so a manager can copy it from the share panel any time; Reset
--   replaces it (the old URL stops working at once) and Turn off revokes it.
-- - The code is 128 random bits. Only the folder's managers can read it (RLS);
--   everyone else reaches a link only through notes_link_preview and
--   notes_join_by_link, by code.
-- - An `editor` link is allowed but never the default; the share panel says
--   what it grants before it is created.
-- - Joining by link makes the new member follow the link's creator (accepted).
--   Sharing a link is the creator's consent to that, as featuring a folder is
--   for onboarding — and it is what lets the creator invite them by name to
--   the next folder without another follow request.

create table public.notes_folder_links (
  id uuid primary key default gen_random_uuid(),
  folder_id uuid not null references public.notes_folders (id) on delete cascade,
  code text not null unique check (code ~ '^[A-Za-z0-9_-]{22}$'),
  role text not null references public.notes_folder_roles (role) check (role in ('viewer', 'editor')),
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  uses integer not null default 0,
  revoked_at timestamptz
);

create unique index notes_folder_links_live
  on public.notes_folder_links (folder_id, role) where revoked_at is null;
create index notes_folder_links_created_by on public.notes_folder_links (created_by);

alter table public.notes_folder_links enable row level security;

-- Managers read their folder's links. Nobody writes them directly: the two
-- RPCs below are the only writers (no insert/update/delete policy — on purpose).
create policy notes_folder_links_select on public.notes_folder_links
  for select to authenticated using (public.notes_can_manage_folder(folder_id));

revoke all on public.notes_folder_links from anon;
revoke insert, update, delete on public.notes_folder_links from authenticated;

-- 22 characters of base64url: 128 bits from the CSPRNG.
create or replace function public.notes_new_link_code()
returns text
language sql
volatile
set search_path = public, extensions, pg_temp
as $$
  select translate(rtrim(encode(gen_random_bytes(16), 'base64'), '='), '+/', '-_');
$$;

revoke execute on function public.notes_new_link_code() from public, anon, authenticated;

-- The folder's live link for a role, created if there is none. `p_reset`
-- revokes the live one first, so the old URL stops working.
create or replace function public.notes_folder_link(
  p_folder uuid,
  p_role text default 'viewer',
  p_reset boolean default false
)
returns text
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_code text;
begin
  if auth.uid() is null or not public.notes_can_manage_folder(p_folder) then
    raise exception 'not authorized to manage this folder' using errcode = '42501';
  end if;
  if p_role not in ('viewer', 'editor') then
    raise exception 'invalid role: %', p_role using errcode = '22023';
  end if;
  if exists (select 1 from public.notes_folders where id = p_folder and deleted) then
    raise exception 'no such folder' using errcode = 'P0002';
  end if;

  -- Two managers pressing "copy link" at once get the same link.
  perform pg_advisory_xact_lock(hashtext('notes_folder_link:' || p_folder::text || ':' || p_role));

  if p_reset then
    update public.notes_folder_links
       set revoked_at = now()
     where folder_id = p_folder and role = p_role and revoked_at is null;
  else
    select code into v_code
      from public.notes_folder_links
     where folder_id = p_folder and role = p_role and revoked_at is null;
    if v_code is not null then
      return v_code;
    end if;
  end if;

  insert into public.notes_folder_links (folder_id, code, role, created_by)
  values (p_folder, public.notes_new_link_code(), p_role, auth.uid())
  returning code into v_code;
  return v_code;
end;
$$;

-- Turns a folder's link off: the URL stops working, members stay members.
create or replace function public.notes_revoke_folder_link(p_folder uuid, p_role text)
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_count integer;
begin
  if auth.uid() is null or not public.notes_can_manage_folder(p_folder) then
    raise exception 'not authorized to manage this folder' using errcode = '42501';
  end if;
  update public.notes_folder_links
     set revoked_at = now()
   where folder_id = p_folder and role = p_role and revoked_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- What a link leads to, for the join page: enough to decide whether to join,
-- nothing inside the folder. A dead or unknown code is one answer, `invalid`,
-- whichever it is.
create or replace function public.notes_link_preview(p_code text)
returns table (
  status text,          -- 'ok' | 'member' | 'invalid'
  folder_slug text,
  folder_name text,
  description text,
  owner_username text,
  owner_avatar text,
  role text,
  member_count integer
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_link public.notes_folder_links;
  v_folder public.notes_folders;
begin
  if v_uid is null then
    raise exception 'authentication required' using errcode = '42501';
  end if;

  select l.* into v_link
    from public.notes_folder_links l
   where l.code = p_code and l.revoked_at is null;
  if v_link.id is not null then
    select f.* into v_folder from public.notes_folders f where f.id = v_link.folder_id and not f.deleted;
  end if;
  if v_link.id is null or v_folder.id is null then
    return query select 'invalid'::text, null::text, null::text, null::text, null::text, null::text, null::text, null::integer;
    return;
  end if;

  return query
  select
    case when exists (select 1 from public.notes_folder_members m
                       where m.folder_id = v_folder.id and m.user_id = v_uid)
         then 'member' else 'ok' end,
    v_folder.slug,
    v_folder.name,
    v_folder.description,
    p.username,
    p.avatar_url,
    v_link.role,
    (select count(*)::integer from public.notes_folder_members m where m.folder_id = v_folder.id)
  from public.profiles p
  where p.id = v_folder.owner_id;
end;
$$;

-- Joins the caller to the folder a live link leads to, with the link's role.
-- Already a member: nothing changes (a link never demotes or promotes).
create or replace function public.notes_join_by_link(p_code text)
returns table (status text, folder_slug text, owner_id uuid)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_link public.notes_folder_links;
  v_folder public.notes_folders;
begin
  if v_uid is null then
    raise exception 'authentication required' using errcode = '42501';
  end if;

  select l.* into v_link
    from public.notes_folder_links l
   where l.code = p_code and l.revoked_at is null
   for update;
  if v_link.id is not null then
    select f.* into v_folder from public.notes_folders f where f.id = v_link.folder_id and not f.deleted;
  end if;
  if v_link.id is null or v_folder.id is null then
    raise exception 'this invite link is no longer valid' using errcode = 'P0002';
  end if;

  if exists (select 1 from public.notes_folder_members m
              where m.folder_id = v_folder.id and m.user_id = v_uid) then
    return query select 'member'::text, v_folder.slug, v_folder.owner_id;
    return;
  end if;

  insert into public.notes_folder_members (folder_id, user_id, role)
  values (v_folder.id, v_uid, v_link.role);

  update public.notes_folder_links set uses = uses + 1 where id = v_link.id;

  -- Anything pending between this person and the folder is settled now.
  update public.notes_folder_join_requests r
     set status = 'approved', decided_by = v_link.created_by, decided_at = now()
   where r.folder_id = v_folder.id and r.user_id = v_uid and r.status = 'pending';
  update public.notes_folder_invitations i
     set status = 'accepted', responded_at = now()
   where i.folder_id = v_folder.id and i.invitee_id = v_uid and i.status = 'pending';

  -- Follow the person who shared the link (see the header).
  if v_link.created_by <> v_uid then
    insert into public.notes_follows (follower_id, followee_id, status)
    values (v_uid, v_link.created_by, 'accepted')
    on conflict (follower_id, followee_id) do update set status = 'accepted';
  end if;

  return query select 'joined'::text, v_folder.slug, v_folder.owner_id;
end;
$$;

revoke execute on function public.notes_folder_link(uuid, text, boolean) from public, anon;
revoke execute on function public.notes_revoke_folder_link(uuid, text) from public, anon;
revoke execute on function public.notes_link_preview(text) from public, anon;
revoke execute on function public.notes_join_by_link(text) from public, anon;
grant execute on function public.notes_folder_link(uuid, text, boolean) to authenticated;
grant execute on function public.notes_revoke_folder_link(uuid, text) to authenticated;
grant execute on function public.notes_link_preview(text) to authenticated;
grant execute on function public.notes_join_by_link(text) to authenticated;

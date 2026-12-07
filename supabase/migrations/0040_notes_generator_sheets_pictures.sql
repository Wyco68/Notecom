-- Slide pictures and cheatsheets written by the Go generator on the VPS.
--
-- 0036 sent lessons and quizzes to tools/generator; slide pictures and the
-- three cheatsheet steps stayed on the app's own requests, which is why the
-- app server also had to hold the owner's ANTHROPIC_API_KEY (0039). Now every
-- kind can go to the VPS, so with GENERATOR_RUNNER=vps the app needs no AI
-- key at all.
--
-- 1. notes_enqueue_job accepts runner = 'vps' for every kind. Otherwise it is
--    0039's, charging included, unchanged.
--
-- 2. notes_gen_ai_call: 0039's ceiling on the AI calls one job may make, for
--    VPS jobs — 8, plus 4 per chapter for a cheatsheet's writing or review.
--    The generator counts every call before making it and stops at the
--    ceiling, as the app's worker does. One formula for both runners:
--    notes_job_ai_ceiling.
--
-- 3. What the new kinds read and write. Each function follows 0036: the
--    caller must hold the job (its worker token and a live lease) and acts
--    on the job's folder only, and every read or write first re-checks — as
--    the owner, with the same notes_can_write_folder RLS uses — that the
--    owner may still write there (every step needs that, as in the app).
--    - notes_gen_doc: one live document of the folder — the lesson a
--      pictures job adds to, a sheet, a document a sheet adds as a source.
--    - notes_gen_chapters: the lessons in a sheet's chapter range.
--    - notes_gen_docs: 0036's, now for sheets too (numbering a new one).
--    - notes_gen_save_pictures: the lesson with its pictures placed, its new
--      search chunks and the job's result, in one transaction.
--    - notes_gen_save_sheet: a new sheet, or the next version of the job's
--      own sheet, with the job's state and result, in one transaction — so a
--      step whose worker dies after saving neither saves twice nor starts a
--      second sheet.
--    Neither save overwrites a version it didn't read: when the reader
--    changed the document in between, the save is refused ('document
--    changed') and the generator reads it again — a sheet's meta change is
--    applied to the meta as stored, as lib/generate/save.ts does.
--    notes_gen_save_doc (0036) is narrowed to the two kinds that write a
--    new lesson or quiz.
--
-- The pictures themselves never pass through the database or a storage
-- credential: when the app files a pictures job it signs, as the reader, an
-- upload token for each picture the run may place (the notes-media bucket's
-- own policies decide), and the generator stores the ones it places with
-- those tokens, each at the content-named path it was signed for.

-- 1 --------------------------------------------------------------------------

alter table public.notes_jobs drop constraint if exists notes_jobs_vps_kinds;

create or replace function public.notes_enqueue_job(
  p_folder uuid,
  p_kind text,
  p_service text,
  p_model text,
  p_params jsonb,
  p_runner text default 'web'
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_units integer;
  v_left integer;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  -- Absent and unwritable look the same.
  if p_folder is null or not public.notes_can_write_folder(p_folder) then
    raise exception 'folder not found' using errcode = 'P0002';
  end if;
  if p_params is null or jsonb_typeof(p_params) <> 'object' or pg_column_size(p_params) > 512 * 1024 then
    raise exception 'invalid job' using errcode = '22023';
  end if;
  if p_runner is null or p_runner not in ('web', 'vps') then
    raise exception 'invalid job' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('notes_jobs:' || v_uid::text));
  if (select count(*) from public.notes_jobs
      where owner_id = v_uid and status in ('queued', 'running')) >= 3 then
    raise exception 'too many jobs' using errcode = 'P0001';
  end if;
  if (select count(*) from public.notes_jobs
      where owner_id = v_uid and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'too many jobs this hour' using errcode = 'P0001';
  end if;

  v_units := public.notes_job_units(p_kind, p_params);
  select a.remaining into v_left from public.notes_generation_allowance() a;
  if coalesce(v_left, 0) < v_units then
    raise exception 'generation limit reached'
      using errcode = 'P0001',
            detail = format('%s left this month; this needs %s', coalesce(v_left, 0), v_units);
  end if;

  insert into public.notes_jobs (owner_id, folder_id, kind, service, model, params, runner, log)
  values (
    v_uid, p_folder, p_kind, p_service, p_model, p_params, p_runner,
    case when p_runner = 'vps' then array['Queued on the generator.'] else '{}'::text[] end
  )
  returning id into v_id;
  insert into public.notes_usage (job_id, user_id, kind, units) values (v_id, v_uid, p_kind, v_units);
  if p_runner = 'vps' then
    insert into public.notes_job_outbox (job_id, event) values (v_id, 'filed');
    perform pg_notify('notes_job_outbox', '');
  end if;
  return v_id;
end;
$$;

revoke execute on function public.notes_enqueue_job(uuid, text, text, text, jsonb, text) from public, anon;
grant execute on function public.notes_enqueue_job(uuid, text, text, text, jsonb, text) to authenticated;

-- 2 --------------------------------------------------------------------------

-- A document: one call, fix rounds and continuations. A cheatsheet's
-- writing or review: the same per chapter.
create or replace function public.notes_job_ai_ceiling(p_kind text, p_params jsonb)
returns integer
language sql
immutable
set search_path = public, pg_temp
as $$
  select 8 + case when p_kind in ('sheet-write', 'sheet-review')
    then 4 * coalesce(jsonb_array_length(
      case when jsonb_typeof(p_params -> 'order') = 'array' then p_params -> 'order' end), 0)
    else 0 end;
$$;

revoke execute on function public.notes_job_ai_ceiling(text, jsonb) from public, anon, authenticated, service_role;

-- 0039's, with the ceiling from the shared formula.
create or replace function public.notes_job_ai_call(p_id uuid, p_worker uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or p_worker is null then
    return false;
  end if;
  update public.notes_jobs
     set ai_calls = ai_calls + 1
   where id = p_id and owner_id = auth.uid() and runner = 'web'
     and status = 'running' and worker = p_worker
     and ai_calls < public.notes_job_ai_ceiling(kind, params);
  return found;
end;
$$;

-- One AI call by the generator, counted before it is made. False when the
-- job has used its calls; 'job not held' when it isn't this worker's.
create function public.notes_gen_ai_call(p_id uuid, p_worker uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v public.notes_jobs := public.notes_gen_held(p_id, p_worker);
begin
  update public.notes_jobs
     set ai_calls = ai_calls + 1
   where id = v.id and ai_calls < public.notes_job_ai_ceiling(kind, params);
  return found;
end;
$$;

-- 3 --------------------------------------------------------------------------

-- One live document of the job's folder.
create function public.notes_gen_doc(p_id uuid, p_worker uuid, p_kind text, p_doc_key text)
returns table (doc_key text, slug text, title text, seq integer, html text, meta jsonb, version integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v public.notes_jobs := public.notes_gen_held(p_id, p_worker);
begin
  if p_kind not in ('lesson', 'quiz', 'sheet') then
    raise exception 'invalid kind' using errcode = '22023';
  end if;
  if not public.notes_gen_owner_can_write(v) then
    raise exception 'folder not writable' using errcode = '42501';
  end if;
  return query
  select d.doc_key, d.slug, d.title, d.seq, d.html, d.meta, d.version
    from public.notes_documents d
   where d.folder_id = v.folder_id and d.kind = p_kind and d.doc_key = p_doc_key and d.deleted = false;
end;
$$;

-- The lessons numbered p_from to p_to: a sheet's chapters. A sheet covers at
-- most 40 chapters (the app's limit when it is made).
create function public.notes_gen_chapters(p_id uuid, p_worker uuid, p_from integer, p_to integer)
returns table (doc_key text, title text, seq integer, html text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v public.notes_jobs := public.notes_gen_held(p_id, p_worker);
begin
  if p_from is null or p_to is null or p_from < 0 or p_to < p_from or p_to - p_from >= 40 then
    raise exception 'invalid range' using errcode = '22023';
  end if;
  if not public.notes_gen_owner_can_write(v) then
    raise exception 'folder not writable' using errcode = '42501';
  end if;
  return query
  select d.doc_key, d.title, d.seq, d.html
    from public.notes_documents d
   where d.folder_id = v.folder_id and d.kind = 'lesson' and d.deleted = false
     and d.seq between p_from and p_to
   order by d.seq, d.created_at;
end;
$$;

-- 0036's, for sheets too: lib/generate/save.ts numbers a new sheet after the
-- folder's others the same way.
create or replace function public.notes_gen_docs(p_id uuid, p_worker uuid, p_kind text)
returns table (doc_key text, title text, seq integer, deleted boolean)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v public.notes_jobs := public.notes_gen_held(p_id, p_worker);
begin
  if p_kind not in ('lesson', 'quiz', 'sheet') then
    raise exception 'invalid kind' using errcode = '22023';
  end if;
  if not public.notes_gen_owner_can_write(v) then
    raise exception 'folder not writable' using errcode = '42501';
  end if;
  with ordered as (
    select d.id, row_number() over (order by d.seq, d.created_at) as n
      from public.notes_documents d
     where d.folder_id = v.folder_id and d.kind = p_kind and d.deleted = false
  )
  update public.notes_documents d
     set seq = o.n
    from ordered o
   where d.id = o.id and d.seq <> o.n;
  return query
  select d.doc_key, d.title, d.seq, d.deleted
    from public.notes_documents d
   where d.folder_id = v.folder_id and d.kind = p_kind
   order by d.deleted, d.seq;
end;
$$;

-- 0036's, for the job kinds that write a new lesson or quiz only.
create or replace function public.notes_gen_save_doc(
  p_id uuid,
  p_worker uuid,
  p_kind text,
  p_doc_key text,
  p_slug text,
  p_title text,
  p_seq integer,
  p_html text,
  p_chunks jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v public.notes_jobs := public.notes_gen_held(p_id, p_worker);
  v_doc uuid;
  v_result jsonb;
begin
  if v.kind not in ('lesson', 'quiz')
     or p_kind is distinct from v.kind
     or p_doc_key !~ '^[0-9]{2,}-[a-z0-9][a-z0-9-]{0,190}$'
     or p_slug !~ '^[a-z0-9][a-z0-9-]{0,180}$'
     or coalesce(char_length(p_title), 0) not between 1 and 300
     or p_seq is null or p_seq < 1
     or p_html is null or octet_length(p_html) > 4 * 1024 * 1024
     or jsonb_typeof(p_chunks) is distinct from 'array' then
    raise exception 'invalid document' using errcode = '22023';
  end if;
  if not public.notes_gen_owner_can_write(v) then
    raise exception 'folder not writable' using errcode = '42501';
  end if;

  insert into public.notes_documents
    (id, folder_id, kind, doc_key, slug, title, seq, html, meta, created_at, updated_at, version, deleted)
  values
    (gen_random_uuid(), v.folder_id, p_kind, p_doc_key, p_slug, p_title, p_seq, p_html, null, now(), now(), 1, false)
  on conflict (folder_id, kind, doc_key) do nothing
  returning id into v_doc;
  if v_doc is null then
    return null;
  end if;

  insert into public.notes_doc_chunks
    (document_id, folder_id, idx, doc_version, topic, heading, heading_index, summary, keywords, body, html)
  select v_doc, v.folder_id, c.idx, 1, c.topic, c.heading, c.heading_index, c.summary, c.keywords, c.body, c.html
    from jsonb_to_recordset(p_chunks) as c(
      idx integer, topic text, heading text, heading_index integer,
      summary text, keywords text, body text, html text
    );

  v_result := jsonb_build_object('id', p_doc_key, 'title', p_title);
  update public.notes_jobs set result = v_result, updated_at = now() where id = v.id;
  return v_result;
end;
$$;

-- The lesson a pictures job placed pictures in: new HTML at the version the
-- generator read, its search chunks rebuilt, and the job's result. Key,
-- name, number and title stay the lesson's own (lib/generate/save.ts,
-- savePictures).
create function public.notes_gen_save_pictures(
  p_id uuid,
  p_worker uuid,
  p_html text,
  p_chunks jsonb,
  p_version integer
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v public.notes_jobs := public.notes_gen_held(p_id, p_worker);
  v_doc public.notes_documents;
  v_result jsonb;
begin
  if v.kind <> 'pictures'
     or p_html is null or octet_length(p_html) > 4 * 1024 * 1024
     or jsonb_typeof(p_chunks) is distinct from 'array'
     or p_version is null then
    raise exception 'invalid document' using errcode = '22023';
  end if;
  if not public.notes_gen_owner_can_write(v) then
    raise exception 'folder not writable' using errcode = '42501';
  end if;

  select d.* into v_doc
    from public.notes_documents d
   where d.folder_id = v.folder_id and d.kind = 'lesson' and d.doc_key = v.params ->> 'docKey' and d.deleted = false
     for update;
  if not found then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  if v_doc.version <> p_version then
    raise exception 'document changed' using errcode = '40001';
  end if;

  if v_doc.html is distinct from p_html then
    update public.notes_documents
       set html = p_html, version = v_doc.version + 1, updated_at = now()
     where id = v_doc.id;
    delete from public.notes_doc_chunks where document_id = v_doc.id;
    insert into public.notes_doc_chunks
      (document_id, folder_id, idx, doc_version, topic, heading, heading_index, summary, keywords, body, html)
    select v_doc.id, v.folder_id, c.idx, v_doc.version + 1, c.topic, c.heading, c.heading_index, c.summary, c.keywords, c.body, c.html
      from jsonb_to_recordset(p_chunks) as c(
        idx integer, topic text, heading text, heading_index integer,
        summary text, keywords text, body text, html text
      );
  end if;

  v_result := jsonb_build_object('id', v_doc.doc_key, 'title', v_doc.title);
  update public.notes_jobs set result = v_result, updated_at = now() where id = v.id;
  return v_result;
end;
$$;

-- One version of a cheatsheet. Without p_version, a new sheet under a key the
-- generator chose (only a writing job starts one; null when the key is
-- taken). With it, the next version of the job's own sheet — the one it was
-- filed for, or the one it started — at the version the generator read:
-- p_html null keeps the stored fragment (a review only changes the meta).
-- The job's state and result are written in the same transaction.
create function public.notes_gen_save_sheet(
  p_id uuid,
  p_worker uuid,
  p_doc_key text,
  p_slug text,
  p_title text,
  p_seq integer,
  p_html text,
  p_meta jsonb,
  p_version integer,
  p_state jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v public.notes_jobs := public.notes_gen_held(p_id, p_worker);
  v_doc public.notes_documents;
  v_new uuid;
  v_result jsonb;
begin
  if v.kind not in ('sheet-write', 'sheet-edit', 'sheet-review')
     or (p_html is not null and octet_length(p_html) > 4 * 1024 * 1024)
     or jsonb_typeof(p_meta) is distinct from 'object' or pg_column_size(p_meta) > 8 * 1024 * 1024
     or jsonb_typeof(p_state) is distinct from 'object' or pg_column_size(p_state) > 4 * 1024 * 1024 then
    raise exception 'invalid document' using errcode = '22023';
  end if;
  if not public.notes_gen_owner_can_write(v) then
    raise exception 'folder not writable' using errcode = '42501';
  end if;

  if p_version is null then
    if v.kind <> 'sheet-write' or v.params ? 'docKey' or v.result is not null
       or p_html is null
       or p_doc_key !~ '^[0-9]{2,}-[a-z0-9][a-z0-9-]{0,190}$'
       or p_slug !~ '^[a-z0-9][a-z0-9-]{0,180}$'
       or coalesce(char_length(p_title), 0) not between 1 and 300
       or p_seq is null or p_seq < 1 then
      raise exception 'invalid document' using errcode = '22023';
    end if;
    insert into public.notes_documents
      (id, folder_id, kind, doc_key, slug, title, seq, html, meta, created_at, updated_at, version, deleted)
    values
      (gen_random_uuid(), v.folder_id, 'sheet', p_doc_key, p_slug, p_title, p_seq, p_html, p_meta, now(), now(), 1, false)
    on conflict (folder_id, kind, doc_key) do nothing
    returning id into v_new;
    if v_new is null then
      return null;
    end if;
    v_result := jsonb_build_object('id', p_doc_key, 'title', p_title);
  else
    if p_doc_key is distinct from coalesce(v.params ->> 'docKey', v.result ->> 'id') then
      raise exception 'invalid document' using errcode = '22023';
    end if;
    select d.* into v_doc
      from public.notes_documents d
     where d.folder_id = v.folder_id and d.kind = 'sheet' and d.doc_key = p_doc_key and d.deleted = false
       for update;
    if not found then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
    if v_doc.version <> p_version then
      raise exception 'document changed' using errcode = '40001';
    end if;
    if v_doc.html is distinct from coalesce(p_html, v_doc.html) or v_doc.meta is distinct from p_meta then
      update public.notes_documents
         set html = coalesce(p_html, v_doc.html), meta = p_meta, version = v_doc.version + 1, updated_at = now()
       where id = v_doc.id;
    end if;
    v_result := jsonb_build_object('id', v_doc.doc_key, 'title', v_doc.title);
  end if;

  update public.notes_jobs set state = p_state, result = v_result, updated_at = now() where id = v.id;
  return v_result;
end;
$$;

-- Only the generator calls these.
revoke execute on function public.notes_gen_ai_call(uuid, uuid) from public, anon, authenticated, service_role;
revoke execute on function public.notes_gen_doc(uuid, uuid, text, text) from public, anon, authenticated, service_role;
revoke execute on function public.notes_gen_chapters(uuid, uuid, integer, integer) from public, anon, authenticated, service_role;
revoke execute on function public.notes_gen_docs(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke execute on function public.notes_gen_save_doc(uuid, uuid, text, text, text, text, integer, text, jsonb) from public, anon, authenticated, service_role;
revoke execute on function public.notes_gen_save_pictures(uuid, uuid, text, jsonb, integer) from public, anon, authenticated, service_role;
revoke execute on function public.notes_gen_save_sheet(uuid, uuid, text, text, text, integer, text, jsonb, integer, jsonb) from public, anon, authenticated, service_role;

grant execute on function public.notes_gen_ai_call(uuid, uuid) to notes_generator;
grant execute on function public.notes_gen_doc(uuid, uuid, text, text) to notes_generator;
grant execute on function public.notes_gen_chapters(uuid, uuid, integer, integer) to notes_generator;
grant execute on function public.notes_gen_docs(uuid, uuid, text) to notes_generator;
grant execute on function public.notes_gen_save_doc(uuid, uuid, text, text, text, text, integer, text, jsonb) to notes_generator;
grant execute on function public.notes_gen_save_pictures(uuid, uuid, text, jsonb, integer) to notes_generator;
grant execute on function public.notes_gen_save_sheet(uuid, uuid, text, text, text, integer, text, jsonb, integer, jsonb) to notes_generator;

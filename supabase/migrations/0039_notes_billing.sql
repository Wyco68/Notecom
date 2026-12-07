-- Paid generation.
--
-- Generation on the web used to run on each reader's own AI key. Now the
-- app's owner pays the AI bill with one key of their own — the generator's
-- ANTHROPIC_API_KEY on the VPS, and the web worker's for the job kinds still
-- worked there — and readers pay the owner for a plan: a number of
-- generations a month. (A Claude Pro/Max subscription can't be that key:
-- Anthropic's terms keep a subscription to its holder's own use, so paid
-- generation for other people runs on the API.)
--
-- 1. notes_plans: what can be bought. Everyone without a live plan is on
--    'free'. Prices and allowances are rows, changed with an UPDATE, never in
--    code.
-- 2. notes_subscriptions: one row per paying reader, written only by Stripe's
--    webhook (through the notes_billing role, below) or by an admin granting a
--    plan by hand to someone who paid another way.
-- 3. notes_usage: the ledger. notes_enqueue_job charges every job in the same
--    transaction that files it, and refuses one over the allowance. A job
--    that ended in error or was stopped without saving anything does not
--    count. Readers can read their own rows and write none.
-- 4. notes_jobs.ai_calls: a ceiling on the AI calls a web-worked job may make.
--    A web worker acts as the reader, so the reader can also write its
--    progress (0035); this counter is the one thing about a job they can't
--    reset, which bounds what one paid job can cost on the owner's key.
-- 5. notes_billing_admins and the notes_admin_* functions: granting a plan by
--    hand.
-- 6. notes_billing: the Stripe webhook's database login. Like notes_generator
--    (0036) it is not a service key: it owns nothing, has no table
--    privileges and bypasses no RLS. It can call notes_billing_apply, which
--    writes one subscription row from one verified Stripe event.

-- 1 --------------------------------------------------------------------------

create table public.notes_plans (
  id text primary key check (id ~ '^[a-z][a-z0-9-]{1,31}$'),
  name text not null check (char_length(name) between 1 and 40),
  monthly_generations integer not null check (monthly_generations between 0 and 10000),
  -- shown as written, e.g. '฿99 / month'; null when not on sale
  price_label text check (price_label is null or char_length(price_label) <= 40),
  -- the Stripe Price this plan is sold as; null when not sold through Stripe
  stripe_price_id text unique check (stripe_price_id is null or stripe_price_id ~ '^price_[A-Za-z0-9]+$'),
  sort integer not null default 0,
  active boolean not null default true
);

insert into public.notes_plans (id, name, monthly_generations, price_label, sort) values
  ('free', 'Free', 3, null, 0),
  ('student', 'Student', 40, null, 10)
on conflict (id) do nothing;

alter table public.notes_plans enable row level security;
create policy notes_plans_select on public.notes_plans for select to authenticated using (true);
revoke all on public.notes_plans from anon;
revoke insert, update, delete on public.notes_plans from authenticated;

-- 2 --------------------------------------------------------------------------

create table public.notes_subscriptions (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  plan_id text not null references public.notes_plans (id),
  status text not null check (status in ('active', 'past_due', 'canceled')),
  current_period_end timestamptz not null,
  source text not null check (source in ('stripe', 'manual')),
  stripe_customer_id text check (stripe_customer_id is null or stripe_customer_id ~ '^cus_[A-Za-z0-9]+$'),
  stripe_subscription_id text unique check (stripe_subscription_id is null or stripe_subscription_id ~ '^sub_[A-Za-z0-9]+$'),
  -- the newest Stripe event applied, so a late, older one can't undo it
  last_event_at timestamptz,
  updated_at timestamptz not null default now()
);

create index notes_subscriptions_customer on public.notes_subscriptions (stripe_customer_id);
create index notes_subscriptions_plan on public.notes_subscriptions (plan_id);

alter table public.notes_subscriptions enable row level security;
create policy notes_subscriptions_select on public.notes_subscriptions
  for select to authenticated using (user_id = (select auth.uid()));
-- No write policy, and no write privilege: see the header.
revoke all on public.notes_subscriptions from anon;
revoke insert, update, delete on public.notes_subscriptions from authenticated;

-- 3 --------------------------------------------------------------------------

create table public.notes_usage (
  -- No foreign key: a reader deleting a job must not delete its charge.
  job_id uuid primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null,
  units integer not null check (units between 1 and 100),
  created_at timestamptz not null default now()
);

create index notes_usage_user_time on public.notes_usage (user_id, created_at desc);

alter table public.notes_usage enable row level security;
create policy notes_usage_select on public.notes_usage
  for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.notes_usage from anon;
revoke insert, update, delete on public.notes_usage from authenticated;

-- 5 (the table first: the allowance below reads it) ---------------------------

create table public.notes_billing_admins (
  user_id uuid primary key references public.profiles (id) on delete cascade
);

alter table public.notes_billing_admins enable row level security;
create policy notes_billing_admins_select on public.notes_billing_admins
  for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.notes_billing_admins from anon;
revoke insert, update, delete on public.notes_billing_admins from authenticated;

-- The app's owner. Change with an INSERT/DELETE in the SQL editor.
insert into public.notes_billing_admins (user_id)
select id from public.profiles where lower(username) = 'wyco'
on conflict do nothing;

-- How many generations a job costs: one, or for a cheatsheet's writing and
-- review, one per five chapters.
create or replace function public.notes_job_units(p_kind text, p_params jsonb)
returns integer
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_kind in ('sheet-write', 'sheet-review') then
      greatest(1, ceil(coalesce(jsonb_array_length(
        case when jsonb_typeof(p_params -> 'order') = 'array' then p_params -> 'order' end), 0) / 5.0)::integer)
    else 1
  end;
$$;

-- The caller's plan and what is left of it this month (UTC calendar month).
create or replace function public.notes_generation_allowance()
returns table (
  plan_id text,
  plan_name text,
  monthly integer,
  used integer,
  remaining integer,
  resets_at timestamptz,
  status text,
  period_end timestamptz,
  source text,
  is_admin boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_sub public.notes_subscriptions;
  v_plan public.notes_plans;
  v_month timestamptz := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  v_used integer;
begin
  if v_uid is null then
    return;
  end if;
  select s.* into v_sub from public.notes_subscriptions s where s.user_id = v_uid;
  select p.* into v_plan from public.notes_plans p
   where p.id = case
     when v_sub.user_id is not null and v_sub.status in ('active', 'past_due') and v_sub.current_period_end > now()
       then v_sub.plan_id
     else 'free'
   end;
  select coalesce(sum(u.units), 0)::integer into v_used
    from public.notes_usage u
   where u.user_id = v_uid
     and u.created_at >= v_month
     and not exists (
       select 1 from public.notes_jobs j
        where j.id = u.job_id and j.status in ('error', 'cancelled') and j.result is null
     );
  return query select
    v_plan.id, v_plan.name, v_plan.monthly_generations, v_used,
    greatest(v_plan.monthly_generations - v_used, 0),
    v_month + interval '1 month',
    v_sub.status, v_sub.current_period_end, v_sub.source,
    exists (select 1 from public.notes_billing_admins a where a.user_id = v_uid);
end;
$$;

revoke execute on function public.notes_job_units(text, jsonb) from public, anon;
revoke execute on function public.notes_generation_allowance() from public, anon;
grant execute on function public.notes_job_units(text, jsonb) to authenticated;
grant execute on function public.notes_generation_allowance() to authenticated;

-- 3, continued: notes_enqueue_job charges the job it files. Same signature
-- and checks as 0036; new are the allowance check and the ledger row, both
-- inside the per-reader lock so two tabs can't both spend the last one.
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
  if p_runner is null or p_runner not in ('web', 'vps') or (p_runner = 'vps' and p_kind not in ('lesson', 'quiz')) then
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

-- 4 --------------------------------------------------------------------------

alter table public.notes_jobs add column if not exists ai_calls integer not null default 0;

-- One AI call by a web worker, counted before it is made. False when the job
-- isn't this worker's or has used its calls: the worker stops instead.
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
     -- A document: one call, fix rounds and continuations. A cheatsheet's
     -- writing or review: the same per chapter.
     and ai_calls < 8 + case when kind in ('sheet-write', 'sheet-review')
       then 4 * coalesce(jsonb_array_length(
         case when jsonb_typeof(params -> 'order') = 'array' then params -> 'order' end), 0)
       else 0 end;
  return found;
end;
$$;

revoke execute on function public.notes_job_ai_call(uuid, uuid) from public, anon;
grant execute on function public.notes_job_ai_call(uuid, uuid) to authenticated;

-- 5 --------------------------------------------------------------------------

create or replace function public.notes_require_billing_admin()
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null
     or not exists (select 1 from public.notes_billing_admins where user_id = auth.uid()) then
    raise exception 'not authorized' using errcode = '42501';
  end if;
end;
$$;

-- Gives someone a plan for some months — for a reader who paid another way.
-- Extends a hand-granted plan that is still running; refuses to touch one
-- Stripe is billing (that one is managed in Stripe).
create or replace function public.notes_admin_grant_plan(p_username text, p_plan text, p_months integer)
returns timestamptz
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid;
  v_sub public.notes_subscriptions;
  v_end timestamptz;
begin
  perform public.notes_require_billing_admin();
  if p_plan = 'free' or not exists (select 1 from public.notes_plans where id = p_plan) then
    raise exception 'invalid plan' using errcode = '22023';
  end if;
  if p_months is null or p_months < 1 or p_months > 24 then
    raise exception 'invalid number of months' using errcode = '22023';
  end if;
  select id into v_user from public.profiles where lower(username) = lower(trim(p_username));
  if v_user is null then
    raise exception 'no such user' using errcode = 'P0002';
  end if;

  select * into v_sub from public.notes_subscriptions where user_id = v_user for update;
  if v_sub.user_id is not null and v_sub.source = 'stripe'
     and v_sub.status in ('active', 'past_due') and v_sub.current_period_end > now() then
    raise exception 'already paying through Stripe — manage that plan in Stripe' using errcode = '22023';
  end if;

  v_end := greatest(
    case when v_sub.source = 'manual' and v_sub.status = 'active' then v_sub.current_period_end end,
    now()
  ) + make_interval(months => p_months);

  insert into public.notes_subscriptions (user_id, plan_id, status, current_period_end, source, updated_at)
  values (v_user, p_plan, 'active', v_end, 'manual', now())
  on conflict (user_id) do update
    set plan_id = excluded.plan_id,
        status = 'active',
        current_period_end = excluded.current_period_end,
        source = 'manual',
        stripe_subscription_id = null,
        updated_at = now();
  return v_end;
end;
$$;

-- Ends a hand-granted plan now. A Stripe plan is ended in Stripe.
create or replace function public.notes_admin_end_plan(p_username text)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.notes_require_billing_admin();
  update public.notes_subscriptions s
     set status = 'canceled', current_period_end = now(), updated_at = now()
    from public.profiles p
   where p.id = s.user_id and lower(p.username) = lower(trim(p_username)) and s.source = 'manual';
  return found;
end;
$$;

-- Every subscription, newest first, with this month's use.
create or replace function public.notes_admin_subscribers(p_limit integer default 100, p_offset integer default 0)
returns table (
  username text,
  plan_id text,
  status text,
  current_period_end timestamptz,
  source text,
  used integer
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.notes_require_billing_admin();
  return query
  select p.username, s.plan_id, s.status, s.current_period_end, s.source,
         (select coalesce(sum(u.units), 0)::integer from public.notes_usage u
           where u.user_id = s.user_id
             and u.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc')
    from public.notes_subscriptions s
    join public.profiles p on p.id = s.user_id
   order by s.updated_at desc
   limit least(greatest(coalesce(p_limit, 100), 1), 200)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

revoke execute on function public.notes_require_billing_admin() from public, anon, authenticated;
revoke execute on function public.notes_admin_grant_plan(text, text, integer) from public, anon;
revoke execute on function public.notes_admin_end_plan(text) from public, anon;
revoke execute on function public.notes_admin_subscribers(integer, integer) from public, anon;
grant execute on function public.notes_admin_grant_plan(text, text, integer) to authenticated;
grant execute on function public.notes_admin_end_plan(text) to authenticated;
grant execute on function public.notes_admin_subscribers(integer, integer) to authenticated;

-- 6 --------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'notes_billing') then
    -- Serverless: a handful of short sessions at most.
    create role notes_billing nologin noinherit connection limit 5;
  end if;
end;
$$;

alter role notes_billing set statement_timeout = '15s';
alter role notes_billing set idle_in_transaction_session_timeout = '30s';
grant usage on schema public to notes_billing;

-- One Stripe subscription event, already verified by the webhook route. The
-- reader is the subscription's metadata.user_id (set at checkout), or — for
-- an event that lacks it — whoever already holds that subscription or
-- customer. Stripe's statuses fold into three: active (and trialing),
-- past_due (and unpaid: kept until the period ends), canceled (the rest).
create or replace function public.notes_billing_apply(
  p_user uuid,
  p_price text,
  p_status text,
  p_period_end timestamptz,
  p_customer text,
  p_subscription text,
  p_event_at timestamptz
) returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := p_user;
  v_plan text;
  v_status text;
  v_sub public.notes_subscriptions;
begin
  if p_subscription is null or p_customer is null or p_period_end is null or p_event_at is null then
    raise exception 'incomplete event' using errcode = '22023';
  end if;
  if v_user is null then
    select user_id into v_user from public.notes_subscriptions
     where stripe_subscription_id = p_subscription
        or (stripe_customer_id = p_customer and stripe_customer_id is not null)
     limit 1;
  end if;
  if v_user is null or not exists (select 1 from public.profiles where id = v_user) then
    return 'unknown reader';
  end if;

  v_status := case
    when p_status in ('active', 'trialing') then 'active'
    when p_status in ('past_due', 'unpaid') then 'past_due'
    else 'canceled'
  end;
  select id into v_plan from public.notes_plans where stripe_price_id = p_price;
  if v_plan is null then
    if v_status <> 'canceled' then
      raise exception 'no plan is sold as price %', p_price using errcode = '22023';
    end if;
    v_plan := 'free';
  end if;

  select * into v_sub from public.notes_subscriptions where user_id = v_user for update;
  if v_sub.user_id is not null then
    if v_sub.last_event_at is not null and v_sub.last_event_at > p_event_at then
      return 'stale';
    end if;
    -- A different, older subscription ending must not end the live one.
    if v_status = 'canceled' and v_sub.stripe_subscription_id is not null
       and v_sub.stripe_subscription_id <> p_subscription then
      return 'other subscription';
    end if;
  end if;

  insert into public.notes_subscriptions (
    user_id, plan_id, status, current_period_end, source,
    stripe_customer_id, stripe_subscription_id, last_event_at, updated_at
  ) values (
    v_user, v_plan, v_status, p_period_end, 'stripe', p_customer, p_subscription, p_event_at, now()
  )
  on conflict (user_id) do update
    set plan_id = excluded.plan_id,
        status = excluded.status,
        current_period_end = excluded.current_period_end,
        source = 'stripe',
        stripe_customer_id = excluded.stripe_customer_id,
        stripe_subscription_id = excluded.stripe_subscription_id,
        last_event_at = excluded.last_event_at,
        updated_at = now();
  return v_status;
end;
$$;

revoke execute on function public.notes_billing_apply(uuid, text, text, timestamptz, text, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.notes_billing_apply(uuid, text, text, timestamptz, text, text, timestamptz)
  to notes_billing;

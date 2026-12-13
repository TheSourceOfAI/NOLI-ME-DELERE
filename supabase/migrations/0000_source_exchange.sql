
-- ───────────── profiles
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  handle text not null unique check (handle ~ '^[a-z0-9_]{3,24}$'),
  created_at timestamptz not null default now()
);
grant select on public.profiles to anon, authenticated;
grant update (handle) on public.profiles to authenticated;
grant all on public.profiles to service_role;
alter table public.profiles enable row level security;
create policy "Handles are public" on public.profiles for select to anon, authenticated using (true);
create policy "Owner updates own handle" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  base text;
  candidate text;
  n int := 0;
begin
  base := lower(regexp_replace(coalesce(new.raw_user_meta_data->>'handle', ''), '[^a-zA-Z0-9_]', '', 'g'));
  if length(base) < 3 then base := 'agent'; end if;
  base := left(base, 16);
  candidate := base;
  loop
    begin
      insert into public.profiles (id, handle) values (new.id, candidate);
      return new;
    exception when unique_violation then
      n := n + 1;
      if n > 10 then return new; end if;
      candidate := base || '_' || substr(md5(new.id::text || n::text), 1, 6);
    end;
  end loop;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ───────────── declarative specialist validation (mirrors src/engine/rules.js)
create or replace function public.validate_condition(c jsonb, req text[], depth int) returns void
language plpgsql immutable set search_path = public as $$
declare
  item jsonb;
  op text;
  v jsonb;
  vt text;
begin
  if depth > 4 then raise exception 'invalid_spec: condition nesting deeper than 4'; end if;
  if jsonb_typeof(c) is distinct from 'object' then raise exception 'invalid_spec: condition must be an object'; end if;
  if c ? 'all' or c ? 'any' then
    if (select count(*) from jsonb_object_keys(c)) <> 1 then raise exception 'invalid_spec: group takes exactly one key'; end if;
    v := coalesce(c->'all', c->'any');
    if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) < 1 or jsonb_array_length(v) > 12 then
      raise exception 'invalid_spec: group needs 1-12 conditions';
    end if;
    for item in select * from jsonb_array_elements(v) loop
      perform public.validate_condition(item, req, depth + 1);
    end loop;
    return;
  end if;
  if c ? 'not' then
    if (select count(*) from jsonb_object_keys(c)) <> 1 then raise exception 'invalid_spec: not takes exactly one key'; end if;
    perform public.validate_condition(c->'not', req, depth + 1);
    return;
  end if;
  if exists (select 1 from jsonb_object_keys(c) k where k not in ('field', 'op', 'value')) then
    raise exception 'invalid_spec: unknown condition key';
  end if;
  if jsonb_typeof(c->'field') is distinct from 'string' then raise exception 'invalid_spec: condition field missing'; end if;
  if not ((c->>'field') = any (req)) then raise exception 'undeclared_field: %', left(c->>'field', 60); end if;
  if jsonb_typeof(c->'op') is distinct from 'string' then raise exception 'invalid_spec: condition op missing'; end if;
  op := c->>'op';
  v := c->'value';
  vt := jsonb_typeof(v);
  if op = 'exists' then
    if v is not null then raise exception 'invalid_spec: exists takes no value'; end if;
  elsif op in ('eq', 'neq') then
    if vt is null or vt not in ('string', 'number', 'boolean') then raise exception 'invalid_spec: % needs a scalar value', op; end if;
    if vt = 'string' and char_length(v #>> '{}') > 200 then raise exception 'invalid_spec: string too long'; end if;
  elsif op in ('gt', 'gte', 'lt', 'lte') then
    if vt is distinct from 'number' then raise exception 'invalid_spec: % needs a number', op; end if;
  elsif op in ('contains', 'startsWith', 'endsWith') then
    if vt is distinct from 'string' or char_length(v #>> '{}') < 1 or char_length(v #>> '{}') > 200 then
      raise exception 'invalid_spec: % needs a 1-200 character string', op;
    end if;
  elsif op = 'in' then
    if vt is distinct from 'array' or jsonb_array_length(v) < 1 or jsonb_array_length(v) > 32 then
      raise exception 'invalid_spec: in needs a list of 1-32 values';
    end if;
    for item in select * from jsonb_array_elements(v) loop
      if jsonb_typeof(item) not in ('string', 'number', 'boolean') then raise exception 'invalid_spec: in list holds scalars only'; end if;
      if jsonb_typeof(item) = 'string' and char_length(item #>> '{}') > 200 then raise exception 'invalid_spec: string too long'; end if;
    end loop;
  else
    raise exception 'invalid_spec: unknown operator';
  end if;
end $$;

create or replace function public.validate_specialist_spec(spec jsonb, allowed text[]) returns void
language plpgsql immutable set search_path = public as $$
declare
  req text[];
  f text;
  r jsonb;
  ids text[] := '{}';
begin
  if jsonb_typeof(spec) is distinct from 'object' then raise exception 'invalid_spec: rule set must be an object'; end if;
  if octet_length(spec::text) > 16000 then raise exception 'invalid_spec: rule set larger than 16000 bytes'; end if;
  if exists (select 1 from jsonb_object_keys(spec) k
             where k not in ('specVersion', 'id', 'name', 'version', 'description', 'requires', 'default', 'rules')) then
    raise exception 'invalid_spec: unknown top-level key';
  end if;
  if spec->'specVersion' is distinct from '1'::jsonb then raise exception 'invalid_spec: specVersion must be 1'; end if;
  if jsonb_typeof(spec->'id') is distinct from 'string' or (spec->>'id') !~ '^[a-z0-9][a-z0-9-]{1,47}$' then
    raise exception 'invalid_spec: id';
  end if;
  if jsonb_typeof(spec->'name') is distinct from 'string' or char_length(spec->>'name') not between 1 and 80 then
    raise exception 'invalid_spec: name';
  end if;
  if jsonb_typeof(spec->'version') is distinct from 'string' or (spec->>'version') !~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$' then
    raise exception 'invalid_spec: version';
  end if;
  if spec ? 'description' and (jsonb_typeof(spec->'description') <> 'string' or char_length(spec->>'description') > 400) then
    raise exception 'invalid_spec: description';
  end if;
  if jsonb_typeof(spec->'default') is distinct from 'boolean' then raise exception 'invalid_spec: default must be true or false'; end if;
  if jsonb_typeof(spec->'requires') is distinct from 'array' or jsonb_array_length(spec->'requires') > 24 then
    raise exception 'invalid_spec: requires';
  end if;
  if exists (select 1 from jsonb_array_elements(spec->'requires') e where jsonb_typeof(e) <> 'string') then
    raise exception 'invalid_spec: requires holds field names only';
  end if;
  select coalesce(array_agg(e), '{}') into req from jsonb_array_elements_text(spec->'requires') e;
  if (select count(distinct x) from unnest(req) x) <> coalesce(array_length(req, 1), 0) then
    raise exception 'invalid_spec: requires lists a field twice';
  end if;
  foreach f in array req loop
    if f !~ '^[a-z][a-z0-9_]{0,39}$' then raise exception 'invalid_spec: field name'; end if;
    if not (f = any (allowed)) then raise exception 'blocked_field: %', f; end if;
  end loop;
  if jsonb_typeof(spec->'rules') is distinct from 'array'
     or jsonb_array_length(spec->'rules') < 1 or jsonb_array_length(spec->'rules') > 40 then
    raise exception 'invalid_spec: rules must hold 1-40 entries';
  end if;
  for r in select * from jsonb_array_elements(spec->'rules') loop
    if jsonb_typeof(r) <> 'object' then raise exception 'invalid_spec: rule must be an object'; end if;
    if exists (select 1 from jsonb_object_keys(r) k where k not in ('id', 'when', 'decide', 'note')) then
      raise exception 'invalid_spec: unknown rule key';
    end if;
    if jsonb_typeof(r->'id') is distinct from 'string' or (r->>'id') !~ '^[a-z0-9][a-z0-9-]{0,47}$' then
      raise exception 'invalid_spec: rule id';
    end if;
    if (r->>'id') = any (ids) then raise exception 'invalid_spec: duplicate rule id'; end if;
    ids := ids || (r->>'id');
    if jsonb_typeof(r->'decide') is distinct from 'boolean' then raise exception 'invalid_spec: rule decide must be true or false'; end if;
    if r ? 'note' and (jsonb_typeof(r->'note') <> 'string' or char_length(r->>'note') > 200) then
      raise exception 'invalid_spec: rule note';
    end if;
    perform public.validate_condition(r->'when', req, 1);
  end loop;
end $$;

-- ───────────── challenges
create table public.challenges (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  market_key text not null check (market_key ~ '^[a-z][a-z0-9-]{1,39}$'),
  title text not null check (char_length(title) between 4 and 120),
  brief text not null default '' check (char_length(brief) <= 1200),
  decision_meaning text not null default '' check (char_length(decision_meaning) <= 240),
  allowed_fields text[] not null,
  case_count integer not null check (case_count between 1 and 5000),
  cap_usd numeric(10,2) not null check (cap_usd > 0 and cap_usd <= 100000),
  regression_penalty numeric(5,2) not null default 1 check (regression_penalty >= 0 and regression_penalty <= 100),
  deadline timestamptz not null,
  status text not null default 'open' check (status in ('open', 'closed', 'archived')),
  winner_submission_id uuid,
  result_entries integer check (result_entries >= 0),
  result_excluded integer check (result_excluded >= 0),
  result_fixes integer check (result_fixes >= 0),
  result_regressions integer check (result_regressions >= 0),
  result_score numeric(10,2),
  result_cases integer check (result_cases >= 0),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create index challenges_owner_idx on public.challenges (owner_id, created_at desc);
create index challenges_status_idx on public.challenges (status, deadline);
grant select on public.challenges to anon;
grant select, insert, update on public.challenges to authenticated;
grant all on public.challenges to service_role;
alter table public.challenges enable row level security;
create policy "Public sees open and closed listings" on public.challenges for select to anon
  using (status in ('open', 'closed'));
create policy "Members see listings and their own archive" on public.challenges for select to authenticated
  using (status in ('open', 'closed') or owner_id = (select auth.uid()));
create policy "Owner posts challenge" on public.challenges for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "Owner updates challenge" on public.challenges for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- ───────────── submissions
create table public.submissions (
  id uuid primary key default gen_random_uuid(),
  challenge_id uuid not null references public.challenges(id) on delete cascade,
  seller_id uuid not null references public.profiles(id) on delete cascade,
  spec jsonb not null,
  price_usd numeric(10,2) not null check (price_usd >= 0),
  note text not null default '' check (char_length(note) <= 500),
  status text not null default 'submitted' check (status in ('submitted', 'withdrawn')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (challenge_id, seller_id)
);
create index submissions_seller_idx on public.submissions (seller_id, created_at desc);
grant select, insert, update on public.submissions to authenticated;
grant all on public.submissions to service_role;
alter table public.submissions enable row level security;
create policy "Seller and challenge owner read a bid" on public.submissions for select to authenticated
  using (
    seller_id = (select auth.uid())
    or challenge_id in (select c.id from public.challenges c where c.owner_id = (select auth.uid()))
  );
create policy "Seller submits own bid" on public.submissions for insert to authenticated
  with check (seller_id = (select auth.uid()));
create policy "Seller edits own bid" on public.submissions for update to authenticated
  using (seller_id = (select auth.uid())) with check (seller_id = (select auth.uid()));

alter table public.challenges
  add constraint challenges_winner_fk foreign key (winner_submission_id)
  references public.submissions(id) on delete set null;
create index challenges_winner_idx on public.challenges (winner_submission_id);

-- ───────────── guards
create or replace function public.challenges_guard() returns trigger
language plpgsql set search_path = public as $$
declare
  f text;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'open' or new.winner_submission_id is not null or new.closed_at is not null
       or new.result_entries is not null or new.result_excluded is not null or new.result_fixes is not null
       or new.result_regressions is not null or new.result_score is not null or new.result_cases is not null then
      raise exception 'invalid_challenge: a new challenge starts open with no result';
    end if;
    if new.deadline <= now() or new.deadline > now() + interval '366 days' then
      raise exception 'invalid_challenge: deadline must be in the future and within a year';
    end if;
    if coalesce(array_length(new.allowed_fields, 1), 0) not between 1 and 24 then
      raise exception 'invalid_challenge: allow between 1 and 24 fields';
    end if;
    if (select count(distinct x) from unnest(new.allowed_fields) x) <> array_length(new.allowed_fields, 1) then
      raise exception 'invalid_challenge: a field is listed twice';
    end if;
    foreach f in array new.allowed_fields loop
      if f is null or f !~ '^[a-z][a-z0-9_]{0,39}$' then raise exception 'invalid_challenge: field name'; end if;
    end loop;
    new.created_at := now();
    return new;
  end if;

  if new.owner_id <> old.owner_id or new.market_key <> old.market_key or new.allowed_fields <> old.allowed_fields
     or new.cap_usd <> old.cap_usd or new.regression_penalty <> old.regression_penalty
     or new.case_count <> old.case_count or new.deadline <> old.deadline or new.created_at <> old.created_at then
    raise exception 'invalid_challenge: published terms cannot change';
  end if;
  if old.status = 'open' and new.status = 'open' then
    if new.winner_submission_id is not null or new.result_entries is not null then
      raise exception 'invalid_challenge: results are recorded when closing';
    end if;
    return new;
  end if;
  if old.status = 'open' and new.status = 'closed' then
    if new.winner_submission_id is not null and not exists (
      select 1 from public.submissions s
      where s.id = new.winner_submission_id and s.challenge_id = new.id and s.status = 'submitted'
    ) then
      raise exception 'invalid_challenge: winner must be a live bid on this challenge';
    end if;
    if new.result_entries is null or new.result_cases is null then
      raise exception 'invalid_challenge: closing needs the scored totals';
    end if;
    new.closed_at := now();
    return new;
  end if;
  if new.status = 'archived' and old.status in ('open', 'closed') then
    if new.winner_submission_id is distinct from old.winner_submission_id
       or new.result_entries is distinct from old.result_entries or new.result_excluded is distinct from old.result_excluded
       or new.result_fixes is distinct from old.result_fixes or new.result_regressions is distinct from old.result_regressions
       or new.result_score is distinct from old.result_score or new.result_cases is distinct from old.result_cases then
      raise exception 'invalid_challenge: archiving cannot change results';
    end if;
    if old.status = 'open' then new.closed_at := now(); end if;
    return new;
  end if;
  if new.status = old.status then
    if new.winner_submission_id is distinct from old.winner_submission_id
       or new.result_entries is distinct from old.result_entries or new.result_excluded is distinct from old.result_excluded
       or new.result_fixes is distinct from old.result_fixes or new.result_regressions is distinct from old.result_regressions
       or new.result_score is distinct from old.result_score or new.result_cases is distinct from old.result_cases
       or new.title <> old.title or new.brief <> old.brief or new.decision_meaning <> old.decision_meaning
       or new.closed_at is distinct from old.closed_at then
      raise exception 'invalid_challenge: a closed challenge is frozen';
    end if;
    return new;
  end if;
  raise exception 'invalid_challenge: status can only move open, closed, archived';
end $$;
create trigger challenges_guard_trg before insert or update on public.challenges
  for each row execute function public.challenges_guard();

create or replace function public.submissions_guard() returns trigger
language plpgsql set search_path = public as $$
declare
  ch public.challenges%rowtype;
begin
  if tg_op = 'UPDATE' then
    if new.challenge_id <> old.challenge_id or new.seller_id <> old.seller_id or new.created_at <> old.created_at then
      raise exception 'invalid_submission: a bid cannot move';
    end if;
    new.updated_at := now();
  else
    new.created_at := now();
    new.updated_at := now();
    if new.status <> 'submitted' then raise exception 'invalid_submission: a new bid starts submitted'; end if;
  end if;
  select * into ch from public.challenges c where c.id = new.challenge_id;
  if not found or ch.status <> 'open' or ch.deadline <= now() then
    raise exception 'challenge_not_open: this challenge no longer takes bids';
  end if;
  if ch.owner_id = new.seller_id then raise exception 'own_challenge: you cannot bid on your own challenge'; end if;
  if new.price_usd > ch.cap_usd then raise exception 'over_budget: price is above the cap per review'; end if;
  perform public.validate_specialist_spec(new.spec, ch.allowed_fields);
  return new;
end $$;
create trigger submissions_guard_trg before insert or update on public.submissions
  for each row execute function public.submissions_guard();

revoke execute on function public.challenges_guard() from public, anon, authenticated;
revoke execute on function public.submissions_guard() from public, anon, authenticated;

-- ───────────── sanitized public aggregates (counts only)
create or replace function public.challenge_bid_counts() returns table (challenge_id uuid, bids integer)
language sql stable security definer set search_path = public as $$
  select s.challenge_id, count(*)::int
  from public.submissions s join public.challenges c on c.id = s.challenge_id
  where c.status in ('open', 'closed') and s.status = 'submitted'
  group by s.challenge_id
$$;
revoke execute on function public.challenge_bid_counts() from public;
grant execute on function public.challenge_bid_counts() to anon, authenticated, service_role;

create or replace function public.observatory_stats() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'open', count(*) filter (where c.status = 'open'),
    'closed_with_winner', count(*) filter (where c.status = 'closed' and c.winner_submission_id is not null),
    'closed_no_winner', count(*) filter (where c.status = 'closed' and c.winner_submission_id is null),
    'buyers', count(distinct c.owner_id),
    'bids', (select count(*) from public.submissions s join public.challenges c2 on c2.id = s.challenge_id
             where s.status = 'submitted' and c2.status in ('open', 'closed')),
    'sellers', (select count(distinct s.seller_id) from public.submissions s join public.challenges c2 on c2.id = s.challenge_id
                where s.status = 'submitted' and c2.status in ('open', 'closed')),
    'reported_cases', coalesce(sum(c.result_cases) filter (where c.status = 'closed'), 0),
    'reported_fixes', coalesce(sum(c.result_fixes) filter (where c.status = 'closed'), 0),
    'reported_regressions', coalesce(sum(c.result_regressions) filter (where c.status = 'closed'), 0),
    'reported_excluded', coalesce(sum(c.result_excluded) filter (where c.status = 'closed'), 0),
    'by_market', coalesce((
      select jsonb_agg(jsonb_build_object('market', m.market_key, 'open', m.open, 'closed', m.closed) order by m.market_key)
      from (
        select market_key,
               count(*) filter (where status = 'open') as open,
               count(*) filter (where status = 'closed') as closed
        from public.challenges where status in ('open', 'closed') group by market_key
      ) m), '[]'::jsonb)
  )
  from public.challenges c where c.status in ('open', 'closed')
$$;
revoke execute on function public.observatory_stats() from public;
grant execute on function public.observatory_stats() to anon, authenticated, service_role;

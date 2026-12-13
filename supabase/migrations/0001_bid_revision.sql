-- A fresh, opaque comparison token changes with every bid insert, edit or withdrawal.
-- An update to the challenge row serializes these writes with a concurrent close.
alter table public.challenges add column if not exists bid_revision uuid not null default gen_random_uuid();

create or replace function public.revise_bid_book() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  update public.challenges
    set bid_revision = gen_random_uuid()
    where id = new.challenge_id and status = 'open' and deadline > clock_timestamp();
  if not found then
    raise exception 'challenge_not_open: refresh the listing';
  end if;
  return new;
end $$;
revoke execute on function public.revise_bid_book() from public, anon, authenticated;

create or replace function public.protect_comparison_token() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  if new.id <> old.id or
     (new.bid_revision is distinct from old.bid_revision and pg_trigger_depth() = 1) then
    raise exception 'invalid_challenge: comparison identity is managed by the database';
  end if;
  return new;
end $$;
revoke execute on function public.protect_comparison_token() from public, anon, authenticated;

create or replace trigger protect_comparison_token_trg before update on public.challenges
  for each row execute function public.protect_comparison_token();
create or replace trigger revise_bid_book_trg after insert or update on public.submissions
  for each row execute function public.revise_bid_book();

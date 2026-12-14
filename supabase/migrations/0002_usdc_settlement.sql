CREATE TABLE public.payout_wallets (
  submission_id uuid PRIMARY KEY REFERENCES public.submissions(id),
  seller_id uuid NOT NULL REFERENCES public.profiles(id),
  address text NOT NULL CHECK (address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payout_wallets_seller_id_idx ON public.payout_wallets (seller_id);
REVOKE ALL ON public.payout_wallets FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.payout_wallets TO authenticated;
GRANT ALL ON public.payout_wallets TO service_role;
ALTER TABLE public.payout_wallets ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Seller and selecting buyer read a payout wallet" ON public.payout_wallets
FOR SELECT TO authenticated
USING (
  seller_id = (SELECT auth.uid())
  OR submission_id IN (
    SELECT c.winner_submission_id FROM public.challenges c
    WHERE c.owner_id = (SELECT auth.uid()) AND c.winner_submission_id IS NOT NULL
  )
);
COMMENT ON TABLE public.payout_wallets IS 'Seller-chosen Solana recipient per bid. Written only by the server after address validation; locked once set.';

CREATE FUNCTION public.payout_wallets_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public' AS $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'payout_locked: a payout wallet cannot be changed once set';
  end if;
  if not exists (
    select 1 from public.submissions s
    where s.id = new.submission_id and s.seller_id = new.seller_id and s.status = 'submitted'
  ) then
    raise exception 'invalid_payout: the wallet must belong to a live bid of this seller';
  end if;
  new.created_at := now();
  return new;
end $$;
REVOKE EXECUTE ON FUNCTION public.payout_wallets_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER payout_wallets_guard BEFORE INSERT OR UPDATE ON public.payout_wallets
FOR EACH ROW EXECUTE FUNCTION public.payout_wallets_guard();

CREATE TABLE public.settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge_id uuid NOT NULL REFERENCES public.challenges(id),
  submission_id uuid NOT NULL REFERENCES public.submissions(id),
  buyer_id uuid NOT NULL REFERENCES public.profiles(id),
  seller_id uuid NOT NULL REFERENCES public.profiles(id),
  network text NOT NULL CHECK (network IN ('devnet', 'mainnet')),
  mint text NOT NULL,
  amount_base bigint NOT NULL CHECK (amount_base > 0),
  payee text NOT NULL,
  reference text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'awaiting' CHECK (status IN ('awaiting', 'submitted', 'paid')),
  payer text,
  attempt_id uuid,
  attempt_blockhash text,
  attempt_last_valid_height bigint,
  signature text UNIQUE,
  rejected_signature text,
  slot bigint,
  block_time timestamptz,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  verified_at timestamptz,
  CONSTRAINT settlements_one_per_winner_network UNIQUE (submission_id, network),
  CONSTRAINT settlements_parties_differ CHECK (buyer_id <> seller_id),
  CONSTRAINT settlements_signature_state CHECK ((status = 'awaiting') = (signature IS NULL)),
  CONSTRAINT settlements_paid_is_verified CHECK (status <> 'paid' OR (verified_at IS NOT NULL AND slot IS NOT NULL AND payer IS NOT NULL)),
  CONSTRAINT settlements_native_usdc CHECK (
    (network = 'devnet' AND mint = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU')
    OR (network = 'mainnet' AND mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
  )
);
CREATE INDEX settlements_challenge_id_idx ON public.settlements (challenge_id);
CREATE INDEX settlements_buyer_id_idx ON public.settlements (buyer_id, created_at DESC);
CREATE INDEX settlements_seller_id_idx ON public.settlements (seller_id, created_at DESC);
REVOKE ALL ON public.settlements FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, challenge_id, submission_id, buyer_id, seller_id, network, mint, amount_base, payee, reference, status, payer,
  attempt_last_valid_height, signature, rejected_signature, slot, block_time, note, created_at, updated_at, submitted_at, verified_at)
  ON public.settlements TO authenticated;
GRANT ALL ON public.settlements TO service_role;
ALTER TABLE public.settlements ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Buyer and winning seller read a settlement" ON public.settlements
FOR SELECT TO authenticated
USING (buyer_id = (SELECT auth.uid()) OR seller_id = (SELECT auth.uid()));
COMMENT ON TABLE public.settlements IS 'One USDC payment record per winning bid and Solana network. Written only by the server; paid only after on-chain verification.';

CREATE FUNCTION public.settlements_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public' AS $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'paid' then raise exception 'settlement_final: a verified receipt cannot be removed'; end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'awaiting' or new.signature is not null or new.verified_at is not null then
      raise exception 'invalid_settlement: a settlement starts unpaid';
    end if;
    if not exists (
      select 1
      from public.challenges c
      join public.submissions s on s.id = c.winner_submission_id
      join public.payout_wallets w on w.submission_id = s.id
      where c.id = new.challenge_id
        and c.status in ('closed', 'archived')
        and c.winner_submission_id = new.submission_id
        and c.owner_id = new.buyer_id
        and s.seller_id = new.seller_id
        and w.address = new.payee
        and (round(s.price_usd, 2) * 1000000)::bigint = new.amount_base
    ) then
      raise exception 'invalid_settlement: not the recorded winner, price or payout wallet';
    end if;
    new.created_at := now();
    new.updated_at := now();
    return new;
  end if;
  if old.status = 'paid' then
    raise exception 'settlement_final: a verified receipt cannot change';
  end if;
  if new.id <> old.id or new.challenge_id <> old.challenge_id or new.submission_id <> old.submission_id
     or new.buyer_id <> old.buyer_id or new.seller_id <> old.seller_id or new.network <> old.network
     or new.mint <> old.mint or new.amount_base <> old.amount_base or new.payee <> old.payee
     or new.reference <> old.reference or new.created_at <> old.created_at then
    raise exception 'invalid_settlement: the bound terms of a settlement cannot change';
  end if;
  new.updated_at := now();
  return new;
end $$;
REVOKE EXECUTE ON FUNCTION public.settlements_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER settlements_guard BEFORE INSERT OR UPDATE OR DELETE ON public.settlements
FOR EACH ROW EXECUTE FUNCTION public.settlements_guard();

CREATE FUNCTION public.settlement_archive_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public' AS $$
begin
  if new.status = 'archived' and old.status <> 'archived' and exists (
    select 1 from public.settlements t where t.challenge_id = new.id and t.status = 'submitted'
  ) then
    raise exception 'settlement_pending: a payment is still being confirmed, recheck it before archiving';
  end if;
  return new;
end $$;
REVOKE EXECUTE ON FUNCTION public.settlement_archive_guard() FROM PUBLIC, anon;
CREATE TRIGGER settlement_archive_guard BEFORE UPDATE OF status ON public.challenges
FOR EACH ROW EXECUTE FUNCTION public.settlement_archive_guard();

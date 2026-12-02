-- 1) Razorpay payment links sent straight from the app (razorpay Edge Function)
--    and settled automatically by Razorpay's webhook (razorpay-webhook Edge Function).
ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS payment_link_id text,
  ADD COLUMN IF NOT EXISTS payment_link_url text,
  ADD COLUMN IF NOT EXISTS payment_link_status text,
  ADD COLUMN IF NOT EXISTS payment_link_amount numeric,
  ADD COLUMN IF NOT EXISTS payment_link_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS razorpay_payment_id text;

COMMENT ON COLUMN public.tickets.payment_link_id IS 'Razorpay payment link id (plink_…) of the latest link sent for this exchange.';
COMMENT ON COLUMN public.tickets.payment_link_status IS 'Razorpay link status: created, partially_paid, paid, cancelled, expired.';

-- The webhook looks tickets up by link id.
CREATE INDEX IF NOT EXISTS tickets_payment_link_id_idx
  ON public.tickets (payment_link_id)
  WHERE payment_link_id IS NOT NULL;

-- 2) eShipz as a courier for return pickups.
--    return_aggregator / exchange_aggregator may be an enum or a text column with a
--    CHECK constraint depending on how the project was set up; handle both.
DO $$
DECLARE
  col record;
  con record;
BEGIN
  FOR col IN
    SELECT a.attname AS name, t.typname AS type_name, t.typtype AS type_kind, n.nspname AS type_schema
    FROM pg_attribute a
    JOIN pg_type t ON t.oid = a.atttypid
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE a.attrelid = 'public.tickets'::regclass
      AND a.attname IN ('return_aggregator', 'exchange_aggregator')
      AND NOT a.attisdropped
  LOOP
    IF col.type_kind = 'e' THEN
      EXECUTE format('ALTER TYPE %I.%I ADD VALUE IF NOT EXISTS %L', col.type_schema, col.type_name, 'ESHIPZ');
    END IF;
  END LOOP;

  -- Widen any CHECK constraint that lists the allowed aggregators.
  FOR con IN
    SELECT c.conname, pg_get_constraintdef(c.oid) AS def
    FROM pg_constraint c
    WHERE c.conrelid = 'public.tickets'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ~ '(return|exchange)_aggregator'
      AND pg_get_constraintdef(c.oid) !~ 'ESHIPZ'
  LOOP
    EXECUTE format('ALTER TABLE public.tickets DROP CONSTRAINT %I', con.conname);
    EXECUTE format(
      'ALTER TABLE public.tickets ADD CONSTRAINT %I CHECK (%s)',
      con.conname,
      CASE
        WHEN con.def ~ 'return_aggregator'
          THEN 'return_aggregator IS NULL OR return_aggregator::text IN (''SHIPDELIGHT'', ''ITHINK'', ''SHIPROCKET'', ''ESHIPZ'')'
        ELSE 'exchange_aggregator IS NULL OR exchange_aggregator::text IN (''SHIPDELIGHT'', ''ITHINK'', ''SHIPROCKET'', ''ESHIPZ'')'
      END
    );
  END LOOP;
END $$;

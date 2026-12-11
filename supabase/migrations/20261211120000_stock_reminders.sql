-- Restock marks for the Stock page (admins only).
-- One row per "mark for restock" on a Shopify variant (by variant SKU), with an
-- optional note and reminder date. "Restocked" sets done_at; the row stays as
-- history. Stock levels themselves are not stored here: they come from
-- product_catalog.variant_inventory (Shopify "Online store" location).

CREATE TABLE IF NOT EXISTS public.stock_reminders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_sku TEXT NOT NULL CHECK (length(trim(variant_sku)) > 0),
  product_name TEXT NOT NULL,
  variant TEXT,
  note TEXT,
  remind_on DATE,
  created_by UUID REFERENCES public.profiles (id) ON DELETE SET NULL,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at TIMESTAMPTZ,
  done_by_name TEXT
);

-- At most one open mark per variant.
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_reminders_open_sku
  ON public.stock_reminders (variant_sku) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_stock_reminders_created_by ON public.stock_reminders (created_by);

ALTER TABLE public.stock_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stock_reminders FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.stock_reminders TO authenticated;

CREATE POLICY stock_reminders_admin_read ON public.stock_reminders
  FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()));

CREATE POLICY stock_reminders_admin_insert ON public.stock_reminders
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT private.is_admin()) AND created_by = (SELECT auth.uid()));

CREATE POLICY stock_reminders_admin_update ON public.stock_reminders
  FOR UPDATE TO authenticated
  USING ((SELECT private.is_admin()))
  WITH CHECK ((SELECT private.is_admin()));

CREATE POLICY stock_reminders_admin_delete ON public.stock_reminders
  FOR DELETE TO authenticated
  USING ((SELECT private.is_admin()));

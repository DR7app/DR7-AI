-- ============================================================================
-- PAGAMENTO A RATE: addebito su IBAN (15/12/2026, direzione)
-- ============================================================================
-- Un piano di rate si incassa su carta Nexi oppure con addebito diretto SEPA
-- sul conto del cliente (Mod. SDD-01, parte A). iban compilato = piano su
-- conto: il gestionale non addebita carte e non manda link per quelle rate.
-- Si puo' rilanciare.
-- ============================================================================
ALTER TABLE public.booking_rate_piani
  ADD COLUMN IF NOT EXISTS iban              TEXT,
  ADD COLUMN IF NOT EXISTS iban_bic          TEXT,
  ADD COLUMN IF NOT EXISTS iban_titolare     TEXT,
  ADD COLUMN IF NOT EXISTS iban_titolare_cf  TEXT;

NOTIFY pgrst, 'reload schema';

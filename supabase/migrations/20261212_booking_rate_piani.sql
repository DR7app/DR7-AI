-- ============================================================================
-- PAGAMENTO A RATE: il PIANO e il suo mandato (11/12/2026, direzione)
-- ============================================================================
-- Ogni piano di rate ha un numero di pratica (1, 2, 3...), un riferimento del
-- mandato (DR7-MIT-000001) e il contratto "Autorizzazione all'addebito
-- ricorrente su carta" (Mod. MIT-01), compilato in automatico e mandato in
-- firma con DR7 Trust insieme al contratto di noleggio.
-- Le rate (booking_rate) puntano al piano con piano_id.
-- Si puo' rilanciare: tutto e' IF NOT EXISTS.
-- ============================================================================

CREATE SEQUENCE IF NOT EXISTS public.booking_rate_pratica_seq START 1;

CREATE TABLE IF NOT EXISTS public.booking_rate_piani (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id          UUID NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  numero_pratica      BIGINT NOT NULL UNIQUE DEFAULT nextval('public.booking_rate_pratica_seq'),
  riferimento_mandato TEXT GENERATED ALWAYS AS ('DR7-MIT-' || lpad(numero_pratica::text, 6, '0')) STORED,
  frequenza           TEXT NOT NULL,
  giorno              INTEGER,
  giorno2             INTEGER,
  rata_cents          INTEGER NOT NULL CHECK (rata_cents > 0),
  n_rate              INTEGER NOT NULL CHECK (n_rate > 0),
  totale_cents        INTEGER NOT NULL CHECK (totale_cents > 0),
  prima_rata          DATE NOT NULL,
  ultima_rata         DATE NOT NULL,
  contract_id         TEXT,
  carta_etichetta     TEXT,
  stato               TEXT NOT NULL DEFAULT 'attivo' CHECK (stato IN ('attivo', 'annullato')),
  documento_url       TEXT,
  firma_request_id    UUID,
  firma_inviata_at    TIMESTAMPTZ,
  firma_errore        TEXT,
  creato_da           TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER SEQUENCE public.booking_rate_pratica_seq OWNED BY public.booking_rate_piani.numero_pratica;

CREATE INDEX IF NOT EXISTS idx_booking_rate_piani_booking ON public.booking_rate_piani(booking_id);

DROP TRIGGER IF EXISTS trg_booking_rate_piani_touch ON public.booking_rate_piani;
CREATE TRIGGER trg_booking_rate_piani_touch BEFORE UPDATE ON public.booking_rate_piani
  FOR EACH ROW EXECUTE FUNCTION public.booking_rate_touch();

ALTER TABLE public.booking_rate_piani ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS booking_rate_piani_staff ON public.booking_rate_piani;
CREATE POLICY booking_rate_piani_staff ON public.booking_rate_piani
  FOR ALL TO authenticated
  USING (public.dr7_admin_id() IS NOT NULL OR public.dr7_is_direzione())
  WITH CHECK (public.dr7_admin_id() IS NOT NULL OR public.dr7_is_direzione());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.booking_rate_piani TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.booking_rate_pratica_seq TO authenticated;
GRANT ALL ON public.booking_rate_piani TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.booking_rate_pratica_seq TO service_role;

ALTER TABLE public.booking_rate ADD COLUMN IF NOT EXISTS piano_id UUID REFERENCES public.booking_rate_piani(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_booking_rate_piano ON public.booking_rate(piano_id);

-- ============================================================================
-- PAGAMENTO A RATE (11/12/2026, direzione)
--
-- Una riga per rata di una prenotazione. Il giorno della rata la funzione
-- rate-prelievo-cron addebita la carta Nexi salvata (contract_id); se non
-- passa, o se non c'e' carta, manda il link di pagamento e lo rinnova ogni
-- giorno finche' la rata non e' pagata. Pagata = importo pagato della
-- prenotazione aggiornato + fattura della sola rata.
--
-- Regole (ora, validita' link, allarme): Centralina Pro > Pagamento a rate
-- (centralina_pro_config.config.rate, riga 'main').
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.booking_rate (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id          UUID NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  numero              INTEGER NOT NULL,
  scadenza            DATE NOT NULL,
  importo_cents       INTEGER NOT NULL CHECK (importo_cents > 0),
  -- da_pagare | in_lavorazione (addebito carta in corso) | pagata | annullata
  stato               TEXT NOT NULL DEFAULT 'da_pagare'
                      CHECK (stato IN ('da_pagare', 'in_lavorazione', 'pagata', 'annullata')),
  -- Carta Nexi da addebitare (contractId). NULL = solo link.
  contract_id         TEXT,
  carta_tentata_at    TIMESTAMPTZ,
  carta_esito         TEXT,
  link_inviato_at     TIMESTAMPTZ,
  link_url            TEXT,
  link_order_id       TEXT,
  allarme_at          TIMESTAMPTZ,
  pagata_at           TIMESTAMPTZ,
  -- carta | link | manuale
  pagata_con          TEXT,
  nexi_order_id       TEXT,
  in_lavorazione_at   TIMESTAMPTZ,
  creato_da           TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (booking_id, numero)
);

CREATE INDEX IF NOT EXISTS idx_booking_rate_booking ON public.booking_rate(booking_id);
CREATE INDEX IF NOT EXISTS idx_booking_rate_da_pagare ON public.booking_rate(scadenza) WHERE stato IN ('da_pagare', 'in_lavorazione');

CREATE OR REPLACE FUNCTION public.booking_rate_touch()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_booking_rate_touch ON public.booking_rate;
CREATE TRIGGER trg_booking_rate_touch BEFORE UPDATE ON public.booking_rate
  FOR EACH ROW EXECUTE FUNCTION public.booking_rate_touch();

-- Solo lo staff legge e scrive dal gestionale; il cron usa la service role.
ALTER TABLE public.booking_rate ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS booking_rate_staff ON public.booking_rate;
CREATE POLICY booking_rate_staff ON public.booking_rate
  FOR ALL TO authenticated
  USING (public.dr7_admin_id() IS NOT NULL OR public.dr7_is_direzione())
  WITH CHECK (public.dr7_admin_id() IS NOT NULL OR public.dr7_is_direzione());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.booking_rate TO authenticated;
GRANT ALL ON public.booking_rate TO service_role;

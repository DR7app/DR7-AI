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

-- Promemoria del giorno prima ("ti ricordiamo il pagamento tra 24h").
-- ADD COLUMN a parte: chi ha gia' creato la tabella rilancia lo script e basta.
ALTER TABLE public.booking_rate ADD COLUMN IF NOT EXISTS promemoria_inviato_at TIMESTAMPTZ;

-- ── Messaggio "rata non addebitata" (Messaggi di Sistema Pro) ──────────────
-- Ogni giorno in cui l'addebito della rata sulla carta non passa parte
-- prima il link ("Richiesta pagamento"), poi questo WhatsApp.
-- Testo modificabile in Messaggi di Sistema Pro > Pagamenti.
INSERT INTO public.system_messages
  (message_key, label, description, message_body, is_automatic, is_enabled, include_header, send_email,
   target_service_type, recipient_mode, handled_events)
SELECT 'pro_rata_non_addebitata',
       'Rata non addebitata',
       'WhatsApp al cliente quando l''addebito della rata sulla carta non riesce, subito dopo il link di pagamento (Richiesta Pagamento). Parte ogni giorno finche'' la rata non e'' pagata. Token: {customer_name}, {nome}, {numero_rata}, {importo}, {scadenza}, {link}, {booking_ref}',
       E'Gentile {customer_name},\n\nnon è stato possibile completare l''addebito della rata.\n\nPuò effettuare il pagamento tramite il link che le abbiamo appena inviato.\n\nPer le prossime scadenze, la invitiamo a verificare che sulla carta o sul conto siano disponibili fondi sufficienti, così da evitare ritardi nei pagamenti e le eventuali conseguenze previste dal contratto.\n\nGrazie, DR7.',
       false, true, false, false, 'all', 'customer', ARRAY['rata_non_addebitata']::text[]
WHERE NOT EXISTS (SELECT 1 FROM public.system_messages WHERE message_key = 'pro_rata_non_addebitata');

-- ── Messaggio "promemoria rata" (il giorno prima della rata) ───────────────
INSERT INTO public.system_messages
  (message_key, label, description, message_body, is_automatic, is_enabled, include_header, send_email,
   target_service_type, recipient_mode, handled_events)
SELECT 'pro_rata_promemoria',
       'Promemoria Rata (24h prima)',
       'WhatsApp al cliente il giorno prima di ogni rata del pagamento a rate. Token: {nome}, {numero_rata}, {importo}, {scadenza}, {booking_ref}',
       E'Gentile *{nome}*,

       E'Gentile {customer_name},\n\nle ricordiamo che domani è previsto il pagamento della rata.\n\nLa invitiamo a verificare la disponibilità dell''importo sul conto.\n\nGrazie, DR7.',

Cordiali Saluti,
*DR7*',
       false, true, false, false, 'all', 'customer', ARRAY['rata_promemoria']::text[]
WHERE NOT EXISTS (SELECT 1 FROM public.system_messages WHERE message_key = 'pro_rata_promemoria');

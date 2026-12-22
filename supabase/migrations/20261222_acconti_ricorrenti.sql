-- 22/12/2026 (direzione, audio 22/12 19:36): "negli acconti dei dipendenti
-- mettimi la possibilita' di dare un acconto mensile fisso, tipo qualcosa a
-- rate: metto il tot mensile, scelgo i mesi, e ogni mese l'acconto si toglie
-- dallo stipendio e gli arriva il messaggio. Ogni settimana, ogni due
-- settimane, ogni mese, ogni anno. E anche la possibilita' di tokenizzare la
-- carta, che gli tolgo direttamente dalla carta: come un acquisto di auto a
-- rate, ma un telefono o qualsiasi altra cosa".
--
-- Un PIANO per dipendente (Acconti > Acconti ricorrenti). A ogni scadenza il
-- cron acconti-ricorrenti-cron:
--  - "Trattenuta in busta paga": crea l'acconto in acconti_giornalieri, quindi
--    viene scalato dalla busta paga come ogni acconto;
--  - "Addebito sulla carta": addebita la carta Nexi salvata (MIT), una volta
--    al giorno finche' passa; esito sconosciuto = piano in pausa + allarme.
-- Ogni rata e' una riga di acconti_ricorrenti_rate (UNIQUE piano+numero: una
-- rata non si crea mai due volte). Messaggio al dipendente: Messaggi di
-- Sistema Pro > pro_acconto_ricorrente / pro_acconto_ricorrente_carta.
--
-- Si puo' rieseguire. Visibilita': come la cassa degli acconti, solo chi vede
-- tutti gli acconti (dr7_can_see_all_acconti); il dipendente vede i suoi.

CREATE TABLE IF NOT EXISTS public.acconti_ricorrenti (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operatore_id      UUID NOT NULL,            -- admins.id, come acconti_giornalieri
  operatore_nome    TEXT,
  importo_cents     INTEGER NOT NULL CHECK (importo_cents > 0),
  frequenza         TEXT NOT NULL CHECK (frequenza IN ('settimanale', 'bisettimanale', 'mensile', 'annuale')),
  data_inizio       DATE NOT NULL,
  numero_rate       INTEGER NOT NULL CHECK (numero_rate BETWEEN 1 AND 520),
  rate_fatte        INTEGER NOT NULL DEFAULT 0,
  prossima_data     DATE,
  causale           TEXT NOT NULL,
  metodo            TEXT NOT NULL CHECK (metodo IN ('busta_paga', 'carta')),
  cliente_id        UUID,                      -- scheda cliente da cui viene la carta
  contract_id       TEXT,                      -- carta Nexi tokenizzata
  carta_label       TEXT,
  stato             TEXT NOT NULL DEFAULT 'attivo' CHECK (stato IN ('attivo', 'in_pausa', 'concluso', 'annullato')),
  ultimo_esito      TEXT,
  ultimo_tentativo  DATE,
  in_lavorazione_at TIMESTAMPTZ,
  creato_da         UUID,
  creato_il         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT acconti_ricorrenti_carta CHECK (metodo <> 'carta' OR contract_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_acconti_ricorrenti_scadenza ON public.acconti_ricorrenti (stato, prossima_data);

CREATE TABLE IF NOT EXISTS public.acconti_ricorrenti_rate (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  piano_id      UUID NOT NULL REFERENCES public.acconti_ricorrenti(id) ON DELETE CASCADE,
  numero        INTEGER NOT NULL,
  data          DATE NOT NULL,
  importo_cents INTEGER NOT NULL,
  esito         TEXT NOT NULL CHECK (esito IN ('trattenuta', 'addebitata')),
  acconto_id    UUID,
  order_id      TEXT,
  creato_il     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (piano_id, numero)
);

ALTER TABLE public.acconti_ricorrenti ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.acconti_ricorrenti_rate ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "acconti_ricorrenti leggi" ON public.acconti_ricorrenti;
CREATE POLICY "acconti_ricorrenti leggi" ON public.acconti_ricorrenti
  FOR SELECT TO authenticated
  USING (public.dr7_can_see_all_acconti() OR operatore_id = public.dr7_admin_id());
DROP POLICY IF EXISTS "acconti_ricorrenti scrive" ON public.acconti_ricorrenti;
CREATE POLICY "acconti_ricorrenti scrive" ON public.acconti_ricorrenti
  FOR ALL TO authenticated
  USING (public.dr7_can_see_all_acconti())
  WITH CHECK (public.dr7_can_see_all_acconti());

DROP POLICY IF EXISTS "acconti_ricorrenti_rate leggi" ON public.acconti_ricorrenti_rate;
CREATE POLICY "acconti_ricorrenti_rate leggi" ON public.acconti_ricorrenti_rate
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.acconti_ricorrenti p
                  WHERE p.id = piano_id
                    AND (public.dr7_can_see_all_acconti() OR p.operatore_id = public.dr7_admin_id())));
-- Le rate le scrive solo il cron (service_role).

-- Testi dei messaggi al dipendente, modificabili in Messaggi di Sistema Pro.
INSERT INTO public.system_messages (message_key, label, description, message_body, is_enabled, is_automatic)
VALUES
  ('pro_acconto_ricorrente', 'Acconto Ricorrente (busta paga)',
   'Al dipendente quando una rata del suo acconto ricorrente viene scalata dallo stipendio (var: {nome}, {importo}, {rata}, {totale_rate}, {causale}, {restano})',
   E'Ciao {nome}, ti abbiamo registrato la rata {rata}/{totale_rate} di {causale}: {importo} euro, che verranno scalati dalla tua busta paga.\n\nRate rimanenti: {restano}.\n\nDR7',
   true, true),
  ('pro_acconto_ricorrente_carta', 'Acconto Ricorrente (carta)',
   'Al dipendente quando una rata del suo acconto ricorrente viene addebitata sulla carta (var: {nome}, {importo}, {rata}, {totale_rate}, {causale}, {restano})',
   E'Ciao {nome}, abbiamo addebitato sulla tua carta la rata {rata}/{totale_rate} di {causale}: {importo} euro.\n\nRate rimanenti: {restano}.\n\nDR7',
   true, true)
ON CONFLICT (message_key) DO NOTHING;

NOTIFY pgrst, 'reload schema';

SELECT CASE WHEN to_regclass('public.acconti_ricorrenti') IS NOT NULL
             AND to_regclass('public.acconti_ricorrenti_rate') IS NOT NULL
            THEN 'ok' ELSE 'controlla' END AS esito;

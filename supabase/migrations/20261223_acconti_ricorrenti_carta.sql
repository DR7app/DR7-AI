-- 22/12/2026 (direzione, audio 22/12 22:50): "non deve bloccarsi perche' non
-- c'e' la carta registrata. Funziona identico all'acquisto della macchina:
-- prima il contratto da firmare con l'autorizzazione, firmato il contratto
-- gli arriva il link per certificare la carta e da li' si scontano i soldi.
-- Se ce l'ha gia' salvata, va in automatico. La carta si puo' modificare".
--
-- Acconto ricorrente con ADDEBITO SULLA CARTA:
--   in_attesa (firma)  -> autorizzazione all'addebito (Mod. SDD-01) in firma
--   firmato, senza carta -> link Nexi di verifica carta (0 euro, tokenizza)
--   carta registrata   -> attivo: il cron addebita le rate.
-- Va eseguita DOPO 20261222_acconti_ricorrenti.sql. Si puo' rieseguire.

ALTER TABLE public.acconti_ricorrenti DROP CONSTRAINT IF EXISTS acconti_ricorrenti_carta;
ALTER TABLE public.acconti_ricorrenti DROP CONSTRAINT IF EXISTS acconti_ricorrenti_stato_check;
ALTER TABLE public.acconti_ricorrenti ADD CONSTRAINT acconti_ricorrenti_stato_check
  CHECK (stato IN ('in_attesa', 'attivo', 'in_pausa', 'concluso', 'annullato'));
-- Una carta senza scheda cliente non si puo' mandare in firma ne' registrare.
ALTER TABLE public.acconti_ricorrenti DROP CONSTRAINT IF EXISTS acconti_ricorrenti_carta_cliente;
ALTER TABLE public.acconti_ricorrenti ADD CONSTRAINT acconti_ricorrenti_carta_cliente
  CHECK (metodo <> 'carta' OR cliente_id IS NOT NULL OR contract_id IS NOT NULL);

ALTER TABLE public.acconti_ricorrenti ADD COLUMN IF NOT EXISTS riferimento TEXT;
ALTER TABLE public.acconti_ricorrenti ADD COLUMN IF NOT EXISTS documento_url TEXT;
ALTER TABLE public.acconti_ricorrenti ADD COLUMN IF NOT EXISTS firma_request_id UUID;
ALTER TABLE public.acconti_ricorrenti ADD COLUMN IF NOT EXISTS firma_inviata_at TIMESTAMPTZ;
ALTER TABLE public.acconti_ricorrenti ADD COLUMN IF NOT EXISTS firmato_il TIMESTAMPTZ;
ALTER TABLE public.acconti_ricorrenti ADD COLUMN IF NOT EXISTS link_carta TEXT;
ALTER TABLE public.acconti_ricorrenti ADD COLUMN IF NOT EXISTS link_carta_inviato_at TIMESTAMPTZ;
ALTER TABLE public.acconti_ricorrenti ADD COLUMN IF NOT EXISTS errore_avvio TEXT;

-- Messaggio col link della carta al dipendente.
INSERT INTO public.system_messages (message_key, label, description, message_body, is_enabled, is_automatic)
VALUES
  ('pro_acconto_ricorrente_link_carta', 'Acconto Ricorrente (registra la carta)',
   'Al dipendente dopo la firma dell''autorizzazione: link per registrare la carta su cui addebitare le rate (var: {nome}, {causale}, {importo}, {totale_rate}, {link})',
   E'Ciao {nome}, grazie per aver firmato l''autorizzazione per {causale} ({totale_rate} rate da {importo} euro).\n\nRegistra qui la carta su cui addebitare le rate (nessun addebito adesso):\n{link}\n\nDR7',
   true, true)
ON CONFLICT (message_key) DO NOTHING;

NOTIFY pgrst, 'reload schema';

SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns
                          WHERE table_name = 'acconti_ricorrenti' AND column_name = 'firma_request_id')
            THEN 'ok' ELSE 'controlla' END AS esito;

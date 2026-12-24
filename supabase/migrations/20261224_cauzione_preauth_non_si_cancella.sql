-- 24/12/2026: cancellando la prenotazione GLE di Simone Dessi' la sua cauzione
-- (pre-autorizzazione Nexi da 2000 ancora bloccata) e' sparita dal gestionale,
-- mentre i soldi restano bloccati sulla carta del cliente.
--
-- 1) Da ora una cauzione con una pre-autorizzazione Nexi NON si cancella mai
--    quando si annulla/cancella la prenotazione: resta nel tab Cauzioni con una
--    nota, cosi' si puo' sbloccare o spostare su un'altra prenotazione.
-- 2) Ripara Dessi': la pre-autorizzazione della GLE passa alla cauzione della
--    Maserati Levante (stesso importo, 2000).

CREATE OR REPLACE FUNCTION delete_cauzione_on_booking_cancel()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  old_status TEXT;
  new_status TEXT;
BEGIN
  old_status := LOWER(COALESCE(OLD.status, ''));
  new_status := LOWER(COALESCE(NEW.status, ''));
  IF new_status NOT IN ('cancelled', 'annullata') THEN RETURN NEW; END IF;
  IF old_status IN ('cancelled', 'annullata') THEN RETURN NEW; END IF;

  -- Pre-autorizzazione Nexi: la riga resta, con una nota.
  UPDATE cauzioni
     SET note = trim(both ' ' from coalesce(note, '') || ' | Prenotazione annullata il '
               || to_char(now() AT TIME ZONE 'Europe/Rome', 'DD/MM/YYYY HH24:MI')
               || ': pre-autorizzazione ancora da sbloccare o spostare'),
         updated_at = now()
   WHERE riferimento_contratto_id = NEW.id
     AND (nexi_operation_id IS NOT NULL OR nexi_order_id IS NOT NULL)
     AND COALESCE(stato, '') NOT IN ('Restituita', 'Incassata', 'Sbloccata');

  DELETE FROM cauzioni
   WHERE riferimento_contratto_id = NEW.id
     AND COALESCE(stato, '') NOT IN ('Restituita', 'Incassata', 'Sbloccata')
     AND data_incasso IS NULL
     AND nexi_operation_id IS NULL
     AND nexi_order_id IS NULL;

  RETURN NEW;
END;
$$;

-- Riparazione Dessi': cauzione Maserati 87f58755 <- pre-auth GLE (Cf80794c5mxxflzn8)
UPDATE public.cauzioni
   SET metodo = 'preautorizzazione',
       nexi_order_id = 'Cf80794c5mxxflzn8',
       nexi_contract_id = 'Cf80794c5mxxflzn8',
       nexi_operation_id = '434954909415363559',
       nexi_transaction_id = '434954909415363559',
       note = 'Preautorizzazione completata (fondi bloccati) il 21/12/2026 - OpId: 434954909415363559 - Auth: O49539 - Importo: €2000.00 - Spostata dalla GLE 63 (prenotazione cancellata il 24/12) alla Maserati Levante',
       updated_at = now()
 WHERE id = '87f58755-3162-4191-ad31-d3091a3e1404';

UPDATE public.nexi_transactions
   SET metadata = jsonb_set(metadata, '{cauzione_id}', '"87f58755-3162-4191-ad31-d3091a3e1404"')
 WHERE order_id IN ('Cf80794c5mxxflzn8', 'Cf80794c5mxxf2gg4');

SELECT c.importo, c.metodo, c.stato, c.nexi_operation_id, b.vehicle_name
  FROM public.cauzioni c JOIN public.bookings b ON b.id = c.riferimento_contratto_id
 WHERE c.id = '87f58755-3162-4191-ad31-d3091a3e1404';

-- 26/12/2026 (direzione): "tutto quello che facciamo, anche l'eliminazione, e
-- poter ripristinare noi". Ogni riga eliminata dalle tabelle di lavoro del
-- gestionale finisce nel cestino (elementi_eliminati) con chi l'ha eliminata;
-- se l'ha eliminata un operatore compare anche nel suo storico attivita' con
-- il pulsante Ripristina. Lo fa il database, qualunque schermata elimini.
-- Clienti esclusi: li salva gia' manage-customer (tipo 'cliente').
-- Esclusi di proposito: segreti, log tecnici, code di invio e le timbrature
-- (la modifica di una giornata cancella e riscrive tutte le sue righe).

ALTER TABLE public.elementi_eliminati ALTER COLUMN entity_id TYPE text USING entity_id::text;
ALTER TABLE public.elementi_eliminati ALTER COLUMN entity_id DROP NOT NULL;
ALTER TABLE public.elementi_eliminati ADD COLUMN IF NOT EXISTS gruppo bigint;
CREATE INDEX IF NOT EXISTS elementi_eliminati_quando_idx ON public.elementi_eliminati (eliminato_il DESC);
CREATE INDEX IF NOT EXISTS elementi_eliminati_gruppo_idx ON public.elementi_eliminati (gruppo);

CREATE OR REPLACE FUNCTION public.dr7_cestino_salva()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r        jsonb := to_jsonb(OLD);
  v_email  text;
  v_etich  text;
  v_id     uuid;
  v_admin  record;
BEGIN
  BEGIN
    v_email := nullif(current_setting('request.jwt.claims', true)::jsonb->>'email', '');
  EXCEPTION WHEN others THEN v_email := NULL;
  END;
  v_etich := left(coalesce(
    nullif(r->>'customer_name',''), nullif(r->>'numero_fattura',''), nullif(r->>'invoice_number',''),
    nullif(r->>'contract_number',''), nullif(r->>'nome',''), nullif(r->>'name',''),
    nullif(r->>'titolo',''), nullif(r->>'title',''), nullif(r->>'label',''),
    nullif(r->>'vehicle_name',''), nullif(r->>'descrizione',''), nullif(r->>'description',''),
    nullif(r->>'code',''), r->>'id'), 200);

  BEGIN
    INSERT INTO public.elementi_eliminati (tipo, entity_id, etichetta, dati, eliminato_da, gruppo)
    VALUES (TG_TABLE_NAME, r->>'id', v_etich, r, v_email, txid_current())
    RETURNING id INTO v_id;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'cestino %: %', TG_TABLE_NAME, SQLERRM;
    RETURN OLD;
  END;

  BEGIN
    SELECT id, email, nome INTO v_admin FROM public.admins WHERE user_id = auth.uid() LIMIT 1;
    IF v_admin.id IS NOT NULL THEN
      INSERT INTO public.admin_activity_log (admin_id, admin_email, admin_name, action, entity_type, entity_id, details)
      VALUES (v_admin.id, v_admin.email, v_admin.nome, 'edit_booking', TG_TABLE_NAME, r->>'id',
              jsonb_build_object('_subaction', 'eliminazione', 'tabella', TG_TABLE_NAME,
                                 'etichetta', v_etich, 'cestino_id', v_id));
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'storico eliminazione %: %', TG_TABLE_NAME, SQLERRM;
  END;

  RETURN OLD;
END;
$$;

DO $$
DECLARE
  t text;
  tabelle text[] := ARRAY[
    'bookings','fatture','contracts','cauzioni','preventivi','noleggio_preventivi','noleggio_catalog',
    'noleggio_tour_departures','fornitore_documents','fornitore_categorie','fornitori',
    'system_messages','system_message_variables','report_spese','straordinari_decisioni',
    'vehicle_maintenance_log','operatori_orari','investitori','investitori_versamenti','acconti_giornalieri',
    'acconti_ricorrenti','inv_articoli','customer_documents','car_wash_services','movimenti_aerei',
    'wallet_crediti_vincolati','ticket_recipients','tickets','prevendite','prevendite_clienti','promozioni',
    'signature_requests','immondizia_calendario','booking_rate_piani','report_overrides',
    'dr7_club_rettifiche_spesa','discount_codes','vehicles','admins','operatori_persone'];
BEGIN
  FOREACH t IN ARRAY tabelle LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS trg_cestino ON public.%I', t);
      EXECUTE format('CREATE TRIGGER trg_cestino AFTER DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.dr7_cestino_salva()', t);
    END IF;
  END LOOP;
END $$;

SELECT count(*) AS tabelle_protette
  FROM pg_trigger WHERE tgname = 'trg_cestino';

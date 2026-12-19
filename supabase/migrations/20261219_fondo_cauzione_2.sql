-- 19/12/2026 (direzione), seconda parte del fondo cauzione.
-- Caso della direzione: 5000 versati con la Macan, il cliente prende anche il
-- GLE (cauzione 2000) e lo riconsegna oggi. Atteso: il 29/12 si sbloccano
-- 3000; i 2000 del GLE restano fino alla scadenza del GLE (riconsegna di oggi
-- + 14 giorni lavorativi), non tornano col resto.
--
-- Due correzioni alla prima parte (20261219_fondo_cauzione.sql):
--  1. Un noleggio riconsegnato tiene impegnata la sua parte di cauzione fino
--     alla sua scadenza (multe, danni), non solo finche' e' aperto.
--  2. Una cauzione puo' coprire due auto nello stesso momento se l'importo
--     basta per entrambe (5000 = 3000 Macan + 2000 GLE). Prima una cauzione
--     che copriva un noleggio sovrapposto era esclusa del tutto.
--
-- Va eseguita DOPO 20261219_fondo_cauzione.sql. Si puo' rieseguire.

BEGIN;

-- Scadenza di una cauzione da una data di riconsegna (stessa regola del
-- trigger auto_calculate_scadenza_cauzione, config di Centralina Pro).
CREATE OR REPLACE FUNCTION public.dr7_cauzione_scadenza_da(p_riconsegna DATE)
RETURNS DATE
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_giorni INTEGER;
  v_mod    TEXT;
BEGIN
  IF p_riconsegna IS NULL THEN RETURN NULL; END IF;
  SELECT COALESCE(giorni_restituzione_default, 14), COALESCE(modalita_calcolo, 'lavorativi')
    INTO v_giorni, v_mod FROM public.cauzioni_config WHERE id = 'main';
  IF v_giorni IS NULL OR v_giorni < 1 THEN v_giorni := 14; END IF;
  IF v_mod = 'calendario' THEN
    RETURN p_riconsegna + v_giorni;
  END IF;
  RETURN public.dr7_scadenza_lavorativi(p_riconsegna, v_giorni);
END;
$$;

-- Il noleggio impegna ancora la cauzione? Aperto, oppure riconsegnato e non
-- ancora oltre la sua scadenza. Annullato = mai.
CREATE OR REPLACE FUNCTION public.dr7_noleggio_impegna_cauzione(p_status TEXT, p_dropoff TIMESTAMPTZ)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN lower(coalesce(p_status, '')) IN ('cancelled', 'annullata', 'rejected', 'rifiutata') THEN FALSE
    WHEN lower(coalesce(p_status, '')) IN ('completed', 'completata') THEN
      p_dropoff IS NOT NULL
      AND public.dr7_cauzione_scadenza_da((p_dropoff AT TIME ZONE 'Europe/Rome')::date) >= (now() AT TIME ZONE 'Europe/Rome')::date
    ELSE TRUE
  END;
$$;

-- Quanto della cauzione k serve al noleggio p.
CREATE OR REPLACE FUNCTION public.dr7_cauzione_quota(p_cauzione_id UUID, p_booking_id UUID)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN k.riferimento_contratto_id = p_booking_id THEN
      CASE
        WHEN k.trattenuta_da IS NOT NULL THEN 0                         -- parte a fondo: serve ai noleggi coperti
        WHEN cardinality(coalesce(k.integra_cauzioni, '{}')) > 0 THEN k.importo  -- integrazione: tutta per il suo noleggio
        ELSE least(k.importo, coalesce(nullif(public.dr7_cauzione_richiesta(p_booking_id), 0), k.importo))
      END
    WHEN jsonb_typeof(k.quote_coperte -> p_booking_id::text) = 'number' THEN
      least(k.importo, (k.quote_coperte ->> p_booking_id::text)::numeric)
    WHEN p_booking_id = ANY (k.prenotazioni_coperte) THEN
      least(k.importo, coalesce(public.dr7_cauzione_richiesta(p_booking_id), 0))
    ELSE 0
  END
  FROM public.cauzioni k WHERE k.id = p_cauzione_id;
$$;

-- Quanto della cauzione k e' libero per il noleggio p: l'importo meno le
-- quote dei noleggi che si sovrappongono a p e la impegnano ancora.
CREATE OR REPLACE FUNCTION public.dr7_cauzione_libera_per(p_cauzione_id UUID, p_booking_id UUID)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT greatest(0, k.importo - coalesce((
    SELECT sum(public.dr7_cauzione_quota(k.id, o.id))
      FROM public.bookings o, public.bookings b
     WHERE b.id = p_booking_id
       AND o.id <> p_booking_id
       AND (o.id = k.riferimento_contratto_id OR o.id = ANY (k.prenotazioni_coperte))
       AND public.dr7_noleggio_impegna_cauzione(o.status, o.dropoff_date)
       AND o.pickup_date IS NOT NULL AND o.dropoff_date IS NOT NULL
       AND b.pickup_date IS NOT NULL AND b.dropoff_date IS NOT NULL
       AND o.pickup_date < b.dropoff_date AND b.pickup_date < o.dropoff_date
  ), 0))
  FROM public.cauzioni k WHERE k.id = p_cauzione_id;
$$;

-- ── Applica il fondo (sostituisce la prima versione) ────────────────────────
CREATE OR REPLACE FUNCTION public.dr7_cauzione_fondo_applica(p_booking_id UUID, p_cliente_id UUID DEFAULT NULL)
RETURNS NUMERIC
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  b          RECORD;
  v_cliente  UUID := p_cliente_id;
  v_txt      TEXT;
  v_richiesta NUMERIC;
  v_resto    NUMERIC;
  v_fondo    NUMERIC := 0;
  v_quota    NUMERIC;
  r_propria  RECORD;
  c          RECORD;
  v_usate    UUID[] := '{}';
BEGIN
  IF p_booking_id IS NULL THEN RETURN 0; END IF;
  SELECT id, user_id, status, pickup_date, dropoff_date, booking_details
    INTO b FROM public.bookings WHERE id = p_booking_id;
  IF NOT FOUND THEN RETURN 0; END IF;

  SELECT * INTO r_propria FROM public.cauzioni
   WHERE riferimento_contratto_id = p_booking_id AND trattenuta_da IS NULL
   ORDER BY created_at ASC LIMIT 1;

  IF r_propria.id IS NOT NULL
     AND cardinality(coalesce(r_propria.integra_cauzioni, '{}')) = 0
     AND public.dr7_cauzione_versata(r_propria.stato, r_propria.metodo, r_propria.nexi_transaction_id, r_propria.data_incasso) THEN
    RETURN 0;
  END IF;

  UPDATE public.cauzioni
     SET prenotazioni_coperte = array_remove(prenotazioni_coperte, p_booking_id),
         quote_coperte = quote_coperte - p_booking_id::text,
         updated_at = now()
   WHERE p_booking_id = ANY (prenotazioni_coperte) OR quote_coperte ? p_booking_id::text;

  UPDATE public.cauzioni k
     SET data_restituzione_veicolo = (ob.dropoff_date AT TIME ZONE 'Europe/Rome')::date,
         updated_at = now()
    FROM public.bookings ob
   WHERE ob.id = k.riferimento_contratto_id
     AND k.trattenuta_da IS NOT NULL
     AND k.stato NOT IN ('Restituita', 'Sbloccata', 'Danno')
     AND ob.dropoff_date IS NOT NULL
     AND k.data_restituzione_veicolo > (ob.dropoff_date AT TIME ZONE 'Europe/Rome')::date
     AND NOT EXISTS (SELECT 1 FROM public.bookings x
                      WHERE x.id = ANY (k.prenotazioni_coperte)
                        AND public.dr7_noleggio_impegna_cauzione(x.status, x.dropoff_date));

  IF NOT public.dr7_noleggio_impegna_cauzione(b.status, b.dropoff_date) THEN RETURN 0; END IF;
  v_richiesta := coalesce(public.dr7_cauzione_richiesta(p_booking_id), 0);
  IF v_richiesta <= 0 THEN RETURN 0; END IF;

  -- Cliente: MAI per email o telefono (caso Stara 05/10/2026).
  IF v_cliente IS NULL THEN v_cliente := r_propria.cliente_id; END IF;
  IF v_cliente IS NULL AND b.user_id IS NOT NULL THEN
    SELECT id INTO v_cliente FROM public.customers_extended WHERE id = b.user_id;
  END IF;
  IF v_cliente IS NULL THEN
    v_txt := NULLIF(TRIM(coalesce(b.booking_details->'customer'->>'id', '')), '');
    IF v_txt ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT id INTO v_cliente FROM public.customers_extended WHERE id = v_txt::uuid;
    END IF;
  END IF;
  IF v_cliente IS NULL AND b.user_id IS NOT NULL THEN
    SELECT id INTO v_cliente FROM public.customers_extended
     WHERE user_id = b.user_id ORDER BY created_at ASC LIMIT 1;
  END IF;
  IF v_cliente IS NULL THEN RETURN 0; END IF;

  v_resto := v_richiesta;
  FOR c IN
    SELECT k.id, k.created_at, public.dr7_cauzione_libera_per(k.id, p_booking_id) AS libera
      FROM public.cauzioni k
     WHERE k.cliente_id = v_cliente
       AND k.id IS DISTINCT FROM r_propria.id
       AND public.dr7_cauzione_versata(k.stato, k.metodo, k.nexi_transaction_id, k.data_incasso)
     ORDER BY 3 DESC, k.created_at ASC
  LOOP
    EXIT WHEN v_resto <= 0;
    v_quota := least(v_resto, coalesce(c.libera, 0));
    IF v_quota <= 0 THEN CONTINUE; END IF;
    UPDATE public.cauzioni
       SET prenotazioni_coperte = CASE WHEN p_booking_id = ANY (prenotazioni_coperte)
                                       THEN prenotazioni_coperte
                                       ELSE array_append(prenotazioni_coperte, p_booking_id) END,
           quote_coperte = quote_coperte || jsonb_build_object(p_booking_id::text, v_quota),
           updated_at = now()
     WHERE id = c.id;
    v_usate := array_append(v_usate, c.id);
    v_fondo := v_fondo + v_quota;
    v_resto := v_resto - v_quota;
  END LOOP;

  IF r_propria.id IS NOT NULL THEN
    IF v_resto <= 0 THEN
      IF NOT public.dr7_cauzione_versata(r_propria.stato, r_propria.metodo, r_propria.nexi_transaction_id, r_propria.data_incasso) THEN
        DELETE FROM public.cauzioni WHERE id = r_propria.id;
      END IF;
    ELSIF NOT public.dr7_cauzione_versata(r_propria.stato, r_propria.metodo, r_propria.nexi_transaction_id, r_propria.data_incasso) THEN
      UPDATE public.cauzioni
         SET importo = v_resto, integra_cauzioni = v_usate, updated_at = now()
       WHERE id = r_propria.id
         AND (importo IS DISTINCT FROM v_resto OR integra_cauzioni IS DISTINCT FROM v_usate);
    ELSE
      UPDATE public.cauzioni SET integra_cauzioni = v_usate, updated_at = now()
       WHERE id = r_propria.id AND integra_cauzioni IS DISTINCT FROM v_usate;
    END IF;
  END IF;

  RETURN v_fondo;
END;
$$;

-- ── Quanto tenere a fondo (sostituisce la prima versione) ───────────────────
-- I noleggi coperti che impegnano ancora la cauzione (aperti o riconsegnati
-- entro la loro scadenza), esclusa la prenotazione di origine. Serve il
-- picco: noleggi sovrapposti si sommano, noleggi in tempi diversi no.
-- booking_id = il noleggio che finisce per ultimo (da' la data di sblocco).
DROP FUNCTION IF EXISTS public.dr7_cauzione_da_trattenere(UUID);
CREATE OR REPLACE FUNCTION public.dr7_cauzione_da_trattenere(p_cauzione_id UUID)
RETURNS TABLE (trattieni NUMERIC, booking_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH k AS (SELECT * FROM public.cauzioni WHERE id = p_cauzione_id),
  cop AS (
    SELECT b.id, b.pickup_date, b.dropoff_date, public.dr7_cauzione_quota(k.id, b.id) AS quota
      FROM k, public.bookings b
     WHERE b.id = ANY (k.prenotazioni_coperte)
       AND b.id IS DISTINCT FROM k.riferimento_contratto_id
       AND public.dr7_noleggio_impegna_cauzione(b.status, b.dropoff_date)
  ),
  picco AS (
    SELECT max(s.tot) AS tot FROM (
      SELECT x.id, sum(y.quota) AS tot
        FROM cop x JOIN cop y
          ON y.id = x.id
          OR (x.pickup_date IS NOT NULL AND x.dropoff_date IS NOT NULL
              AND y.pickup_date IS NOT NULL AND y.dropoff_date IS NOT NULL
              AND y.pickup_date < x.dropoff_date AND x.pickup_date < y.dropoff_date)
       GROUP BY x.id
    ) s
  )
  SELECT least((SELECT importo FROM k), p.tot),
         (SELECT c.id FROM cop c WHERE c.quota > 0 ORDER BY c.dropoff_date DESC NULLS LAST LIMIT 1)
    FROM picco p
   WHERE p.tot > 0;
$$;
GRANT EXECUTE ON FUNCTION public.dr7_cauzione_da_trattenere(UUID) TO authenticated, service_role;

-- ── Divide la cauzione (sostituisce la prima versione) ──────────────────────
CREATE OR REPLACE FUNCTION public.dr7_cauzione_trattieni_a_fondo(p_cauzione_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  k        RECORD;
  t        RECORD;
  v_nuova  UUID;
  v_cop    UUID[];
  v_quote  JSONB;
  v_ultima DATE;
BEGIN
  SELECT * INTO k FROM public.cauzioni WHERE id = p_cauzione_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cauzione non trovata'; END IF;
  IF NOT public.dr7_cauzione_versata(k.stato, k.metodo, k.nexi_transaction_id, k.data_incasso) THEN
    RETURN NULL;
  END IF;

  SELECT * INTO t FROM public.dr7_cauzione_da_trattenere(p_cauzione_id);
  IF t.trattieni IS NULL OR t.trattieni <= 0 THEN RETURN NULL; END IF;
  IF t.trattieni >= k.importo THEN
    RAISE EXCEPTION 'Tutta la cauzione serve ai noleggi coperti: non va restituita';
  END IF;

  SELECT coalesce(array_agg(b.id), '{}'),
         coalesce(jsonb_object_agg(b.id::text, public.dr7_cauzione_quota(k.id, b.id)), '{}'::jsonb),
         max((b.dropoff_date AT TIME ZONE 'Europe/Rome')::date)
    INTO v_cop, v_quote, v_ultima
    FROM public.bookings b
   WHERE b.id = ANY (k.prenotazioni_coperte)
     AND b.id IS DISTINCT FROM k.riferimento_contratto_id
     AND public.dr7_noleggio_impegna_cauzione(b.status, b.dropoff_date);

  INSERT INTO public.cauzioni (
    cliente_id, veicolo_id, riferimento_contratto_id, data_restituzione_veicolo,
    scadenza_cauzione, importo, metodo, stato, note, data_incasso, iban,
    intestatario_conto, nexi_transaction_id, nexi_order_id, nexi_operation_id,
    prenotazioni_coperte, quote_coperte, trattenuta_da
  ) VALUES (
    k.cliente_id,
    k.veicolo_id,
    -- stessa prenotazione di origine: annullare un noleggio coperto non deve
    -- cancellare soldi versati (trigger di annullamento).
    k.riferimento_contratto_id,
    greatest(coalesce(v_ultima, k.data_restituzione_veicolo), k.data_restituzione_veicolo),
    public.dr7_cauzione_scadenza_da(greatest(coalesce(v_ultima, k.data_restituzione_veicolo), k.data_restituzione_veicolo)),
    t.trattieni,
    k.metodo,
    CASE WHEN k.stato = 'In scadenza' THEN 'Attiva' ELSE k.stato END,
    format('Resta a fondo: EUR %s della cauzione di EUR %s per i noleggi coperti', t.trattieni, k.importo),
    k.data_incasso, k.iban, k.intestatario_conto,
    k.nexi_transaction_id, k.nexi_order_id, k.nexi_operation_id,
    v_cop, v_quote, k.id
  ) RETURNING id INTO v_nuova;

  UPDATE public.cauzioni
     SET importo = k.importo - t.trattieni,
         prenotazioni_coperte = '{}',
         quote_coperte = '{}'::jsonb,
         note = trim(both ' ' from coalesce(note, '') || format(' [EUR %s restano a fondo per il noleggio successivo]', t.trattieni)),
         updated_at = now()
   WHERE id = k.id;

  UPDATE public.cauzioni
     SET integra_cauzioni = array_append(array_remove(integra_cauzioni, k.id), v_nuova)
   WHERE k.id = ANY (integra_cauzioni) AND riferimento_contratto_id = ANY (v_cop);

  RETURN v_nuova;
END;
$$;

-- ── Trigger delle prenotazioni: nasce una cauzione anche per un noleggio
-- riconsegnato entro la sua scadenza (es. il GLE salvato di nuovo con la sua
-- cauzione), mai per uno annullato. Resto identico alla prima parte.
CREATE OR REPLACE FUNCTION public.auto_create_cauzione_from_booking()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
    deposit_amount NUMERIC;
    vehicle_uuid UUID;
    customer_uuid UUID;
    return_date DATE;
    v_cust_text TEXT;
    v_fondo NUMERIC := 0;
BEGIN
    deposit_amount := COALESCE(
        NEW.deposit_amount,
        (NEW.booking_details->>'deposit')::NUMERIC
    );

    IF deposit_amount IS NOT NULL AND deposit_amount > 0 THEN
        SELECT id INTO vehicle_uuid
        FROM vehicles
        WHERE UPPER(REPLACE(plate, ' ', '')) = UPPER(REPLACE(COALESCE(NEW.vehicle_plate,
            NEW.booking_details->>'vehiclePlate', ''), ' ', ''))
        LIMIT 1;

        IF vehicle_uuid IS NULL AND NEW.vehicle_id IS NOT NULL THEN
            SELECT id INTO vehicle_uuid FROM vehicles WHERE id = NEW.vehicle_id LIMIT 1;
        END IF;

        -- 1. id della scheda cliente = user_id della prenotazione
        IF NEW.user_id IS NOT NULL THEN
            SELECT id INTO customer_uuid FROM customers_extended WHERE id = NEW.user_id;
        END IF;

        -- 2. booking_details.customer.id
        IF customer_uuid IS NULL THEN
            v_cust_text := NULLIF(TRIM(COALESCE(NEW.booking_details->'customer'->>'id', '')), '');
            IF v_cust_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
                SELECT id INTO customer_uuid FROM customers_extended WHERE id = v_cust_text::uuid;
            END IF;
        END IF;

        -- 3. account del sito collegato alla scheda
        IF customer_uuid IS NULL AND NEW.user_id IS NOT NULL THEN
            SELECT id INTO customer_uuid FROM customers_extended
            WHERE user_id = NEW.user_id
            ORDER BY created_at DESC
            LIMIT 1;
        END IF;

        return_date := NEW.dropoff_date::DATE;

        IF NOT EXISTS (
            SELECT 1 FROM cauzioni WHERE riferimento_contratto_id = NEW.id AND trattenuta_da IS NULL
        ) THEN
            v_fondo := COALESCE(public.dr7_cauzione_fondo_applica(NEW.id, customer_uuid), 0);
            IF vehicle_uuid IS NOT NULL AND customer_uuid IS NOT NULL
               AND public.dr7_noleggio_impegna_cauzione(NEW.status, NEW.dropoff_date)
               AND public.dr7_cauzione_richiesta(NEW.id) - v_fondo > 0 THEN
                INSERT INTO cauzioni (
                    cliente_id, veicolo_id, riferimento_contratto_id,
                    data_restituzione_veicolo, importo, metodo, note
                ) VALUES (
                    customer_uuid, vehicle_uuid, NEW.id,
                    return_date, public.dr7_cauzione_richiesta(NEW.id) - v_fondo, 'bonifico',
                    CASE WHEN v_fondo > 0
                         THEN format('Auto-creata da prenotazione. Integrazione: EUR %s gia versati nel fondo cauzione', v_fondo)
                         ELSE 'Auto-creata da prenotazione' END
                );
                IF v_fondo > 0 THEN
                    PERFORM public.dr7_cauzione_fondo_applica(NEW.id, customer_uuid);
                END IF;
            END IF;
        ELSE
            UPDATE cauzioni SET
                data_restituzione_veicolo = return_date,
                importo = deposit_amount,
                updated_at = NOW()
            WHERE riferimento_contratto_id = NEW.id
              AND stato NOT IN ('Restituita', 'Sbloccata')
              AND trattenuta_da IS NULL
              AND cardinality(COALESCE(integra_cauzioni, '{}')) = 0
              AND NOT public.dr7_cauzione_versata(stato, metodo, nexi_transaction_id, data_incasso);
            UPDATE cauzioni SET
                data_restituzione_veicolo = return_date,
                updated_at = NOW()
            WHERE riferimento_contratto_id = NEW.id
              AND stato NOT IN ('Restituita', 'Sbloccata')
              AND trattenuta_da IS NULL
              AND data_restituzione_veicolo IS DISTINCT FROM return_date;
            PERFORM public.dr7_cauzione_fondo_applica(NEW.id, customer_uuid);
        END IF;
    ELSE
        PERFORM public.dr7_cauzione_fondo_applica(NEW.id, NULL);
    END IF;

    RETURN NEW;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.dr7_cauzione_quota(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dr7_cauzione_libera_per(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dr7_noleggio_impegna_cauzione(TEXT, TIMESTAMPTZ) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Controllo: deve dare 'ok'.
SELECT CASE WHEN count(*) = 4 THEN 'ok' ELSE 'controlla funzioni' END AS esito
  FROM pg_proc
 WHERE pronamespace = 'public'::regnamespace
   AND proname IN ('dr7_cauzione_scadenza_da', 'dr7_noleggio_impegna_cauzione',
                   'dr7_cauzione_quota', 'dr7_cauzione_libera_per');

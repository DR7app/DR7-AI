-- 19/12/2026 (direzione, audio): "deve capire il sistema in automatico".
-- Fondo cauzione per cliente. Esempio: il cliente ha versato 2000 per un'auto,
-- dopo qualche giorno prende la Ferrari con cauzione 5000. Si scrive
-- "cauzione 5000": il sistema vede i 2000 gia' versati e chiede solo 3000
-- (non 7000). Alla restituzione: se il cliente ha un altro noleggio che chiede
-- 2000, si restituiscono 3000 e 2000 restano a fondo per quel noleggio.
--
-- Come funziona:
--  - quote_coperte: per ogni prenotazione coperta, quanto di questa cauzione
--    le serve ({"<booking_id>": 2000}).
--  - dr7_cauzione_fondo_applica(booking): calcola il fondo del cliente (cauzioni
--    versate e ancora presso DR7, non impegnate su un noleggio sovrapposto),
--    collega le quote e mette sulla cauzione della prenotazione solo la
--    differenza (integrazione). Se il fondo basta, la prenotazione non ha una
--    cauzione sua. La chiama il trigger delle prenotazioni (gestionale e sito)
--    e sync-booking-cauzione.
--  - dr7_cauzione_da_trattenere(cauzione): quanto tenere a fondo per i noleggi
--    ancora aperti che la cauzione copre.
--  - dr7_cauzione_trattieni_a_fondo(cauzione): divide la cauzione prima della
--    restituzione: la parte che serve diventa una cauzione del noleggio
--    successivo, il resto si restituisce come sempre.
--
-- Va eseguita DOPO 20261127_cauzione_riutilizzabile.sql. Si puo' rieseguire.
-- Le cauzioni gia' esistenti non cambiano finche' la loro prenotazione non
-- viene salvata di nuovo.

BEGIN;

ALTER TABLE public.cauzioni
  ADD COLUMN IF NOT EXISTS quote_coperte JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS trattenuta_da UUID REFERENCES public.cauzioni(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.cauzioni.trattenuta_da IS
  'Parte rimasta a fondo (19/12/2026): la cauzione da cui e stata divisa. Stessa prenotazione di origine.';
COMMENT ON COLUMN public.cauzioni.quote_coperte IS
  'Fondo cauzione (19/12/2026): quanto di questa cauzione serve a ogni prenotazione coperta, {booking_id: importo}.';

-- ── Cauzione richiesta da una prenotazione ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.dr7_cauzione_richiesta(p_booking_id UUID)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN coalesce(b.booking_details->>'depositOption', '') IN ('no_deposit', 'vehicle_deposit') THEN 0
    ELSE greatest(0, coalesce(
      b.deposit_amount,
      CASE WHEN coalesce(b.booking_details->>'deposit', '') ~ '^[0-9]+(\.[0-9]+)?$'
           THEN (b.booking_details->>'deposit')::numeric END,
      0))
  END
  FROM public.bookings b WHERE b.id = p_booking_id;
$$;

-- Prenotazione ancora aperta (conta per il fondo).
CREATE OR REPLACE FUNCTION public.dr7_prenotazione_aperta(p_status TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT lower(coalesce(p_status, '')) NOT IN
    ('cancelled', 'annullata', 'completed', 'completata', 'rejected', 'rifiutata');
$$;

-- ── Applica il fondo a una prenotazione ─────────────────────────────────────
-- Ritorna quanto del deposito e' coperto dal fondo (0 = nessun fondo).
-- p_cliente_id: la scheda cliente (customers_extended.id) se gia' nota.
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

  -- La prenotazione ha gia' una cauzione sua versata per intero (non
  -- un'integrazione): i soldi ci sono gia', niente fondo.
  IF r_propria.id IS NOT NULL
     AND cardinality(coalesce(r_propria.integra_cauzioni, '{}')) = 0
     AND public.dr7_cauzione_versata(r_propria.stato, r_propria.metodo, r_propria.nexi_transaction_id, r_propria.data_incasso) THEN
    RETURN 0;
  END IF;

  -- Si ricalcola da zero: la prenotazione esce dalle quote di prima.
  UPDATE public.cauzioni
     SET prenotazioni_coperte = array_remove(prenotazioni_coperte, p_booking_id),
         quote_coperte = quote_coperte - p_booking_id::text,
         updated_at = now()
   WHERE p_booking_id = ANY (prenotazioni_coperte) OR quote_coperte ? p_booking_id::text;

  -- Una parte "rimasta a fondo" che non copre piu' nessun noleggio aperto
  -- torna alla riconsegna della sua prenotazione (e alla scadenza normale).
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
                        AND public.dr7_prenotazione_aperta(x.status));

  IF NOT public.dr7_prenotazione_aperta(b.status) THEN RETURN 0; END IF;
  v_richiesta := coalesce(public.dr7_cauzione_richiesta(p_booking_id), 0);
  IF v_richiesta <= 0 THEN RETURN 0; END IF;

  -- Cliente: dalla cauzione propria, poi come il trigger delle prenotazioni.
  -- MAI per email o telefono (caso Stara 05/10/2026).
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
  -- Cauzioni versate del cliente, non impegnate su un noleggio che si
  -- sovrappone a questo (una cauzione non copre due auto nello stesso momento).
  FOR c IN
    SELECT k.* FROM public.cauzioni k
     WHERE k.cliente_id = v_cliente
       AND k.id IS DISTINCT FROM r_propria.id
       AND public.dr7_cauzione_versata(k.stato, k.metodo, k.nexi_transaction_id, k.data_incasso)
       AND NOT EXISTS (
         SELECT 1 FROM public.bookings o
          WHERE o.id <> p_booking_id
            AND (o.id = k.riferimento_contratto_id OR o.id = ANY (k.prenotazioni_coperte))
            AND lower(coalesce(o.status, '')) NOT IN ('cancelled', 'annullata', 'rejected', 'rifiutata')
            AND o.pickup_date IS NOT NULL AND o.dropoff_date IS NOT NULL
            AND b.pickup_date IS NOT NULL AND b.dropoff_date IS NOT NULL
            AND o.pickup_date < b.dropoff_date AND b.pickup_date < o.dropoff_date
            -- il noleggio di origine gia' chiuso non impegna piu' la cauzione
            AND NOT (o.id = k.riferimento_contratto_id AND lower(coalesce(o.status, '')) IN ('completed', 'completata'))
       )
     ORDER BY k.importo DESC, k.created_at ASC
  LOOP
    EXIT WHEN v_resto <= 0;
    v_quota := least(v_resto, coalesce(c.importo, 0));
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
      -- Il fondo basta: la cauzione propria (mai versata) non serve piu'.
      IF NOT public.dr7_cauzione_versata(r_propria.stato, r_propria.metodo, r_propria.nexi_transaction_id, r_propria.data_incasso) THEN
        DELETE FROM public.cauzioni WHERE id = r_propria.id;
      END IF;
    ELSIF NOT public.dr7_cauzione_versata(r_propria.stato, r_propria.metodo, r_propria.nexi_transaction_id, r_propria.data_incasso) THEN
      -- Integrazione: solo la differenza.
      UPDATE public.cauzioni
         SET importo = v_resto,
             integra_cauzioni = v_usate,
             updated_at = now()
       WHERE id = r_propria.id
         AND (importo IS DISTINCT FROM v_resto OR integra_cauzioni IS DISTINCT FROM v_usate);
    ELSE
      -- Integrazione gia' versata: l'importo resta quello versato.
      UPDATE public.cauzioni SET integra_cauzioni = v_usate, updated_at = now()
       WHERE id = r_propria.id AND integra_cauzioni IS DISTINCT FROM v_usate;
    END IF;
  END IF;

  RETURN v_fondo;
END;
$$;

REVOKE ALL ON FUNCTION public.dr7_cauzione_fondo_applica(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dr7_cauzione_fondo_applica(UUID, UUID) TO authenticated, service_role;

-- ── Quanto tenere a fondo prima di restituire ───────────────────────────────
-- Per i noleggi ancora aperti coperti da questa cauzione serve la quota piu'
-- alta (i noleggi non sono sovrapposti: gli stessi soldi valgono per tutti).
CREATE OR REPLACE FUNCTION public.dr7_cauzione_da_trattenere(p_cauzione_id UUID)
RETURNS TABLE (trattieni NUMERIC, booking_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT least(k.importo, q.quota) AS trattieni, q.bid AS booking_id
    FROM public.cauzioni k
    CROSS JOIN LATERAL (
      SELECT b.id AS bid,
             coalesce(
               CASE WHEN coalesce(k.quote_coperte->>b.id::text, '') ~ '^[0-9]+(\.[0-9]+)?$'
                    THEN (k.quote_coperte->>b.id::text)::numeric END,
               public.dr7_cauzione_richiesta(b.id)) AS quota,
             b.pickup_date
        FROM public.bookings b
       WHERE b.id = ANY (k.prenotazioni_coperte)
         AND b.id IS DISTINCT FROM k.riferimento_contratto_id
         AND public.dr7_prenotazione_aperta(b.status)
    ) q
   WHERE k.id = p_cauzione_id AND q.quota > 0
   ORDER BY q.quota DESC, q.pickup_date ASC
   LIMIT 1;
$$;
GRANT EXECUTE ON FUNCTION public.dr7_cauzione_da_trattenere(UUID) TO authenticated, service_role;

-- ── Divide la cauzione: la parte che serve resta a fondo ────────────────────
-- Ritorna l'id della nuova cauzione (quella che resta) oppure NULL se non
-- c'e' niente da trattenere. La cauzione di partenza resta con il resto, da
-- restituire come sempre.
CREATE OR REPLACE FUNCTION public.dr7_cauzione_trattieni_a_fondo(p_cauzione_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  k        RECORD;
  t        RECORD;
  nb       RECORD;
  v_nuova  UUID;
  v_altre  UUID[];
  v_quote  JSONB;
BEGIN
  SELECT * INTO k FROM public.cauzioni WHERE id = p_cauzione_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cauzione non trovata'; END IF;
  IF NOT public.dr7_cauzione_versata(k.stato, k.metodo, k.nexi_transaction_id, k.data_incasso) THEN
    RETURN NULL;
  END IF;

  SELECT * INTO t FROM public.dr7_cauzione_da_trattenere(p_cauzione_id);
  IF t.trattieni IS NULL OR t.trattieni <= 0 THEN RETURN NULL; END IF;
  IF t.trattieni >= k.importo THEN
    RAISE EXCEPTION 'Tutta la cauzione serve al noleggio successivo: non va restituita';
  END IF;

  SELECT id, vehicle_id, dropoff_date INTO nb FROM public.bookings WHERE id = t.booking_id;

  -- Gli altri noleggi aperti coperti passano alla nuova cauzione.
  SELECT coalesce(array_agg(b.id), '{}') INTO v_altre
    FROM public.bookings b
   WHERE b.id = ANY (k.prenotazioni_coperte)
     AND b.id <> t.booking_id
     AND b.id IS DISTINCT FROM k.riferimento_contratto_id
     AND public.dr7_prenotazione_aperta(b.status);
  SELECT coalesce(jsonb_object_agg(e.key, to_jsonb(least(t.trattieni,
           CASE WHEN jsonb_typeof(e.value) = 'number' THEN (e.value)::text::numeric ELSE t.trattieni END))), '{}'::jsonb)
    INTO v_quote
    FROM jsonb_each(k.quote_coperte) e
   WHERE e.key::uuid = ANY (v_altre);

  INSERT INTO public.cauzioni (
    cliente_id, veicolo_id, riferimento_contratto_id, data_restituzione_veicolo,
    scadenza_cauzione, importo, metodo, stato, note, data_incasso, iban,
    intestatario_conto, nexi_transaction_id, nexi_order_id, nexi_operation_id,
    prenotazioni_coperte, quote_coperte, trattenuta_da
  ) VALUES (
    k.cliente_id,
    -- Stessa prenotazione e stessa auto di origine: se il noleggio successivo
    -- viene annullato, il trigger di annullamento NON deve cancellare soldi
    -- versati. Il noleggio coperto e' in prenotazioni_coperte.
    k.veicolo_id,
    k.riferimento_contratto_id,
    greatest(coalesce((nb.dropoff_date AT TIME ZONE 'Europe/Rome')::date, k.data_restituzione_veicolo), k.data_restituzione_veicolo),
    k.scadenza_cauzione,
    t.trattieni,
    k.metodo,
    CASE WHEN k.stato = 'In scadenza' THEN 'Attiva' ELSE k.stato END,
    format('Resta a fondo: EUR %s della cauzione di EUR %s per il noleggio successivo', t.trattieni, k.importo),
    k.data_incasso, k.iban, k.intestatario_conto,
    k.nexi_transaction_id, k.nexi_order_id, k.nexi_operation_id,
    v_altre || ARRAY[t.booking_id], v_quote || jsonb_build_object(t.booking_id::text, t.trattieni),
    k.id
  ) RETURNING id INTO v_nuova;

  UPDATE public.cauzioni
     SET importo = k.importo - t.trattieni,
         prenotazioni_coperte = '{}',
         quote_coperte = '{}'::jsonb,
         note = trim(both ' ' from coalesce(note, '') || format(' [EUR %s restano a fondo per il noleggio successivo]', t.trattieni)),
         updated_at = now()
   WHERE id = k.id;

  -- Le integrazioni che si appoggiavano a questa ora si appoggiano alla nuova.
  UPDATE public.cauzioni
     SET integra_cauzioni = array_append(array_remove(integra_cauzioni, k.id), v_nuova)
   WHERE k.id = ANY (integra_cauzioni) AND riferimento_contratto_id = ANY (v_altre || ARRAY[t.booking_id]);

  RETURN v_nuova;
END;
$$;
REVOKE ALL ON FUNCTION public.dr7_cauzione_trattieni_a_fondo(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dr7_cauzione_trattieni_a_fondo(UUID) TO authenticated, service_role;

-- Annulla la divisione (es. Nexi rifiuta lo sblocco parziale).
CREATE OR REPLACE FUNCTION public.dr7_cauzione_annulla_trattenuta(p_cauzione_id UUID, p_nuova_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n RECORD;
BEGIN
  SELECT * INTO n FROM public.cauzioni WHERE id = p_nuova_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.cauzioni
     SET importo = importo + n.importo,
         prenotazioni_coperte = n.prenotazioni_coperte,
         quote_coperte = n.quote_coperte,
         note = regexp_replace(coalesce(note, ''), ' ?\[EUR [0-9.]+ restano a fondo per il noleggio successivo\]', ''),
         updated_at = now()
   WHERE id = p_cauzione_id;
  UPDATE public.cauzioni
     SET integra_cauzioni = array_append(array_remove(integra_cauzioni, p_nuova_id), p_cauzione_id)
   WHERE p_nuova_id = ANY (integra_cauzioni);
  DELETE FROM public.cauzioni WHERE id = p_nuova_id;
END;
$$;
REVOKE ALL ON FUNCTION public.dr7_cauzione_annulla_trattenuta(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dr7_cauzione_annulla_trattenuta(UUID, UUID) TO authenticated, service_role;

-- Ricalcola la cauzione di una prenotazione (es. dopo aver restituito per
-- intero una cauzione che la copriva): rilancia il trigger delle prenotazioni.
CREATE OR REPLACE FUNCTION public.dr7_cauzione_ricalcola_prenotazione(p_booking_id UUID)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.bookings SET deposit_amount = deposit_amount WHERE id = p_booking_id;
$$;
REVOKE ALL ON FUNCTION public.dr7_cauzione_ricalcola_prenotazione(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dr7_cauzione_ricalcola_prenotazione(UUID) TO authenticated, service_role;

-- ── Il collegamento dal sito non allunga piu' la cauzione ───────────────────
-- Prima (27/11) coprire un noleggio spostava la riconsegna della cauzione
-- all'ultimo noleggio coperto: tutta la cauzione restava ferma. Ora la parte
-- in piu' si restituisce alla scadenza normale e resta a fondo solo quella
-- che serve (dr7_cauzione_trattieni_a_fondo).
CREATE OR REPLACE FUNCTION public.dr7_cauzione_copri_prenotazione(p_cauzione_id UUID, p_booking_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_quota NUMERIC;
BEGIN
  IF p_cauzione_id IS NULL OR p_booking_id IS NULL THEN RETURN; END IF;
  SELECT least(c.importo, coalesce(public.dr7_cauzione_richiesta(p_booking_id), c.importo))
    INTO v_quota FROM public.cauzioni c WHERE c.id = p_cauzione_id;
  UPDATE public.cauzioni c
     SET prenotazioni_coperte = CASE
           WHEN p_booking_id = ANY (c.prenotazioni_coperte) OR p_booking_id = c.riferimento_contratto_id
             THEN c.prenotazioni_coperte
           ELSE array_append(c.prenotazioni_coperte, p_booking_id) END,
         quote_coperte = CASE WHEN c.quote_coperte ? p_booking_id::text OR p_booking_id = c.riferimento_contratto_id
           THEN c.quote_coperte
           ELSE c.quote_coperte || jsonb_build_object(p_booking_id::text, v_quota) END
   WHERE c.id = p_cauzione_id
     AND public.dr7_cauzione_versata(c.stato, c.metodo, c.nexi_transaction_id, c.data_incasso);
END;
$$;

-- ── Trigger delle prenotazioni: cauzione = deposito meno il fondo ───────────
-- Stessa funzione della mig. 20261005 (cliente MAI per email), con il fondo.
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
            -- 19/12/2026: prima il fondo del cliente, poi solo la differenza.
            v_fondo := COALESCE(public.dr7_cauzione_fondo_applica(NEW.id, customer_uuid), 0);
            -- Solo per prenotazioni aperte: una annullata o chiusa non riceve
            -- una cauzione nuova (prima nasceva anche dopo l'annullamento).
            IF vehicle_uuid IS NOT NULL AND customer_uuid IS NOT NULL
               AND public.dr7_prenotazione_aperta(NEW.status)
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
                -- collega l'integrazione alle cauzioni del fondo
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
              -- 19/12/2026: un'integrazione non prende il deposito intero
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
        -- 19/12/2026: nessun deposito: la prenotazione esce dal fondo.
        PERFORM public.dr7_cauzione_fondo_applica(NEW.id, NULL);
    END IF;

    RETURN NEW;
END;
$function$;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Controllo: deve dare 'ok'.
SELECT CASE WHEN count(*) = 6 THEN 'ok' ELSE 'controlla funzioni' END AS esito
  FROM pg_proc
 WHERE pronamespace = 'public'::regnamespace
   AND proname IN ('dr7_cauzione_fondo_applica', 'dr7_cauzione_da_trattenere',
                   'dr7_cauzione_trattieni_a_fondo', 'dr7_cauzione_annulla_trattenuta',
                   'dr7_cauzione_richiesta', 'dr7_cauzione_ricalcola_prenotazione');

-- 22/12/2026 (direzione, vocale 21/12 21:10): "il sito deve funzionare come
-- un'app": chi entra vede subito le novita' (auto nuove, promo, prezzi scesi,
-- prevendite) e messaggi di urgenza (appena prenotato, ultimi giorni liberi,
-- buchi di pochi giorni). Chi accetta riceve anche la notifica sul telefono.
--
-- Si puo' rieseguire. Interruttori in Centralina Pro > Notifiche sito
-- (centralina_pro_config.config.notifiche_sito).

-- 1. Novita' mostrate sul sito ------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sito_novita (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo            TEXT NOT NULL CHECK (tipo IN ('auto_nuova', 'promo', 'prezzo_giu', 'prevendita', 'manuale')),
  titolo          TEXT NOT NULL,
  testo           TEXT,
  link            TEXT,
  immagine        TEXT,
  chiave          TEXT UNIQUE,
  attiva          BOOLEAN NOT NULL DEFAULT true,
  creata_il       TIMESTAMPTZ NOT NULL DEFAULT now(),
  scade_il        TIMESTAMPTZ,
  push_inviata_il TIMESTAMPTZ,
  push_esito      TEXT,
  creata_da       TEXT
);
CREATE INDEX IF NOT EXISTS sito_novita_creata_idx ON public.sito_novita (creata_il DESC);

ALTER TABLE public.sito_novita ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sito_novita_leggi ON public.sito_novita;
CREATE POLICY sito_novita_leggi ON public.sito_novita FOR SELECT TO anon, authenticated
  USING (attiva AND creata_il > now() - interval '30 days' AND (scade_il IS NULL OR scade_il > now()));
DROP POLICY IF EXISTS sito_novita_staff_legge ON public.sito_novita;
CREATE POLICY sito_novita_staff_legge ON public.sito_novita FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admins a WHERE a.user_id = auth.uid()));
DROP POLICY IF EXISTS sito_novita_staff_scrive ON public.sito_novita;
CREATE POLICY sito_novita_staff_scrive ON public.sito_novita FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admins a WHERE a.user_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.admins a WHERE a.user_id = auth.uid()));

-- 2. Novita' automatiche ------------------------------------------------------
-- Un errore qui non deve MAI bloccare il salvataggio di un veicolo o di una promo.
CREATE OR REPLACE FUNCTION public.sito_novita_aggiungi(
  p_tipo TEXT, p_titolo TEXT, p_testo TEXT, p_link TEXT, p_immagine TEXT, p_chiave TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.sito_novita (tipo, titolo, testo, link, immagine, chiave)
  VALUES (p_tipo, left(p_titolo, 200), left(p_testo, 600), p_link, nullif(p_immagine, ''), p_chiave)
  ON CONFLICT (chiave) DO NOTHING;
EXCEPTION WHEN others THEN
  RAISE WARNING 'sito_novita_aggiungi: %', SQLERRM;
END;
$$;
REVOKE ALL ON FUNCTION public.sito_novita_aggiungi(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sito_novita_da_veicolo()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_img TEXT;
  v_retired BOOLEAN;
BEGIN
  BEGIN
    v_img := coalesce(NEW.metadata ->> 'image', NEW.metadata ->> 'image_url', NEW.metadata ->> 'hero_image', '');
    v_retired := coalesce(NEW.status, '') IN ('retired', 'unavailable');
    IF TG_OP = 'INSERT' AND NOT v_retired THEN
      PERFORM public.sito_novita_aggiungi('auto_nuova',
        'Nuova in flotta: ' || coalesce(NEW.display_name, 'nuova auto'),
        'Da oggi puoi noleggiarla con DR7. Scopri disponibilita'' e prezzi.',
        '/supercar-luxury', v_img, 'auto:' || NEW.id::text);
    ELSIF TG_OP = 'UPDATE' AND NOT v_retired
          AND NEW.daily_rate IS NOT NULL AND OLD.daily_rate IS NOT NULL
          AND NEW.daily_rate > 0 AND NEW.daily_rate < OLD.daily_rate THEN
      PERFORM public.sito_novita_aggiungi('prezzo_giu',
        'Prezzo sceso: ' || coalesce(NEW.display_name, 'auto'),
        'Ora da ' || to_char(NEW.daily_rate, 'FM9999990') || ' euro al giorno invece di ' || to_char(OLD.daily_rate, 'FM9999990') || '.',
        '/supercar-luxury', v_img, 'prezzo:' || NEW.id::text || ':' || NEW.daily_rate::text);
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'sito_novita_da_veicolo: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sito_novita_veicolo ON public.vehicles;
CREATE TRIGGER trg_sito_novita_veicolo
  AFTER INSERT OR UPDATE OF daily_rate ON public.vehicles
  FOR EACH ROW EXECUTE FUNCTION public.sito_novita_da_veicolo();

CREATE OR REPLACE FUNCTION public.sito_novita_da_promo()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    IF NEW.attiva AND NEW.visibile_sito
       AND (TG_OP = 'INSERT' OR NOT (OLD.attiva AND OLD.visibile_sito)) THEN
      PERFORM public.sito_novita_aggiungi('promo',
        'Nuova promo: ' || NEW.titolo,
        coalesce(nullif(left(NEW.descrizione, 300), ''), 'Posti limitati: guardala subito.'),
        '/prevendite', NEW.foto_urls ->> 0, 'promo:' || NEW.id::text);
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'sito_novita_da_promo: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sito_novita_promo ON public.promozioni;
CREATE TRIGGER trg_sito_novita_promo
  AFTER INSERT OR UPDATE OF attiva, visibile_sito ON public.promozioni
  FOR EACH ROW EXECUTE FUNCTION public.sito_novita_da_promo();

-- 3. "Appena prenotato": ultime prenotazioni di noleggio (solo nome auto e
--    quando, niente dati del cliente).
CREATE OR REPLACE FUNCTION public.sito_prenotazioni_recenti()
RETURNS TABLE (auto TEXT, quando TIMESTAMPTZ)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.vehicle_name, b.created_at
    FROM public.bookings b
   WHERE b.created_at > now() - interval '48 hours'
     AND coalesce(b.vehicle_name, '') <> ''
     AND coalesce(b.service_type, 'car_rental') IN ('car_rental', 'rental')
     AND b.status NOT IN ('cancelled', 'annullata', 'expired', 'pending')
     AND coalesce(b.vehicle_plate, '') NOT IN ('TEST000', 'TEST002')
     AND b.vehicle_name !~* 'test'
   ORDER BY b.created_at DESC
   LIMIT 8;
$$;
GRANT EXECUTE ON FUNCTION public.sito_prenotazioni_recenti() TO anon, authenticated;

-- 4. Urgenze dal calendario: per ogni auto del sito, nei prossimi 45 giorni,
--    giorni liberi totali e "buchi" di 1-3 giorni liberi tra due noleggi.
--    Stesse regole di disponibilita' del sito (stati esclusi, auto test).
CREATE OR REPLACE FUNCTION public.sito_urgenze()
RETURNS TABLE (auto TEXT, tipo TEXT, giorni INTEGER, dal DATE, al DATE)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v        RECORD;
  v_oggi   DATE := (now() AT TIME ZONE 'Europe/Rome')::date;
  v_fine   DATE := (now() AT TIME ZONE 'Europe/Rome')::date + 44;
  v_occ    DATE[];
  v_liberi INTEGER;
  g        RECORD;
BEGIN
  FOR v IN
    SELECT ve.id, ve.display_name, ve.plate
      FROM public.vehicles ve
     WHERE coalesce(ve.status, '') NOT IN ('retired', 'unavailable', 'maintenance')
       AND coalesce(ve.plate, '') NOT IN ('TEST000', 'TEST002')
       AND coalesce(ve.display_name, '') !~* 'test'
       AND coalesce(ve.daily_rate, 0) > 0
  LOOP
    -- Giorni occupati (Europe/Rome) da noleggi attivi o futuri.
    v_occ := ARRAY(
      SELECT DISTINCT gs::date
        FROM public.bookings b,
             generate_series((b.pickup_date AT TIME ZONE 'Europe/Rome')::date,
                             (b.dropoff_date AT TIME ZONE 'Europe/Rome')::date, interval '1 day') gs
       WHERE (b.vehicle_id = v.id OR (v.plate IS NOT NULL AND v.plate <> '' AND b.vehicle_plate = v.plate))
         AND b.status NOT IN ('cancelled', 'annullata', 'completed', 'completata', 'expired')
         AND b.pickup_date IS NOT NULL AND b.dropoff_date IS NOT NULL
         AND b.dropoff_date >= v_oggi::timestamp
         AND b.pickup_date <= (v_fine + 1)::timestamp);

    -- Senza noleggi in vista nessuna urgenza: "tutto libero" non spinge.
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM unnest(v_occ) d WHERE d BETWEEN v_oggi AND v_fine);

    SELECT count(*) INTO v_liberi
      FROM generate_series(v_oggi, v_fine, interval '1 day') gs
     WHERE NOT (gs::date = ANY (v_occ));

    IF v_liberi BETWEEN 1 AND 6 THEN
      auto := v.display_name; tipo := 'quasi_pieno'; giorni := v_liberi; dal := v_oggi; al := v_fine;
      RETURN NEXT;
    END IF;

    -- Buchi: giorni liberi consecutivi chiusi da giorni occupati ai due lati.
    FOR g IN
      WITH giorni AS (
        SELECT gs::date AS d, (gs::date = ANY (v_occ)) AS occ
          FROM generate_series(v_oggi, v_fine, interval '1 day') gs
      ), gruppi AS (
        SELECT d, occ, d - (row_number() OVER (PARTITION BY occ ORDER BY d))::int AS grp FROM giorni
      )
      SELECT min(d) AS da, max(d) AS a, count(*)::int AS n
        FROM gruppi WHERE NOT occ GROUP BY grp
    LOOP
      IF g.n BETWEEN 1 AND 3 AND (g.da - 1) = ANY (v_occ) AND (g.a + 1) = ANY (v_occ) THEN
        auto := v.display_name; tipo := 'buco'; giorni := g.n; dal := g.da; al := g.a;
        RETURN NEXT;
      END IF;
    END LOOP;
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION public.sito_urgenze() TO anon, authenticated;

-- 5. Notifiche sul telefono (Web Push) -----------------------------------------
CREATE TABLE IF NOT EXISTS public.sito_push_iscrizioni (
  endpoint      TEXT PRIMARY KEY,
  p256dh        TEXT NOT NULL,
  auth          TEXT NOT NULL,
  user_id       UUID,
  lingua        TEXT,
  creata_il     TIMESTAMPTZ NOT NULL DEFAULT now(),
  ultimo_errore TEXT
);
ALTER TABLE public.sito_push_iscrizioni ENABLE ROW LEVEL SECURITY;
-- Nessuna policy: si legge e scrive solo dalle funzioni qui sotto e dal server.

-- Chiavi VAPID: le crea il server al primo giro. Mai leggibili dal sito.
CREATE TABLE IF NOT EXISTS public.sito_push_chiavi (
  id         TEXT PRIMARY KEY DEFAULT 'main',
  pubblica   TEXT NOT NULL,
  privata    TEXT NOT NULL,
  creata_il  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.sito_push_chiavi ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.sito_push_chiave_pubblica()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$ SELECT pubblica FROM public.sito_push_chiavi WHERE id = 'main' $$;
GRANT EXECUTE ON FUNCTION public.sito_push_chiave_pubblica() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.sito_push_iscrivi(p_endpoint TEXT, p_p256dh TEXT, p_auth TEXT, p_lingua TEXT DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_endpoint IS NULL OR p_endpoint !~ '^https://' OR length(p_endpoint) > 1000
     OR coalesce(p_p256dh, '') = '' OR coalesce(p_auth, '') = '' THEN
    RAISE EXCEPTION 'Iscrizione non valida';
  END IF;
  INSERT INTO public.sito_push_iscrizioni (endpoint, p256dh, auth, user_id, lingua)
  VALUES (p_endpoint, left(p_p256dh, 200), left(p_auth, 100), auth.uid(), left(p_lingua, 5))
  ON CONFLICT (endpoint) DO UPDATE
    SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
        user_id = coalesce(EXCLUDED.user_id, sito_push_iscrizioni.user_id),
        lingua = coalesce(EXCLUDED.lingua, sito_push_iscrizioni.lingua), ultimo_errore = NULL;
END;
$$;
GRANT EXECUTE ON FUNCTION public.sito_push_iscrivi(TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.sito_push_disiscrivi(p_endpoint TEXT)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$ DELETE FROM public.sito_push_iscrizioni WHERE endpoint = p_endpoint $$;
GRANT EXECUTE ON FUNCTION public.sito_push_disiscrivi(TEXT) TO anon, authenticated;

-- Quanti iscritti (per Centralina Pro): solo lo staff.
CREATE OR REPLACE FUNCTION public.sito_push_conteggio()
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.admins a WHERE a.user_id = auth.uid())
              THEN (SELECT count(*)::int FROM public.sito_push_iscrizioni) END
$$;
GRANT EXECUTE ON FUNCTION public.sito_push_conteggio() TO authenticated;

NOTIFY pgrst, 'reload schema';

-- Controllo: deve dare 'ok'.
SELECT CASE WHEN to_regclass('public.sito_novita') IS NOT NULL
             AND to_regclass('public.sito_push_iscrizioni') IS NOT NULL
             AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_sito_novita_veicolo')
             AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_sito_novita_promo')
            THEN 'ok' ELSE 'controlla' END AS esito;

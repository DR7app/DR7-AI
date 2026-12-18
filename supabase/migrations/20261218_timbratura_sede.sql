-- 18/12/2026 (direzione): si timbra solo in sede. Due controlli, scelti in
-- Centralina Pro > Timbratura in sede: la rete WiFi aziendale (riconosciuta
-- dall'indirizzo IP pubblico della connessione) e/o la posizione GPS entro N
-- metri dalla sede (10 di base). "Mettiamo tutte e 2 cosi' scegliamo quello
-- migliore".
--
-- Il controllo vero e' qui, dentro timbra(): il pulsante sul telefono non
-- basta. L'IP lo legge il database dalla richiesta, non lo manda il telefono.
--
-- Si puo' rieseguire. Finche' la modalita' resta 'spento' non cambia nulla.
-- Va eseguita DOPO 20261217_timbratura_pulsanti.sql (usa dr7_corregge_orari).

-- 1. Le regole (una riga sola) ----------------------------------------------
CREATE TABLE IF NOT EXISTS public.timbratura_regole (
  id           TEXT PRIMARY KEY DEFAULT 'main' CHECK (id = 'main'),
  modo         TEXT NOT NULL DEFAULT 'spento'
               CHECK (modo IN ('spento', 'wifi', 'gps', 'wifi_o_gps', 'wifi_e_gps')),
  -- [{ "rete": "203.0.113.7/32", "nome": "WiFi ufficio", "aggiunta_il": "..." }]
  reti         JSONB NOT NULL DEFAULT '[]'::jsonb,
  sede_lat     DOUBLE PRECISION,
  sede_lng     DOUBLE PRECISION,
  raggio_m     INTEGER NOT NULL DEFAULT 10 CHECK (raggio_m BETWEEN 5 AND 5000),
  aggiornato_il TIMESTAMPTZ NOT NULL DEFAULT now(),
  aggiornato_da TEXT
);
INSERT INTO public.timbratura_regole (id) VALUES ('main') ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.timbratura_regole ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "timbratura_regole lettura" ON public.timbratura_regole;
CREATE POLICY "timbratura_regole lettura" ON public.timbratura_regole
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "timbratura_regole direzione scrive" ON public.timbratura_regole;
CREATE POLICY "timbratura_regole direzione scrive" ON public.timbratura_regole
  FOR UPDATE TO authenticated
  USING (public.dr7_corregge_orari())
  WITH CHECK (public.dr7_corregge_orari());

-- 2. L'IP di chi chiama -----------------------------------------------------
-- cf-connecting-ip lo scrive Cloudflare davanti a Supabase e il telefono non
-- lo puo' cambiare; x-forwarded-for solo se manca.
CREATE OR REPLACE FUNCTION public.timbratura_ip_richiesta()
RETURNS INET
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  h   JSON;
  raw TEXT;
BEGIN
  BEGIN
    h := current_setting('request.headers', true)::json;
  EXCEPTION WHEN others THEN
    RETURN NULL;
  END;
  IF h IS NULL THEN RETURN NULL; END IF;
  raw := coalesce(
    nullif(trim(h ->> 'cf-connecting-ip'), ''),
    nullif(trim(split_part(h ->> 'x-forwarded-for', ',', 1)), ''),
    nullif(trim(h ->> 'x-real-ip'), '')
  );
  IF raw IS NULL THEN RETURN NULL; END IF;
  RETURN raw::inet;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

-- La rete da autorizzare: IPv4 l'indirizzo esatto, IPv6 il blocco /64 (i
-- telefoni cambiano spesso la seconda meta' dell'indirizzo IPv6).
CREATE OR REPLACE FUNCTION public.timbratura_rete_di(p_ip INET)
RETURNS CIDR
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE WHEN p_ip IS NULL THEN NULL
              WHEN family(p_ip) = 6 THEN network(set_masklen(p_ip, 64))
              ELSE network(set_masklen(p_ip, 32)) END;
$$;

-- Per il pulsante "Autorizza questa rete" in Centralina.
CREATE OR REPLACE FUNCTION public.timbratura_mia_rete()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.timbratura_rete_di(public.timbratura_ip_richiesta())::text;
$$;
REVOKE ALL ON FUNCTION public.timbratura_mia_rete() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.timbratura_mia_rete() TO authenticated;

-- 3. Distanza in metri (haversine) ------------------------------------------
CREATE OR REPLACE FUNCTION public.timbratura_distanza_m(
  lat1 DOUBLE PRECISION, lng1 DOUBLE PRECISION,
  lat2 DOUBLE PRECISION, lng2 DOUBLE PRECISION)
RETURNS DOUBLE PRECISION
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)
  ));
$$;

-- 4. Il controllo -----------------------------------------------------------
-- Ritorna NULL se si puo' timbrare, altrimenti il motivo da mostrare.
CREATE OR REPLACE FUNCTION public.timbratura_fuori_sede(
  p_lat DOUBLE PRECISION, p_lng DOUBLE PRECISION, p_precisione DOUBLE PRECISION)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r        public.timbratura_regole%ROWTYPE;
  v_ip     INET;
  wifi_ok  BOOLEAN := false;
  gps_ok   BOOLEAN := false;
  v_dist   DOUBLE PRECISION;
  msg_wifi TEXT;
  msg_gps  TEXT;
BEGIN
  SELECT * INTO r FROM public.timbratura_regole WHERE id = 'main';
  IF NOT FOUND OR r.modo = 'spento' THEN RETURN NULL; END IF;

  IF r.modo IN ('wifi', 'wifi_o_gps', 'wifi_e_gps') THEN
    v_ip := public.timbratura_ip_richiesta();
    IF v_ip IS NULL THEN
      msg_wifi := 'Rete non riconosciuta';
    ELSE
      SELECT EXISTS (
        SELECT 1 FROM jsonb_array_elements(r.reti) e
         WHERE (e ->> 'rete') IS NOT NULL
           AND v_ip <<= (e ->> 'rete')::inet
      ) INTO wifi_ok;
      IF NOT wifi_ok THEN
        msg_wifi := 'Non sei collegato al WiFi della sede';
      END IF;
    END IF;
  END IF;

  IF r.modo IN ('gps', 'wifi_o_gps', 'wifi_e_gps') THEN
    IF r.sede_lat IS NULL OR r.sede_lng IS NULL THEN
      msg_gps := 'Posizione della sede non impostata in Centralina';
    ELSIF p_lat IS NULL OR p_lng IS NULL THEN
      msg_gps := 'Posizione non disponibile: attiva la localizzazione e consenti l''accesso alla posizione';
    ELSE
      v_dist := public.timbratura_distanza_m(r.sede_lat, r.sede_lng, p_lat, p_lng);
      gps_ok := v_dist <= r.raggio_m;
      IF NOT gps_ok THEN
        msg_gps := format('Sei a %s m dalla sede (massimo %s m%s)',
          round(v_dist)::int, r.raggio_m,
          CASE WHEN p_precisione IS NOT NULL THEN format(', precisione GPS %s m', round(p_precisione)::int) ELSE '' END);
      END IF;
    END IF;
  END IF;

  IF r.modo = 'wifi' THEN
    RETURN CASE WHEN wifi_ok THEN NULL ELSE msg_wifi END;
  ELSIF r.modo = 'gps' THEN
    RETURN CASE WHEN gps_ok THEN NULL ELSE msg_gps END;
  ELSIF r.modo = 'wifi_o_gps' THEN
    RETURN CASE WHEN wifi_ok OR gps_ok THEN NULL ELSE msg_wifi || '. ' || msg_gps END;
  ELSE
    RETURN CASE WHEN wifi_ok AND gps_ok THEN NULL
                ELSE concat_ws('. ', msg_wifi, msg_gps) END;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.timbratura_fuori_sede(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.timbratura_fuori_sede(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) TO authenticated;

-- 5. timbra() con la posizione ----------------------------------------------
-- Si toglie la vecchia timbra(TEXT): due firme con lo stesso nome = PGRST203.
-- La nuova ha la posizione facoltativa, quindi rpc('timbra', {p_tipo}) va.
DROP FUNCTION IF EXISTS public.timbra(TEXT);

CREATE OR REPLACE FUNCTION public.timbra(
  p_tipo       TEXT,
  p_lat        DOUBLE PRECISION DEFAULT NULL,
  p_lng        DOUBLE PRECISION DEFAULT NULL,
  p_precisione DOUBLE PRECISION DEFAULT NULL)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_op        UUID;
  v_ora       TIMESTAMPTZ;
  v_entrate   INTEGER;
  v_uscite    INTEGER;
  v_inizi     INTEGER;
  v_fini      INTEGER;
  v_fuori     TEXT;
BEGIN
  SELECT id INTO v_op
    FROM public.operatori_persone
   WHERE user_id = auth.uid() AND attivo
     FOR UPDATE;
  IF v_op IS NULL THEN
    RAISE EXCEPTION 'Profilo operatore non trovato o non attivo';
  END IF;

  v_fuori := public.timbratura_fuori_sede(p_lat, p_lng, p_precisione);
  IF v_fuori IS NOT NULL THEN
    RAISE EXCEPTION 'Si timbra solo in sede. %', v_fuori;
  END IF;

  v_ora := clock_timestamp();

  SELECT count(*) FILTER (WHERE tipo = 'entrata'),
         count(*) FILTER (WHERE tipo = 'uscita'),
         count(*) FILTER (WHERE tipo = 'pausa_inizio'),
         count(*) FILTER (WHERE tipo = 'pausa_fine')
    INTO v_entrate, v_uscite, v_inizi, v_fini
    FROM public.timesheet_entries
   WHERE operatore_id = v_op
     AND data = (v_ora AT TIME ZONE 'Europe/Rome')::date;

  IF p_tipo IS NULL OR p_tipo NOT IN ('entrata', 'pausa_inizio', 'pausa_fine', 'uscita') THEN
    RAISE EXCEPTION 'Timbratura non valida';
  ELSIF v_uscite > 0 THEN
    RAISE EXCEPTION 'Hai gia'' timbrato l''uscita di oggi';
  ELSIF p_tipo = 'entrata' AND v_entrate > 0 THEN
    RAISE EXCEPTION 'Hai gia'' timbrato l''entrata di oggi';
  ELSIF p_tipo <> 'entrata' AND v_entrate = 0 THEN
    RAISE EXCEPTION 'Prima timbra l''entrata';
  ELSIF p_tipo = 'pausa_fine' AND v_inizi <= v_fini THEN
    RAISE EXCEPTION 'Nessuna pausa in corso';
  ELSIF p_tipo IN ('pausa_inizio', 'uscita') AND v_inizi > v_fini THEN
    RAISE EXCEPTION 'Sei in pausa: prima timbra la fine della pausa';
  END IF;

  INSERT INTO public.timesheet_entries (operatore_id, tipo, timestamp)
  VALUES (v_op, p_tipo, v_ora);

  RETURN v_ora;
END;
$$;

REVOKE ALL ON FUNCTION public.timbra(TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.timbra(TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- Controllo: una riga con modo 'spento', raggio 10 e funzioni_timbra = 1.
SELECT r.modo, r.raggio_m,
       (SELECT count(*) FROM pg_proc WHERE proname = 'timbra' AND pronamespace = 'public'::regnamespace) AS funzioni_timbra
  FROM public.timbratura_regole r;

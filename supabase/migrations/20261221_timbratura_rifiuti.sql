-- 21/12/2026 (direzione): Rebecca era in sede e non riusciva a timbrare
-- ("Non sei collegato al WiFi della sede. Sei a 18 m dalla sede, massimo 10 m,
-- precisione GPS 8 m"). Il controllo era "WiFi oppure GPS": nessuno dei due
-- passava. Due correzioni:
--  1. GPS: la distanza tiene conto della precisione del telefono (max 25 m).
--  2. WiFi: ogni timbratura rifiutata viene registrata con la rete da cui
--     arrivava (letta dal server). In Centralina Pro > Timbratura in sede la
--     direzione la vede e la autorizza con un pulsante: succede quando il
--     telefono esce su un IP diverso (IPv4/IPv6) da quello autorizzato.
--
-- Si puo' rieseguire. Va eseguita DOPO 20261218_timbratura_sede.sql.

-- 1. Il controllo, con la precisione GPS ----------------------------------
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
      -- 21/12/2026: si tiene conto della precisione dichiarata dal telefono
      -- (al massimo 25 m): Rebecca era in sede, 18 m con precisione 8 m.
      gps_ok := round(v_dist) - round(least(greatest(coalesce(p_precisione, 0), 0), 25)) <= r.raggio_m;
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

-- 2. Le timbrature rifiutate ------------------------------------------------
CREATE TABLE IF NOT EXISTS public.timbratura_rifiuti (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operatore_id UUID,
  operatore    TEXT,
  rete         TEXT,
  distanza_m   INTEGER,
  precisione_m INTEGER,
  motivo       TEXT,
  creato_il    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_timbratura_rifiuti_creato ON public.timbratura_rifiuti (creato_il DESC);
ALTER TABLE public.timbratura_rifiuti ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "timbratura_rifiuti direzione legge" ON public.timbratura_rifiuti;
CREATE POLICY "timbratura_rifiuti direzione legge" ON public.timbratura_rifiuti
  FOR SELECT TO authenticated USING (public.dr7_corregge_orari());

-- Chiamata dal telefono dopo un rifiuto. Rete e motivo li calcola il server:
-- il telefono manda solo la posizione, come per timbra().
CREATE OR REPLACE FUNCTION public.timbratura_segnala_rifiuto(
  p_lat DOUBLE PRECISION DEFAULT NULL,
  p_lng DOUBLE PRECISION DEFAULT NULL,
  p_precisione DOUBLE PRECISION DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_op     public.operatori_persone%ROWTYPE;
  v_motivo TEXT;
  r        public.timbratura_regole%ROWTYPE;
  v_dist   DOUBLE PRECISION;
BEGIN
  SELECT * INTO v_op FROM public.operatori_persone WHERE user_id = auth.uid() AND attivo;
  IF v_op.id IS NULL THEN RETURN; END IF;
  v_motivo := public.timbratura_fuori_sede(p_lat, p_lng, p_precisione);
  IF v_motivo IS NULL THEN RETURN; END IF;
  -- al massimo una riga ogni 20 secondi per persona
  IF EXISTS (SELECT 1 FROM public.timbratura_rifiuti
              WHERE operatore_id = v_op.id AND creato_il > now() - interval '20 seconds') THEN
    RETURN;
  END IF;
  SELECT * INTO r FROM public.timbratura_regole WHERE id = 'main';
  IF r.sede_lat IS NOT NULL AND p_lat IS NOT NULL AND p_lng IS NOT NULL THEN
    v_dist := public.timbratura_distanza_m(r.sede_lat, r.sede_lng, p_lat, p_lng);
  END IF;
  INSERT INTO public.timbratura_rifiuti (operatore_id, operatore, rete, distanza_m, precisione_m, motivo)
  VALUES (v_op.id, trim(concat_ws(' ', v_op.nome, v_op.cognome)),
          public.timbratura_rete_di(public.timbratura_ip_richiesta())::text,
          round(v_dist)::int, round(p_precisione)::int, v_motivo);
  DELETE FROM public.timbratura_rifiuti WHERE creato_il < now() - interval '60 days';
END;
$$;
REVOKE ALL ON FUNCTION public.timbratura_segnala_rifiuto(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.timbratura_segnala_rifiuto(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) TO authenticated;

NOTIFY pgrst, 'reload schema';

SELECT 'ok' AS esito, modo, raggio_m, jsonb_array_length(reti) AS reti_autorizzate
  FROM public.timbratura_regole WHERE id = 'main';

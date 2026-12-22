-- 22/12/2026 (direzione): "e' fatto bene a mettere quell'opzione per poterla
-- confermare noi alla fine, altrimenti rimaniamo bloccati". Una timbratura
-- rifiutata (fuori sede, rete non riconosciuta, GPS spento) adesso si puo'
-- APPROVARE dalla direzione in Centralina Pro > Timbratura in sede: viene
-- registrata all'ora in cui la persona aveva premuto il pulsante.
--
-- Si puo' rieseguire. Va eseguita DOPO 20261221_timbratura_rifiuti.sql.

ALTER TABLE public.timbratura_rifiuti ADD COLUMN IF NOT EXISTS tipo TEXT;
ALTER TABLE public.timbratura_rifiuti ADD COLUMN IF NOT EXISTS approvato_il TIMESTAMPTZ;
ALTER TABLE public.timbratura_rifiuti ADD COLUMN IF NOT EXISTS approvato_da TEXT;

-- La segnalazione adesso porta anche il tipo (entrata, pausa, uscita).
-- Vecchia firma tolta: due firme con gli stessi nomi = PGRST203.
DROP FUNCTION IF EXISTS public.timbratura_segnala_rifiuto(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION);
CREATE OR REPLACE FUNCTION public.timbratura_segnala_rifiuto(
  p_lat DOUBLE PRECISION DEFAULT NULL,
  p_lng DOUBLE PRECISION DEFAULT NULL,
  p_precisione DOUBLE PRECISION DEFAULT NULL,
  p_tipo TEXT DEFAULT NULL)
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
  IF EXISTS (SELECT 1 FROM public.timbratura_rifiuti
              WHERE operatore_id = v_op.id AND creato_il > now() - interval '20 seconds') THEN
    RETURN;
  END IF;
  SELECT * INTO r FROM public.timbratura_regole WHERE id = 'main';
  IF r.sede_lat IS NOT NULL AND p_lat IS NOT NULL AND p_lng IS NOT NULL THEN
    v_dist := public.timbratura_distanza_m(r.sede_lat, r.sede_lng, p_lat, p_lng);
  END IF;
  INSERT INTO public.timbratura_rifiuti (operatore_id, operatore, rete, distanza_m, precisione_m, motivo, tipo)
  VALUES (v_op.id, trim(concat_ws(' ', v_op.nome, v_op.cognome)),
          public.timbratura_rete_di(public.timbratura_ip_richiesta())::text,
          round(v_dist)::int, round(p_precisione)::int, v_motivo,
          CASE WHEN p_tipo IN ('entrata', 'pausa_inizio', 'pausa_fine', 'uscita') THEN p_tipo END);
  DELETE FROM public.timbratura_rifiuti WHERE creato_il < now() - interval '60 days';
END;
$$;
REVOKE ALL ON FUNCTION public.timbratura_segnala_rifiuto(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.timbratura_segnala_rifiuto(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TEXT) TO authenticated;

-- La direzione approva: la timbratura entra all'ora del tentativo, con gli
-- stessi controlli di sequenza di timbra() (niente doppia entrata, ecc.).
CREATE OR REPLACE FUNCTION public.timbratura_approva_rifiuto(p_id UUID)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  x        public.timbratura_rifiuti%ROWTYPE;
  v_ultimo TEXT;
  v_data   DATE;
BEGIN
  IF NOT public.dr7_corregge_orari() THEN
    RAISE EXCEPTION 'Solo la direzione può approvare una timbratura';
  END IF;
  SELECT * INTO x FROM public.timbratura_rifiuti WHERE id = p_id FOR UPDATE;
  IF x.id IS NULL THEN RAISE EXCEPTION 'Timbratura rifiutata non trovata'; END IF;
  IF x.approvato_il IS NOT NULL THEN RAISE EXCEPTION 'Già approvata'; END IF;
  IF x.operatore_id IS NULL THEN RAISE EXCEPTION 'Operatore sconosciuto'; END IF;
  IF x.tipo IS NULL THEN
    RAISE EXCEPTION 'Non si sa se era entrata, pausa o uscita: correggi la giornata da Rilevazione Orari';
  END IF;

  v_data := (x.creato_il AT TIME ZONE public.dr7_fuso_al(x.creato_il))::date;
  SELECT tipo INTO v_ultimo
    FROM public.timesheet_entries
   WHERE operatore_id = x.operatore_id AND data = v_data AND timestamp <= x.creato_il
   ORDER BY timestamp DESC, created_at DESC
   LIMIT 1;

  IF x.tipo = 'entrata' AND v_ultimo IN ('entrata', 'pausa_fine') THEN
    RAISE EXCEPTION 'A quell''ora risultava già in servizio';
  ELSIF x.tipo = 'entrata' AND v_ultimo = 'pausa_inizio' THEN
    RAISE EXCEPTION 'A quell''ora risultava in pausa';
  ELSIF x.tipo <> 'entrata' AND (v_ultimo IS NULL OR v_ultimo = 'uscita') THEN
    RAISE EXCEPTION 'A quell''ora non risultava entrato: approva prima la sua entrata';
  ELSIF x.tipo = 'pausa_fine' AND v_ultimo <> 'pausa_inizio' THEN
    RAISE EXCEPTION 'A quell''ora non risultava in pausa';
  ELSIF x.tipo IN ('pausa_inizio', 'uscita') AND v_ultimo = 'pausa_inizio' THEN
    RAISE EXCEPTION 'A quell''ora risultava in pausa: approva prima la fine pausa';
  END IF;

  INSERT INTO public.timesheet_entries (operatore_id, tipo, timestamp)
  VALUES (x.operatore_id, x.tipo, x.creato_il);

  UPDATE public.timbratura_rifiuti
     SET approvato_il = now(),
         approvato_da = lower(coalesce(auth.jwt() ->> 'email', ''))
   WHERE id = p_id;

  RETURN x.creato_il;
END;
$$;
REVOKE ALL ON FUNCTION public.timbratura_approva_rifiuto(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.timbratura_approva_rifiuto(UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';

SELECT CASE WHEN count(*) = 1 THEN 'ok' ELSE 'controlla' END AS esito
  FROM pg_proc WHERE proname = 'timbratura_approva_rifiuto' AND pronamespace = 'public'::regnamespace;

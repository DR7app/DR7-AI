-- 17/12/2026 (direzione): gli operatori timbrano con i pulsanti (Entrata,
-- Inizio pausa, Fine pausa, Uscita). L'ora la mette il server: nessuno puo'
-- piu' scrivere un orario a mano. Corregge solo la direzione.
--
-- Si puo' rieseguire. Non tocca le timbrature gia' registrate.

-- 1. Chi puo' correggere gli orari ------------------------------------------
-- Stessa regola di useAdminRole: hasRole('direzione') || hasRole('developer').
-- NON si usa dr7_is_direzione(): quella comprende ogni superadmin.
CREATE OR REPLACE FUNCTION public.dr7_corregge_orari()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    lower(coalesce(auth.jwt() ->> 'email', '')) IN
      ('valerio@dr7.app', 'ilenia@dr7.app', 'ophe@dr7.app')
    OR EXISTS (
      SELECT 1
        FROM public.admins a
       WHERE a.user_id = auth.uid()
         AND ( a.permissions @> '["role:direzione"]'::jsonb
               OR a.permissions @> '["role:developer"]'::jsonb )
    );
$$;

-- 2. La timbratura ----------------------------------------------------------
-- Nessun orario tra i parametri: e' sempre now() del database. La sequenza si
-- controlla qui, con la scheda bloccata: due tocchi insieme = una timbratura.
CREATE OR REPLACE FUNCTION public.timbra(p_tipo TEXT)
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
BEGIN
  SELECT id INTO v_op
    FROM public.operatori_persone
   WHERE user_id = auth.uid() AND attivo
     FOR UPDATE;
  IF v_op IS NULL THEN
    RAISE EXCEPTION 'Profilo operatore non trovato o non attivo';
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

REVOKE ALL ON FUNCTION public.timbra(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.timbra(TEXT) TO authenticated;

-- 3. Scrittura diretta: solo la direzione -----------------------------------
-- Si tolgono TUTTE le regole di scrittura esistenti, anche quelle create a
-- mano: ne basta una rimasta per riaprire gli orari scritti a mano.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT policyname FROM pg_policies
            WHERE schemaname = 'public' AND tablename = 'timesheet_entries' AND cmd <> 'SELECT'
  LOOP
    EXECUTE format('DROP POLICY %I ON public.timesheet_entries', r.policyname);
  END LOOP;
END $$;

ALTER TABLE public.timesheet_entries ENABLE ROW LEVEL SECURITY;

-- Lettura: come prima (le proprie, lo staff tutte).
DROP POLICY IF EXISTS "timesheet_entries self read" ON public.timesheet_entries;
CREATE POLICY "timesheet_entries self read" ON public.timesheet_entries
  FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.operatori_persone
             WHERE id = operatore_id AND user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.admins WHERE admins.user_id = auth.uid())
  );

CREATE POLICY "timesheet_entries direzione scrive" ON public.timesheet_entries
  FOR ALL TO authenticated
  USING (public.dr7_corregge_orari())
  WITH CHECK (public.dr7_corregge_orari());

NOTIFY pgrst, 'reload schema';

-- Controllo: deve dare due righe, "self read" (SELECT) e "direzione scrive" (ALL).
SELECT policyname, cmd FROM pg_policies
 WHERE schemaname = 'public' AND tablename = 'timesheet_entries' ORDER BY cmd;

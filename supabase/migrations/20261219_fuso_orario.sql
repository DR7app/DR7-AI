-- 19/12/2026 (direzione): "l'orario e il giorno in base allo stato".
-- Il fuso orario dell'azienda si sceglie da Centralina Pro > Fuso orario.
-- Vale per timbrature, ore lavorate e buste paga (non per noleggi e lavaggi).
--
-- Ogni cambio di fuso ha una data "valido dal": le timbrature prima di quella
-- data restano nel fuso di allora, quindi le giornate e le buste paga gia'
-- fatte non cambiano. Nessuna riga = Europe/Rome, come prima.
--
-- Va eseguita DOPO 20261219_turni_multipli.sql. Si puo' rieseguire.

-- 1. Storico dei fusi --------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fuso_orario_azienda (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fuso        TEXT NOT NULL,
  valido_dal  TIMESTAMPTZ NOT NULL DEFAULT now(),
  creato_il   TIMESTAMPTZ NOT NULL DEFAULT now(),
  creato_da   TEXT DEFAULT (auth.jwt() ->> 'email')
);
CREATE UNIQUE INDEX IF NOT EXISTS fuso_orario_azienda_valido_dal ON public.fuso_orario_azienda(valido_dal);

ALTER TABLE public.fuso_orario_azienda ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fuso_orario_leggi ON public.fuso_orario_azienda;
CREATE POLICY fuso_orario_leggi ON public.fuso_orario_azienda
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS fuso_orario_scrivi ON public.fuso_orario_azienda;
CREATE POLICY fuso_orario_scrivi ON public.fuso_orario_azienda
  FOR ALL TO authenticated
  USING (public.dr7_corregge_orari())
  WITH CHECK (public.dr7_corregge_orari());

-- Fuso in vigore in un istante. Nessuna riga = Europe/Rome.
CREATE OR REPLACE FUNCTION public.dr7_fuso_al(p_ts TIMESTAMPTZ)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(
    (SELECT fuso FROM public.fuso_orario_azienda
      WHERE valido_dal <= coalesce(p_ts, now())
      ORDER BY valido_dal DESC LIMIT 1),
    'Europe/Rome');
$$;
GRANT EXECUTE ON FUNCTION public.dr7_fuso_al(TIMESTAMPTZ) TO authenticated;

-- Solo fusi che il database conosce (es. Europe/Rome, Asia/Dubai).
CREATE OR REPLACE FUNCTION public.fuso_orario_controlla()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.fuso) THEN
    RAISE EXCEPTION 'Fuso orario non valido: %', NEW.fuso;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_fuso_orario_controlla ON public.fuso_orario_azienda;
CREATE TRIGGER trg_fuso_orario_controlla
  BEFORE INSERT OR UPDATE ON public.fuso_orario_azienda
  FOR EACH ROW EXECUTE FUNCTION public.fuso_orario_controlla();

-- 2. Il giorno di ogni timbratura segue il fuso ------------------------------
-- Prima era una colonna calcolata fissa su Europe/Rome: diventa una colonna
-- normale riempita da un trigger. I valori gia' salvati restano uguali.
ALTER TABLE public.timesheet_entries ALTER COLUMN data DROP EXPRESSION IF EXISTS;

CREATE OR REPLACE FUNCTION public.timesheet_imposta_data()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.data := (NEW.timestamp AT TIME ZONE public.dr7_fuso_al(NEW.timestamp))::date;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_timesheet_imposta_data ON public.timesheet_entries;
CREATE TRIGGER trg_timesheet_imposta_data
  BEFORE INSERT OR UPDATE ON public.timesheet_entries
  FOR EACH ROW EXECUTE FUNCTION public.timesheet_imposta_data();

-- Cambio di fuso con data nel passato: si ricalcola il giorno delle
-- timbrature da quella data in poi.
CREATE OR REPLACE FUNCTION public.fuso_orario_ricalcola()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_da TIMESTAMPTZ;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_da := OLD.valido_dal;
  ELSIF TG_OP = 'UPDATE' THEN
    v_da := LEAST(OLD.valido_dal, NEW.valido_dal);
  ELSE
    v_da := NEW.valido_dal;
  END IF;
  UPDATE public.timesheet_entries
     SET data = (timestamp AT TIME ZONE public.dr7_fuso_al(timestamp))::date
   WHERE timestamp >= v_da;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS trg_fuso_orario_ricalcola ON public.fuso_orario_azienda;
CREATE TRIGGER trg_fuso_orario_ricalcola
  AFTER INSERT OR UPDATE OR DELETE ON public.fuso_orario_azienda
  FOR EACH ROW EXECUTE FUNCTION public.fuso_orario_ricalcola();

-- 3. timbra() e minuti lavorati: come 20261219_turni_multipli.sql, con il fuso ---
-- 1. timbra(): la sequenza si legge dall'ultima timbratura del giorno --------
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
  v_op      UUID;
  v_ora     TIMESTAMPTZ;
  v_ultimo  TEXT;
  v_fuori   TEXT;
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

  SELECT tipo INTO v_ultimo
    FROM public.timesheet_entries
   WHERE operatore_id = v_op
     AND data = (v_ora AT TIME ZONE public.dr7_fuso_al(v_ora))::date
   ORDER BY timestamp DESC, created_at DESC
   LIMIT 1;

  IF p_tipo IS NULL OR p_tipo NOT IN ('entrata', 'pausa_inizio', 'pausa_fine', 'uscita') THEN
    RAISE EXCEPTION 'Timbratura non valida';
  ELSIF p_tipo = 'entrata' AND v_ultimo IN ('entrata', 'pausa_fine') THEN
    RAISE EXCEPTION 'Sei gia'' in servizio';
  ELSIF p_tipo = 'entrata' AND v_ultimo = 'pausa_inizio' THEN
    RAISE EXCEPTION 'Sei in pausa: prima timbra la fine della pausa';
  ELSIF p_tipo <> 'entrata' AND (v_ultimo IS NULL OR v_ultimo = 'uscita') THEN
    RAISE EXCEPTION 'Prima timbra l''entrata';
  ELSIF p_tipo = 'pausa_fine' AND v_ultimo <> 'pausa_inizio' THEN
    RAISE EXCEPTION 'Nessuna pausa in corso';
  ELSIF p_tipo IN ('pausa_inizio', 'uscita') AND v_ultimo = 'pausa_inizio' THEN
    RAISE EXCEPTION 'Sei in pausa: prima timbra la fine della pausa';
  END IF;

  INSERT INTO public.timesheet_entries (operatore_id, tipo, timestamp)
  VALUES (v_op, p_tipo, v_ora);

  RETURN v_ora;
END;
$$;

REVOKE ALL ON FUNCTION public.timbra(TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.timbra(TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) TO authenticated;

-- 2. Minuti lavorati: somma dei turni, meno le pause dentro ogni turno --------
-- Stesse regole di prima (14/10/2026): turno ancora aperto oggi = fino ad
-- adesso; turno rimasto aperto in un giorno passato = non conta; una pausa
-- conta solo per la parte dentro il turno.
CREATE OR REPLACE FUNCTION public.operatore_minuti_lavorati(p_operatore_id uuid, p_data date)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
    oggi           BOOLEAN := p_data = (NOW() AT TIME ZONE public.dr7_fuso_al(NOW()))::date;
    turno_inizio   TIMESTAMPTZ := NULL;
    pausa_inizio   TIMESTAMPTZ := NULL;
    pause_turno    INTEGER := 0;
    totale         INTEGER := 0;
    rec            RECORD;
BEGIN
    FOR rec IN (
        SELECT tipo, timestamp
          FROM public.timesheet_entries
         WHERE operatore_id = p_operatore_id AND data = p_data
         ORDER BY timestamp ASC, created_at ASC
    ) LOOP
        IF rec.tipo = 'entrata' THEN
            IF turno_inizio IS NULL THEN
                turno_inizio := rec.timestamp;
                pause_turno := 0;
                pausa_inizio := NULL;
            END IF;
        ELSIF rec.tipo = 'pausa_inizio' THEN
            IF turno_inizio IS NOT NULL AND pausa_inizio IS NULL THEN
                pausa_inizio := rec.timestamp;
            END IF;
        ELSIF rec.tipo = 'pausa_fine' THEN
            IF pausa_inizio IS NOT NULL THEN
                pause_turno := pause_turno + EXTRACT(EPOCH FROM (rec.timestamp - pausa_inizio))::INTEGER / 60;
                pausa_inizio := NULL;
            END IF;
        ELSIF rec.tipo = 'uscita' THEN
            IF turno_inizio IS NOT NULL THEN
                -- Pausa aperta all'uscita: come prima, si scala fino all'uscita solo oggi.
                IF pausa_inizio IS NOT NULL AND oggi AND rec.timestamp > pausa_inizio THEN
                    pause_turno := pause_turno + EXTRACT(EPOCH FROM (rec.timestamp - pausa_inizio))::INTEGER / 60;
                END IF;
                totale := totale + GREATEST(0,
                    EXTRACT(EPOCH FROM (rec.timestamp - turno_inizio))::INTEGER / 60 - pause_turno);
                turno_inizio := NULL;
                pausa_inizio := NULL;
                pause_turno := 0;
            END IF;
        END IF;
    END LOOP;

    -- Turno ancora aperto: oggi conta fino ad adesso, un giorno passato no.
    IF turno_inizio IS NOT NULL AND oggi THEN
        IF pausa_inizio IS NOT NULL AND NOW() > pausa_inizio THEN
            pause_turno := pause_turno + EXTRACT(EPOCH FROM (NOW() - pausa_inizio))::INTEGER / 60;
        END IF;
        totale := totale + GREATEST(0, EXTRACT(EPOCH FROM (NOW() - turno_inizio))::INTEGER / 60 - pause_turno);
    END IF;

    RETURN GREATEST(0, totale);
END;
$function$;

NOTIFY pgrst, 'reload schema';

-- Controllo: deve dare 'ok' e il fuso in vigore.
SELECT CASE WHEN EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'timesheet_entries'
            AND column_name = 'data' AND is_generated = 'NEVER')
       THEN 'ok' ELSE 'controlla timesheet_entries.data' END AS esito,
       public.dr7_fuso_al(now()) AS fuso_attuale;

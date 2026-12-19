-- 19/12/2026 (direzione): "ho finito la giornata, fra tre ore il dipendente
-- viene per uno straordinario: mi devono riapparire Entrata e Uscita".
-- Dopo l'uscita si puo' timbrare una nuova entrata: piu' turni nello stesso
-- giorno. Il tempo tra un'uscita e l'entrata dopo NON e' lavorato.
--
-- Va eseguita DOPO 20261218_timbratura_sede.sql. Si puo' rieseguire.
-- Non tocca le timbrature gia' registrate: le giornate con un solo turno
-- danno gli stessi minuti di prima.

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
     AND data = (v_ora AT TIME ZONE 'Europe/Rome')::date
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
    oggi           BOOLEAN := p_data = (NOW() AT TIME ZONE 'Europe/Rome')::date;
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

-- Controllo: deve dare 'ok'.
SELECT CASE WHEN count(*) = 1 THEN 'ok' ELSE 'controlla timbra' END AS esito
  FROM pg_proc WHERE proname = 'timbra' AND pronamespace = 'public'::regnamespace;

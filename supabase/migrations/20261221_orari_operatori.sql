-- 21/12/2026 (direzione, video 21/12 21:07): orario di lavoro per operatore.
--  1. Ogni operatore ha il suo orario per giorno della settimana (es. Alessio
--     Casu 08:30-19:00). Lo storico resta: un orario nuovo vale dal giorno
--     scelto, i giorni prima restano calcolati col vecchio (o senza orario).
--  2. Ore lavorate dentro l'orario: entrata alle 08:21 con orario 08:30 conta
--     dalle 08:30. Quello che va oltre la fine dell'orario e' straordinario da
--     accettare: non conta finche' la direzione non lo accetta.
--  3. Promemoria WhatsApp all'operatore se all'inizio dell'orario (+ ritardo)
--     non ha timbrato l'entrata, o alla fine (+ ritardo) non ha timbrato
--     l'uscita. Solo per gli operatori scelti, testo in Messaggi di Sistema Pro.
--
-- Va eseguita DOPO 20261219_fuso_orario.sql e 20261221_timbratura_rifiuti.sql.
-- Si puo' rieseguire. Operatore senza orario = tutto come prima.

-- 1. Tabelle ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.operatori_orari (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operatore_id UUID NOT NULL REFERENCES public.operatori_persone(id) ON DELETE CASCADE,
  valido_dal   DATE NOT NULL,
  -- {"1":{"inizio":"08:30","fine":"19:00"}, ... "7":null}  (1 = lunedi')
  settimana    JSONB NOT NULL DEFAULT '{}'::jsonb,
  creato_il    TIMESTAMPTZ NOT NULL DEFAULT now(),
  creato_da    TEXT,
  UNIQUE (operatore_id, valido_dal)
);

CREATE TABLE IF NOT EXISTS public.straordinari_decisioni (
  operatore_id UUID NOT NULL REFERENCES public.operatori_persone(id) ON DELETE CASCADE,
  data         DATE NOT NULL,
  stato        TEXT NOT NULL CHECK (stato IN ('accettato', 'rifiutato')),
  minuti       INTEGER,
  deciso_da    TEXT,
  deciso_il    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (operatore_id, data)
);

CREATE TABLE IF NOT EXISTS public.operatori_promemoria (
  operatore_id UUID PRIMARY KEY REFERENCES public.operatori_persone(id) ON DELETE CASCADE,
  attivo       BOOLEAN NOT NULL DEFAULT false,
  telefono     TEXT,
  aggiornato_il TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.promemoria_timbratura_inviati (
  operatore_id UUID NOT NULL REFERENCES public.operatori_persone(id) ON DELETE CASCADE,
  data         DATE NOT NULL,
  tipo         TEXT NOT NULL CHECK (tipo IN ('entrata', 'uscita')),
  inviato_il   TIMESTAMPTZ NOT NULL DEFAULT now(),
  esito        TEXT,
  PRIMARY KEY (operatore_id, data, tipo)
);

ALTER TABLE public.timbratura_regole
  ADD COLUMN IF NOT EXISTS promemoria_ritardo_min INTEGER NOT NULL DEFAULT 5;

-- 2. Permessi: lettura come le timbrature (le proprie, lo staff tutte),
--    scrittura solo la direzione che corregge gli orari.
ALTER TABLE public.operatori_orari ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.straordinari_decisioni ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operatori_promemoria ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promemoria_timbratura_inviati ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['operatori_orari', 'straordinari_decisioni', 'operatori_promemoria'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_leggi', t);
    EXECUTE format($p$CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (
        EXISTS (SELECT 1 FROM public.operatori_persone p WHERE p.id = operatore_id AND p.user_id = auth.uid())
        OR EXISTS (SELECT 1 FROM public.admins a WHERE a.user_id = auth.uid()))$p$, t || '_leggi', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_scrivi', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (public.dr7_corregge_orari()) WITH CHECK (public.dr7_corregge_orari())', t || '_scrivi', t);
  END LOOP;
END $$;

DROP POLICY IF EXISTS promemoria_inviati_leggi ON public.promemoria_timbratura_inviati;
CREATE POLICY promemoria_inviati_leggi ON public.promemoria_timbratura_inviati
  FOR SELECT TO authenticated USING (public.dr7_corregge_orari());

-- 3. Orario di un giorno: inizio e fine come istanti (fuso dell'azienda) ----
CREATE OR REPLACE FUNCTION public.dr7_orario_del_giorno(
  p_operatore UUID, p_data DATE, OUT inizio TIMESTAMPTZ, OUT fine TIMESTAMPTZ)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v      JSONB;
  v_fuso TEXT;
BEGIN
  SELECT o.settimana -> (extract(isodow FROM p_data)::int)::text INTO v
    FROM public.operatori_orari o
   WHERE o.operatore_id = p_operatore AND o.valido_dal <= p_data
   ORDER BY o.valido_dal DESC
   LIMIT 1;
  IF v IS NULL OR jsonb_typeof(v) <> 'object'
     OR coalesce(v ->> 'inizio', '') !~ '^\d{1,2}:\d{2}$'
     OR coalesce(v ->> 'fine', '') !~ '^\d{1,2}:\d{2}$' THEN
    RETURN;
  END IF;
  v_fuso := public.dr7_fuso_al((p_data + time '12:00') AT TIME ZONE 'UTC');
  inizio := (p_data + (v ->> 'inizio')::time) AT TIME ZONE v_fuso;
  fine   := (p_data + (v ->> 'fine')::time) AT TIME ZONE v_fuso;
  IF fine <= inizio THEN
    inizio := NULL;
    fine := NULL;
  END IF;
EXCEPTION WHEN others THEN
  inizio := NULL;
  fine := NULL;
END;
$$;
GRANT EXECUTE ON FUNCTION public.dr7_orario_del_giorno(UUID, DATE) TO authenticated;

-- 4. Minuti lavorati: come il 19/12 (turni multipli, fuso), ma ogni
--    timbratura si porta dentro l'orario. Prima dell'inizio conta dall'inizio;
--    dopo la fine non conta, salvo straordinario accettato.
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
    v_ts           TIMESTAMPTZ;
    v_adesso       TIMESTAMPTZ := NOW();
    o_inizio       TIMESTAMPTZ;
    o_fine         TIMESTAMPTZ;
BEGIN
    SELECT o.inizio, o.fine INTO o_inizio, o_fine
      FROM public.dr7_orario_del_giorno(p_operatore_id, p_data) o;
    IF o_inizio IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.straordinari_decisioni s
          WHERE s.operatore_id = p_operatore_id AND s.data = p_data AND s.stato = 'accettato') THEN
        o_fine := NULL;
    END IF;
    IF o_inizio IS NOT NULL THEN
        v_adesso := GREATEST(v_adesso, o_inizio);
        IF o_fine IS NOT NULL THEN v_adesso := LEAST(v_adesso, o_fine); END IF;
    END IF;

    FOR rec IN (
        SELECT tipo, timestamp
          FROM public.timesheet_entries
         WHERE operatore_id = p_operatore_id AND data = p_data
         ORDER BY timestamp ASC, created_at ASC
    ) LOOP
        v_ts := rec.timestamp;
        IF o_inizio IS NOT NULL THEN
            v_ts := GREATEST(v_ts, o_inizio);
            IF o_fine IS NOT NULL THEN v_ts := LEAST(v_ts, o_fine); END IF;
        END IF;
        IF rec.tipo = 'entrata' THEN
            IF turno_inizio IS NULL THEN
                turno_inizio := v_ts;
                pause_turno := 0;
                pausa_inizio := NULL;
            END IF;
        ELSIF rec.tipo = 'pausa_inizio' THEN
            IF turno_inizio IS NOT NULL AND pausa_inizio IS NULL THEN
                pausa_inizio := v_ts;
            END IF;
        ELSIF rec.tipo = 'pausa_fine' THEN
            IF pausa_inizio IS NOT NULL THEN
                pause_turno := pause_turno + EXTRACT(EPOCH FROM (v_ts - pausa_inizio))::INTEGER / 60;
                pausa_inizio := NULL;
            END IF;
        ELSIF rec.tipo = 'uscita' THEN
            IF turno_inizio IS NOT NULL THEN
                IF pausa_inizio IS NOT NULL AND oggi AND v_ts > pausa_inizio THEN
                    pause_turno := pause_turno + EXTRACT(EPOCH FROM (v_ts - pausa_inizio))::INTEGER / 60;
                END IF;
                totale := totale + GREATEST(0,
                    EXTRACT(EPOCH FROM (v_ts - turno_inizio))::INTEGER / 60 - pause_turno);
                turno_inizio := NULL;
                pausa_inizio := NULL;
                pause_turno := 0;
            END IF;
        END IF;
    END LOOP;

    IF turno_inizio IS NOT NULL AND oggi THEN
        IF pausa_inizio IS NOT NULL AND v_adesso > pausa_inizio THEN
            pause_turno := pause_turno + EXTRACT(EPOCH FROM (v_adesso - pausa_inizio))::INTEGER / 60;
        END IF;
        totale := totale + GREATEST(0, EXTRACT(EPOCH FROM (v_adesso - turno_inizio))::INTEGER / 60 - pause_turno);
    END IF;

    RETURN GREATEST(0, totale);
END;
$function$;

-- 5. Promemoria da mandare adesso: li prende (una volta per giorno e tipo) e
--    li restituisce al cron, che spedisce il WhatsApp. Solo chiave di servizio.
CREATE OR REPLACE FUNCTION public.promemoria_timbratura_prendi()
RETURNS TABLE (r_operatore UUID, r_nome TEXT, r_telefono TEXT, r_tipo TEXT, r_ora TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  p        RECORD;
  v_rit    INTEGER;
  v_adesso TIMESTAMPTZ := now();
  v_fuso   TEXT := public.dr7_fuso_al(now());
  v_oggi   DATE;
  v_in     TIMESTAMPTZ;
  v_fi     TIMESTAMPTZ;
  v_ultimo TEXT;
BEGIN
  v_oggi := (v_adesso AT TIME ZONE v_fuso)::date;
  SELECT tr.promemoria_ritardo_min INTO v_rit FROM public.timbratura_regole tr WHERE tr.id = 'main';
  v_rit := GREATEST(0, coalesce(v_rit, 5));

  FOR p IN
    SELECT op.id, op.nome, pr.telefono
      FROM public.operatori_persone op
      JOIN public.operatori_promemoria pr ON pr.operatore_id = op.id
     WHERE op.attivo AND pr.attivo AND coalesce(trim(pr.telefono), '') <> ''
  LOOP
    SELECT o.inizio, o.fine INTO v_in, v_fi FROM public.dr7_orario_del_giorno(p.id, v_oggi) o;
    CONTINUE WHEN v_in IS NULL;

    v_ultimo := NULL;
    SELECT t.tipo INTO v_ultimo
      FROM public.timesheet_entries t
     WHERE t.operatore_id = p.id AND t.data = v_oggi
     ORDER BY t.timestamp DESC, t.created_at DESC
     LIMIT 1;

    IF v_ultimo IS NULL
       AND v_adesso >= v_in + make_interval(mins => v_rit)
       AND v_adesso <  v_in + make_interval(mins => v_rit) + interval '2 hours' THEN
      INSERT INTO public.promemoria_timbratura_inviati (operatore_id, data, tipo)
      VALUES (p.id, v_oggi, 'entrata') ON CONFLICT DO NOTHING;
      IF FOUND THEN
        r_operatore := p.id; r_nome := p.nome; r_telefono := p.telefono; r_tipo := 'entrata';
        r_ora := to_char(v_in AT TIME ZONE v_fuso, 'HH24:MI');
        RETURN NEXT;
      END IF;
    END IF;

    IF v_ultimo IS NOT NULL AND v_ultimo <> 'uscita'
       AND v_adesso >= v_fi + make_interval(mins => v_rit)
       AND v_adesso <  v_fi + make_interval(mins => v_rit) + interval '2 hours' THEN
      INSERT INTO public.promemoria_timbratura_inviati (operatore_id, data, tipo)
      VALUES (p.id, v_oggi, 'uscita') ON CONFLICT DO NOTHING;
      IF FOUND THEN
        r_operatore := p.id; r_nome := p.nome; r_telefono := p.telefono; r_tipo := 'uscita';
        r_ora := to_char(v_fi AT TIME ZONE v_fuso, 'HH24:MI');
        RETURN NEXT;
      END IF;
    END IF;
  END LOOP;

  DELETE FROM public.promemoria_timbratura_inviati WHERE data < v_oggi - 60;
END;
$$;
REVOKE ALL ON FUNCTION public.promemoria_timbratura_prendi() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promemoria_timbratura_prendi() TO service_role;

-- 6. Testi dei promemoria, modificabili in Messaggi di Sistema Pro ----------
INSERT INTO public.system_messages (message_key, label, description, message_body, is_enabled, is_automatic)
VALUES
  ('pro_promemoria_timbratura_entrata', 'Promemoria Timbratura Entrata',
   'All''operatore se all''inizio del suo orario non ha timbrato l''entrata (var: {nome}, {ora})',
   E'Ciao {nome}, il tuo orario di oggi inizia alle {ora} e non risulta ancora l''entrata.\n\nRicordati di timbrare da "I miei orari" nel gestionale.\n\nDR7',
   true, false),
  ('pro_promemoria_timbratura_uscita', 'Promemoria Timbratura Uscita',
   'All''operatore se alla fine del suo orario non ha timbrato l''uscita (var: {nome}, {ora})',
   E'Ciao {nome}, il tuo orario di oggi finiva alle {ora} e non risulta ancora l''uscita.\n\nSe hai finito, ricordati di timbrare l''uscita da "I miei orari" nel gestionale.\n\nDR7',
   true, false)
ON CONFLICT (message_key) DO NOTHING;

NOTIFY pgrst, 'reload schema';

-- Controllo: deve dare 'ok'.
SELECT CASE WHEN to_regclass('public.operatori_orari') IS NOT NULL
             AND to_regclass('public.straordinari_decisioni') IS NOT NULL
             AND (SELECT count(*) FROM public.system_messages
                   WHERE message_key LIKE 'pro_promemoria_timbratura_%') = 2
            THEN 'ok' ELSE 'controlla' END AS esito;

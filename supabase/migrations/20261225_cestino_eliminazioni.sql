-- 25/12/2026 (direzione): cestino delle eliminazioni. Prima di eliminare un
-- cliente il gestionale salva qui la copia completa; "Ripristina" nello storico
-- attivita' la rimette. Solo il server (service role) legge e scrive.
CREATE TABLE IF NOT EXISTS public.elementi_eliminati (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo            text NOT NULL,
  entity_id       uuid NOT NULL,
  etichetta       text,
  dati            jsonb NOT NULL,
  eliminato_da    text,
  eliminato_il    timestamptz NOT NULL DEFAULT now(),
  ripristinato_il timestamptz,
  ripristinato_da text
);
CREATE INDEX IF NOT EXISTS elementi_eliminati_entity_idx ON public.elementi_eliminati (tipo, entity_id, eliminato_il DESC);
ALTER TABLE public.elementi_eliminati ENABLE ROW LEVEL SECURITY;

SELECT 'ok' AS esito;

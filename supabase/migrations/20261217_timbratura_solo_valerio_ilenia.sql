-- 17/12/2026 (direzione): gli orari li corregge SOLO la direzione.
-- Il tag role:direzione / role:developer ce l'avevano anche Davide, Michele e
-- Salvatore, e un superadmin puo' assegnarlo a chiunque: per gli orari i tag
-- non contano piu', valgono solo questi account.
-- Stesso elenco di puoCorreggereOrari() in src/utils/timbratura.ts.
CREATE OR REPLACE FUNCTION public.dr7_corregge_orari()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT lower(coalesce(auth.jwt() ->> 'email', '')) IN
    ('valerio@dr7.app', 'ilenia@dr7.app', 'ophe@dr7.app');
$$;

-- Controllo: deve dare solo_elenco = true.
SELECT pg_get_functiondef('public.dr7_corregge_orari()'::regprocedure) NOT LIKE '%role:%' AS solo_elenco;

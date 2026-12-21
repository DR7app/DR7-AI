-- 21/12/2026 (direzione): promozione "Ricarica Wallet".
-- Esempio: "DR7 Wallet Christmas Edition: ricarichi 20.000, ricevi 55.000".
-- Una promozione puo' essere:
--   - 'noleggio'        : prezzo al giorno su veicoli e date (come finora);
--   - 'ricarica_wallet' : il cliente paga ricarica_importo e riceve
--                         ricarica_credito nel wallet, in automatico.
-- Niente veicoli ne' date di noleggio per la ricarica. Il bonus lo accredita
-- il server solo se l'incasso Nexi e' esattamente ricarica_importo
-- (netlify/functions/utils/ricaricaWallet.js del sito).
-- Si puo' rieseguire.

BEGIN;

ALTER TABLE public.promozioni
  ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT 'noleggio',
  ADD COLUMN IF NOT EXISTS ricarica_importo NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS ricarica_credito NUMERIC(12,2);

ALTER TABLE public.promozioni ALTER COLUMN noleggio_dal DROP NOT NULL;
ALTER TABLE public.promozioni ALTER COLUMN noleggio_al DROP NOT NULL;

ALTER TABLE public.promozioni DROP CONSTRAINT IF EXISTS promozioni_tipo_chk;
ALTER TABLE public.promozioni ADD CONSTRAINT promozioni_tipo_chk CHECK (
  (tipo = 'noleggio' AND noleggio_dal IS NOT NULL AND noleggio_al IS NOT NULL)
  OR (tipo = 'ricarica_wallet' AND coalesce(ricarica_importo, 0) > 0
      AND coalesce(ricarica_credito, 0) >= ricarica_importo)
);

-- Ricariche gia' pagate con questa promozione (per i posti limitati).
CREATE OR REPLACE FUNCTION public.promozione_ricariche_usate(p_promo_id UUID)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*)::int
    FROM public.credit_wallet_purchases w
   WHERE w.package_id = 'promo:' || p_promo_id::text
     AND lower(coalesce(w.payment_status, '')) IN ('succeeded', 'completed', 'paid');
$$;
GRANT EXECUTE ON FUNCTION public.promozione_ricariche_usate(UUID) TO anon, authenticated;

-- I posti di una promozione: prenotazioni per il noleggio, ricariche pagate
-- per la ricarica. Stessa firma di prima: il sito non cambia chiamata.
CREATE OR REPLACE FUNCTION public.promozione_posti_usati(p_promo_id UUID)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN (SELECT tipo FROM public.promozioni WHERE id = p_promo_id) = 'ricarica_wallet'
      THEN public.promozione_ricariche_usate(p_promo_id)
    ELSE (SELECT count(*)::int
            FROM public.bookings b
           WHERE b.booking_details ->> 'promo_id' = p_promo_id::text
             AND lower(coalesce(b.status, '')) NOT IN ('cancelled', 'annullata', 'rejected'))
  END;
$$;
GRANT EXECUTE ON FUNCTION public.promozione_posti_usati(UUID) TO anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

SELECT CASE WHEN count(*) = 3 THEN 'ok' ELSE 'controlla colonne' END AS esito
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'promozioni'
   AND column_name IN ('tipo', 'ricarica_importo', 'ricarica_credito');

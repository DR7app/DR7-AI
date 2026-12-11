-- ============================================================================
-- PAGAMENTO A RATE: UNA PRATICA PER CLIENTE (11/12/2026, direzione)
-- ============================================================================
-- Il numero di pratica (e il riferimento DR7-MIT-...) e' del CLIENTE, non del
-- singolo piano: tutti i piani dello stesso cliente hanno lo stesso numero.
-- Un cliente nuovo prende il numero dopo. Il cliente e' quello della
-- prenotazione (booking_details.customer.customerId / .id / customer_id).
-- Cambia carta vale per tutta la pratica del cliente.
-- Si puo' rilanciare.
-- ============================================================================

ALTER TABLE public.booking_rate_piani ADD COLUMN IF NOT EXISTS customer_id UUID;
CREATE INDEX IF NOT EXISTS idx_booking_rate_piani_customer ON public.booking_rate_piani(customer_id);

-- Il numero non e' piu' unico per riga: e' condiviso dai piani del cliente.
ALTER TABLE public.booking_rate_piani DROP CONSTRAINT IF EXISTS booking_rate_piani_numero_pratica_key;

-- Cliente dei piani gia' creati, dalla loro prenotazione.
UPDATE public.booking_rate_piani p
SET customer_id = NULLIF(COALESCE(
      b.booking_details->'customer'->>'customerId',
      b.booking_details->'customer'->>'id',
      b.booking_details->>'customer_id'), '')::uuid
FROM public.bookings b
WHERE b.id = p.booking_id AND p.customer_id IS NULL
  AND COALESCE(b.booking_details->'customer'->>'customerId', b.booking_details->'customer'->>'id', b.booking_details->>'customer_id')
      ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

-- Piani gia' creati: ogni cliente tiene il suo numero piu' basso.
UPDATE public.booking_rate_piani p
SET numero_pratica = m.primo
FROM (SELECT customer_id, MIN(numero_pratica) AS primo FROM public.booking_rate_piani
      WHERE customer_id IS NOT NULL GROUP BY customer_id) m
WHERE p.customer_id = m.customer_id AND p.numero_pratica <> m.primo;

-- Il prossimo cliente nuovo prende il numero subito dopo il piu' alto in uso.
SELECT setval('public.booking_rate_pratica_seq',
              COALESCE((SELECT MAX(numero_pratica) FROM public.booking_rate_piani), 0) + 1, false);

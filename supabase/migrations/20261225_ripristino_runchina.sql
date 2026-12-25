-- 25/12/2026 — Ripristino della scheda cliente di Massimo Runchina, eliminata per
-- errore dal tab Clienti. Stesso id di prima (3d9e3a33-...), cosi' preventivi e
-- collegamenti esistenti tornano a puntare alla scheda. Dati ricostruiti dalle sue
-- prenotazioni (ultima del 23/12) e dal suo account del sito. Prenotazioni e
-- wallet non erano stati toccati. Le carte Nexi tornano sulla scheda da sole
-- all'apertura del tab Nexi (abbinamento per user_id/email).

INSERT INTO public.customers_extended (
  id, user_id, tipo_cliente, nome, cognome, codice_fiscale, email, telefono,
  indirizzo, numero_civico, codice_postale, cap, citta_residenza, provincia_residenza,
  citta, provincia, nazione, data_nascita, luogo_nascita, citta_nascita, provincia_nascita,
  sesso, patente, numero_patente, data_rilascio_patente, residency_zone, residence_status,
  notifications, marketing_consent, source, created_at, updated_at
) VALUES (
  '3d9e3a33-8762-421a-85d2-9078e543881a', '3b896d05-3d65-4819-a46a-ea9894343935',
  'persona_fisica', 'Massimo', 'Runchina', 'RNCMSM69A01B354F',
  'massimorunchina69@gmail.com', '393496435070',
  'Via Francesco Salaris', '17', '09128', '09128', 'Cagliari', 'CA',
  'Cagliari', 'CA', 'Italia', '1969-01-01', 'Cagliari', 'Cagliari', 'CA',
  'M', 'U1X625261G', 'U1X625261G', '1987-04-10', 'RESIDENTE_CA', 'residente',
  '{"newsletter": true, "specialOffers": true, "marketingConsent": true, "bookingConfirmations": true}'::jsonb,
  true, 'admin', '2025-12-03T19:38:40Z', now()
)
ON CONFLICT (id) DO NOTHING;

-- Cauzioni delle sue prenotazioni rimaste senza cliente dopo l'eliminazione.
UPDATE public.cauzioni c
   SET cliente_id = '3d9e3a33-8762-421a-85d2-9078e543881a'
 WHERE c.cliente_id IS NULL
   AND c.riferimento_contratto_id IN (
     SELECT id FROM public.bookings WHERE user_id = '3b896d05-3d65-4819-a46a-ea9894343935');

SELECT id, nome, cognome, codice_fiscale, email, telefono
  FROM public.customers_extended
 WHERE id = '3d9e3a33-8762-421a-85d2-9078e543881a';

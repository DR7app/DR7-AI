-- PAGAMENTO A RATE: messaggio Pro "Cambio carta rate" (11/12/2026, direzione).
-- Parte quando dal gestionale si chiede al cliente una nuova carta per le rate:
-- link Nexi di verifica a 0 euro. Testo modificabile in Messaggi di Sistema Pro > Pagamenti.
-- Si puo' rilanciare.
INSERT INTO public.system_messages
  (message_key, label, description, message_body, is_automatic, is_enabled, include_header, send_email,
   target_service_type, recipient_mode, handled_events)
SELECT 'pro_rata_cambio_carta',
       'Cambio carta rate',
       'WhatsApp al cliente con il link di verifica a 0 euro per registrare la nuova carta delle rate. Token: {customer_name}, {nome}, {link}, {riferimento}',
       E'Gentile {customer_name},\n\nper aggiornare la carta di pagamento delle rate può utilizzare questo link: {link}\n\nNon verrà addebitato alcun importo: la carta viene solo verificata e registrata.\n\nGrazie, DR7.',
       false, true, false, false, 'all', 'customer', ARRAY['rata_cambio_carta']::text[]
WHERE NOT EXISTS (SELECT 1 FROM public.system_messages WHERE message_key = 'pro_rata_cambio_carta');

-- 23/12/2026 (direzione): link verifica carta a 0 euro dalla scheda cliente.
-- Messaggio WhatsApp modificabile in Messaggi di Sistema Pro.
INSERT INTO public.system_messages (message_key, label, description, message_body, is_enabled, is_automatic)
VALUES (
  'pro_verifica_carta',
  'Verifica carta (link a 0 euro)',
  'Clienti > Gestisci > Link verifica carta. Variabili: {nome}, {nome_cliente}, {link}, {ore}.',
  E'Ciao {nome},\n\nper completare la tua pratica DR7 ti chiediamo di verificare la carta da questo link sicuro Nexi:\n{link}\n\nNon viene addebitato nulla e non viene bloccato nessun importo: serve solo a confermare che la carta e'' attiva. Il link vale {ore} ore.\n\nDR7',
  true,
  false
)
ON CONFLICT (message_key) DO NOTHING;

SELECT 'ok' AS esito, count(*) AS messaggio FROM public.system_messages WHERE message_key = 'pro_verifica_carta';

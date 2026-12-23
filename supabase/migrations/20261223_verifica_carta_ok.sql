-- 23/12/2026 (direzione, vocale 22:15): messaggio al cliente quando la verifica
-- della carta a 0 euro va a buon fine. Modificabile in Messaggi di Sistema Pro.
INSERT INTO public.system_messages (message_key, label, description, message_body, is_enabled, is_automatic)
VALUES (
  'pro_verifica_carta_ok',
  'Verifica carta riuscita',
  'Arriva da solo quando la verifica della carta va a buon fine. Variabili: {nome}, {nome_cliente}.',
  E'Gentile Cliente,\n\nla informiamo che la verifica della sua carta di credito è avvenuta con esito positivo.\n\nLa ringraziamo per la collaborazione.\n\nDR7 S.p.A.',
  true,
  true
)
ON CONFLICT (message_key) DO NOTHING;

SELECT 'ok' AS esito, count(*) AS messaggio FROM public.system_messages WHERE message_key = 'pro_verifica_carta_ok';

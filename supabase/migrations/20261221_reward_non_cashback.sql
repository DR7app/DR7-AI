-- 21/12/2026 (direzione): "reward, non cashback". Cambia solo i TESTI che
-- vedono clienti e staff; chiavi e id (es. id 'cashback', reference_type)
-- restano uguali. Si puo' rieseguire.
CREATE OR REPLACE FUNCTION pg_temp.dr7_reward(t TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(regexp_replace(t,
    '\mCashback\M(?![_"\-.])', 'Reward', 'g'),
    '\mcashback\M(?![_"\-.])', 'reward', 'g');
$$;

-- Testi del sito salvati dal CMS (Membership, DR7 Club, condizioni).
UPDATE public.centralina_pro_config
   SET config = jsonb_set(config, '{site_copy}', pg_temp.dr7_reward((config->'site_copy')::text)::jsonb)
 WHERE config ? 'site_copy' AND (config->'site_copy')::text ~ '\m[Cc]ashback\M(?![_"\-.])';

-- Messaggi automatici (es. ingresso DR7 Club).
UPDATE public.system_messages
   SET message_body = pg_temp.dr7_reward(message_body), updated_at = now()
 WHERE message_body ~ '\m[Cc]ashback\M(?![_"\-.])';
UPDATE public.system_messages
   SET email_subject = pg_temp.dr7_reward(email_subject)
 WHERE email_subject ~ '\m[Cc]ashback\M(?![_"\-.])';

-- Storico movimenti wallet che il cliente vede ("Cashback DR7 Club 3% ...").
UPDATE public.credit_transactions
   SET description = pg_temp.dr7_reward(description)
 WHERE description ~ '\m[Cc]ashback\M(?![_"\-.])';

SELECT 'ok' AS esito,
       (SELECT count(*) FROM public.credit_transactions WHERE description ~* '\mcashback\M') AS movimenti_ancora_cashback;

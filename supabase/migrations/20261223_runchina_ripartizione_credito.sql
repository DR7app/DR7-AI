-- 23/12/2026: ripartizione del wallet di Runchina (saldo 25.757,20).
-- Il 21/12 la ricarica da 25.000 + 700 e' stata inserita tutta come "incasso"
-- (admin_topup). In realta' pagati 10.000, il resto e' omaggio: credito che fa
-- interessi 10.000, bonus 15.757,20 (15.700 + i 57,20 che c'erano gia').
-- Il SALDO NON CAMBIA: si cambia solo la natura delle due righe (25.000 -> 10.000
-- incasso, 700 -> 15.700 omaggio, totale sempre 25.700). Poi gli interessi non
-- ancora accreditati dal 21/12 si ricalcolano su 10.000 (10 euro al giorno).
BEGIN;

WITH cliente AS (
  SELECT user_id FROM public.user_credit_balance WHERE round(balance::numeric, 2) = 25757.20
)
UPDATE public.credit_transactions t
   SET amount = 10000.00,
       description = 'Ricarica pagata (incasso) - promo Natale'
 WHERE t.user_id IN (SELECT user_id FROM cliente)
   AND t.reference_type = 'admin_topup' AND t.amount = 25000.00
   AND t.created_at::date = DATE '2026-12-21';

WITH cliente AS (
  SELECT user_id FROM public.user_credit_balance WHERE round(balance::numeric, 2) = 25757.20
)
UPDATE public.credit_transactions t
   SET amount = 15700.00,
       reference_type = 'admin_bonus',
       description = 'Bonus promo Natale (omaggio)'
 WHERE t.user_id IN (SELECT user_id FROM cliente)
   AND t.reference_type = 'admin_topup' AND t.amount = 700.00
   AND t.created_at::date = DATE '2026-12-21';

WITH cliente AS (
  SELECT user_id FROM public.user_credit_balance WHERE round(balance::numeric, 2) = 25757.20
)
UPDATE public.wallet_interest_accruals a
   SET principal_eur = 10000.00, accrual_eur = 10.0000
 WHERE a.user_id IN (SELECT user_id FROM cliente)
   AND a.paid_out_at IS NULL
   AND a.accrual_date >= DATE '2026-12-21';

COMMIT;

-- Controllo: saldo invariato, 10.000 incasso + 15.700 omaggio, interessi del mese.
WITH cliente AS (
  SELECT user_id, balance FROM public.user_credit_balance WHERE round(balance::numeric, 2) = 25757.20
)
SELECT c.balance AS saldo,
       (SELECT string_agg(t.reference_type || ' ' || t.amount, ' + ') FROM public.credit_transactions t
         WHERE t.user_id = c.user_id AND t.created_at::date = DATE '2026-12-21' AND t.transaction_type = 'credit') AS righe_21_12,
       (SELECT sum(a.accrual_eur) FROM public.wallet_interest_accruals a
         WHERE a.user_id = c.user_id AND a.paid_out_at IS NULL) AS interessi_in_attesa
  FROM cliente c;

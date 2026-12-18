-- 18/12/2026 (direzione): cartelle come su dr7trust.com nella tab DR7 Trust e
-- nella tab Contratti: Non firmati, Firmati, Bozza, Cestino, Inviati, Firmati da me.
--
-- 1) signature_requests: chi l'ha inviata (email dello staff) e il cestino.
--    Nel cestino una richiesta non firmata passa a 'cancelled' (il link non
--    funziona piu' e i promemoria si fermano); lo stato di prima resta in
--    cestino_stato_prima e torna com'era con Ripristina.
-- 2) contratti_cartella: una riga per contratto con lo stato della firma
--    (bozza = mai inviato, inviato = in attesa di firma, firmato) e il cestino.
--    Tabella a parte e non colonne su contracts: aggiornare 6000 contratti
--    avrebbe cambiato il loro updated_at, che ordina l'elenco.
--    La tengono aggiornata i trigger qui sotto; nessun codice la scrive a parte
--    il cestino (staff).

-- ---------------------------------------------------------------- 1
alter table public.signature_requests
  add column if not exists inviato_da_email text,
  add column if not exists cestino_at timestamptz,
  add column if not exists cestino_stato_prima text;

create index if not exists signature_requests_inviato_da_idx on public.signature_requests (lower(inviato_da_email));
create index if not exists signature_requests_cestino_idx on public.signature_requests (cestino_at) where cestino_at is not null;

-- Mittenti gia' noti: la tab DR7 Trust li scriveva nel registro attivita'.
update public.signature_requests s
   set inviato_da_email = lower(l.admin_email)
  from public.admin_activity_log l
 where l.action = 'send_trustera_document'
   and l.entity_id = s.id::text
   and l.admin_email is not null
   and s.inviato_da_email is null;

-- ---------------------------------------------------------------- 2
create table if not exists public.contratti_cartella (
  contract_id uuid primary key references public.contracts(id) on delete cascade,
  stato_firma text not null default 'bozza' check (stato_firma in ('bozza', 'inviato', 'firmato')),
  cestino_at timestamptz,
  cestino_da text
);
create index if not exists contratti_cartella_stato_idx on public.contratti_cartella (stato_firma);

alter table public.contratti_cartella enable row level security;
drop policy if exists "Staff gestisce contratti_cartella" on public.contratti_cartella;
create policy "Staff gestisce contratti_cartella"
  on public.contratti_cartella for all to authenticated
  using (public.dr7_is_staff()) with check (public.dr7_is_staff());
revoke all on public.contratti_cartella from anon;

create or replace function public.stato_firma_contratto(p_id uuid, p_booking uuid, p_signed_pdf text)
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select case
    when exists (
      select 1 from public.signature_requests s
       where (s.contract_id = p_id or (p_booking is not null and s.booking_id = p_booking))
         and s.status in ('pending', 'otp_sent', 'otp_verified', 'expired')
         and s.cestino_at is null
    ) then 'inviato'
    when p_signed_pdf is not null or exists (
      select 1 from public.signature_requests s
       where (s.contract_id = p_id or (p_booking is not null and s.booking_id = p_booking))
         and s.status = 'signed'
    ) then 'firmato'
    else 'bozza'
  end
$$;

create or replace function public.aggiorna_cartella_contratti(p_contract uuid, p_booking uuid, p_esci_dal_cestino boolean)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  insert into public.contratti_cartella (contract_id, stato_firma)
  select c.id, public.stato_firma_contratto(c.id, c.booking_id, c.signed_pdf_url)
    from public.contracts c
   where c.id = p_contract or (p_booking is not null and c.booking_id = p_booking)
  on conflict (contract_id) do update
     set stato_firma = excluded.stato_firma,
         cestino_at = case when p_esci_dal_cestino then null else contratti_cartella.cestino_at end,
         cestino_da = case when p_esci_dal_cestino then null else contratti_cartella.cestino_da end;
end;
$$;

-- Ogni richiesta di firma nuova o cambiata ricalcola i contratti collegati.
-- Un nuovo invio tira fuori il contratto dal cestino.
create or replace function public.trg_cartella_da_firma()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform public.aggiorna_cartella_contratti(old.contract_id, old.booking_id, false);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform public.aggiorna_cartella_contratti(new.contract_id, new.booking_id, tg_op = 'INSERT');
  end if;
  return null;
end;
$$;

drop trigger if exists trg_cartella_da_firma on public.signature_requests;
create trigger trg_cartella_da_firma
  after insert or delete or update of status, cestino_at, contract_id, booking_id
  on public.signature_requests
  for each row execute function public.trg_cartella_da_firma();

-- Contratto nuovo, firmato o rigenerato (pdf nuovo = esce dal cestino).
create or replace function public.trg_cartella_da_contratto()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  perform public.aggiorna_cartella_contratti(
    new.id, null,
    tg_op = 'UPDATE' and new.pdf_url is distinct from old.pdf_url
  );
  return null;
end;
$$;

drop trigger if exists trg_cartella_da_contratto on public.contracts;
create trigger trg_cartella_da_contratto
  after insert or update of signed_pdf_url, booking_id, pdf_url
  on public.contracts
  for each row execute function public.trg_cartella_da_contratto();

-- Tutti i contratti di oggi.
insert into public.contratti_cartella (contract_id, stato_firma)
select c.id, public.stato_firma_contratto(c.id, c.booking_id, c.signed_pdf_url)
  from public.contracts c
on conflict (contract_id) do update set stato_firma = excluded.stato_firma;

-- Controllo: quanti contratti per cartella, e richieste con mittente.
select stato_firma, count(*) as contratti from public.contratti_cartella group by stato_firma
union all
select 'richieste con mittente', count(*) from public.signature_requests where inviato_da_email is not null;

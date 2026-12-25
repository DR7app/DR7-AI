import { getEmailFrom } from './utils/emailFrom';
import { testoCauzione } from './utils/cauzioneVeicolo';
import type { Handler, HandlerResponse } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import { getMessageTemplate, resolveKeyForContext } from './utils/messageTemplates';
import { langFromPhone, translateText } from './utils/i18n';
// System Control: un messaggio non partito diventa un'operazione ripetibile
// dal pannello. `automatica: false` di proposito — un ritentativo automatico
// rischierebbe di mandare due volte lo stesso messaggio al cliente.
import { registraEvento, accodaOperazione, segnaChiamata, funzioneFerma, businessDaServiceType, chiudiOperazione, impronta, sanifica } from './utils/systemControl';
import { buildReviewRecipients } from './utils/reviewRecipients';
import { classificaRispostaGreenApi, classificaEccezioneGreenApi, leggiCorpo, reinvioAutomaticoSicuro, reinvioScaduto, rigaLogWhatsapp, REINVIO_SCADE_ORE, type EsitoGreenApi } from './utils/esitoGreenApi';

const GREEN_API_INSTANCE_ID = process.env.GREEN_API_INSTANCE_ID;
const GREEN_API_TOKEN = process.env.GREEN_API_TOKEN;
const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "";
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

// ── Optional email channel (Messaggi Pro toggle "Invia anche via email") ──
function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function wrapAsEmailHtml(plainText: string): string {
  const withBreaks = escapeHtml(plainText).replace(/\n/g, '<br>');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1d1d1f;">
<div style="max-width:600px;margin:24px auto;background:#fff;border-radius:12px;padding:32px;box-shadow:0 2px 8px rgba(0,0,0,0.04);">
<div style="font-size:14px;line-height:1.6;">${withBreaks}</div>
<div style="margin-top:24px;padding-top:16px;border-top:1px solid #e5e5ea;font-size:12px;color:#6e6e73;">DR7 &mdash; Cagliari</div>
</div>
</body></html>`;
}

async function sendEmailViaResend(to: string, subject: string, html: string, business = '*'): Promise<{ ok: boolean; error?: string }> {
  // Interruttore System Control: e-mail spente = copia e-mail non inviata.
  const fermaEmail = await funzioneFerma('invio_email', business);
  if (fermaEmail) {
    console.warn('[send-whatsapp-notification] invio saltato: ' + fermaEmail);
    return { ok: false, error: fermaEmail };
  }
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { ok: false, error: 'RESEND_API_KEY missing' };
  // Mittente scelto in Centralina Pro > Gestione PEC & Email (con ripiego
  // sulla variabile d'ambiente e poi sul valore storico).
  const fromAddress = await getEmailFrom('DR7 <noreply@dr7.app>');
  try {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: fromAddress, to: [to], subject, html }),
    });
    if (!resp.ok) {
      const errText = await resp.text();
      return { ok: false, error: `Resend ${resp.status}: ${errText}` };
    }
    return { ok: true };
  } catch (e: unknown) {
    return { ok: false, error: e instanceof Error ? e.message : 'unknown error' };
  }
}

/**
 * Sends WhatsApp notification using Green API
 * Used for admin panel notifications
 */

/**
 * Messaggi TRANSAZIONALI: il filtro "Tipo servizio" non si applica.
 *
 * Un link di pagamento e' un link di pagamento, un contratto e' un contratto:
 * non cambiano da un business all'altro, e l'operatore che li manda ha gia'
 * deciso. Il filtro target_service_type esiste per impedire che un messaggio
 * automatico pensato per il Noleggio Terra parta su un lavaggio — ha senso sul
 * marketing e sulle conferme, non su un documento che il cliente STA
 * aspettando.
 *
 * Il difetto era proprio questo: i template nati per Terra erano su 'rental',
 * quindi il link di pagamento di una prenotazione Mare veniva scartato in
 * silenzio. E l'opzione "Mare" nemmeno esisteva nel menu, quindi non c'era modo
 * di correggerlo dall'interfaccia.
 */
const CHIAVI_TRANSAZIONALI = new Set([
  'payment_link_customer', 'pro_richiesta_pagamento',
  'sollecito_pagamento',
  'rata_non_addebitata', 'pro_rata_non_addebitata', 'rata_promemoria', 'pro_rata_promemoria', 'rata_cambio_carta', 'pro_rata_cambio_carta', 'rata_carta_aggiornata', 'pro_rata_carta_aggiornata',
  'signature_request_link', 'document_signature_link', 'signature_otp_whatsapp',
  'invoice_pdf_whatsapp', 'penalty_invoice_pdf_whatsapp',
  'deposit_request_customer', 'deposit_return_iban',
  'referral_otp_whatsapp',
]);
function saltaFiltroServizio(chiave?: string | null, risolta?: string | null): boolean {
  return CHIAVI_TRANSAZIONALI.has(String(chiave || '')) || CHIAVI_TRANSAZIONALI.has(String(risolta || ''));
}

const inviaUno: Handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      body: JSON.stringify({ message: 'Method Not Allowed' }),
    };
  }

  const body = JSON.parse(event.body || '{}');
  // 01/10/2026: ripresa dal System Control. Il payload in coda e' sanificato
  // (max 60 chiavi per oggetto, campi "sensibili" mascherati): la riga
  // bookings ne ha piu' di 100, quindi la prenotazione si rilegge dal
  // database. I campi del chiamante restano, quelli veri hanno la precedenza.
  if (body?.systemControlRetry === true && body?.booking?.id && SUPABASE_URL && SUPABASE_SERVICE_KEY) {
    try {
      const { data: fresca } = await createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)
        .from('bookings').select('*').eq('id', body.booking.id).maybeSingle();
      if (fresca) body.booking = { ...body.booking, ...fresca };
    } catch (e) {
      console.warn('[send-whatsapp] rilettura prenotazione per la ripresa non riuscita:', e);
    }
  }
  const { booking, type, customPhone, skipHeader, templateKey, templateVars } = body;
  // 09/11/2026: invio chiamato dalla coda degli invii massivi
  // (send-whatsapp-campaign-chunk). Vedi il ramo di errore Green API.
  const daCodaMassiva = body?.codaInviiMassivi === true;
  // Accept both 'message' and 'customMessage' for flexibility
  const customMessage = body.customMessage || body.message;
  // Optional override: caller can force a specific Pro template key (used by
  // process-scheduled-system-messages-cron and triggerSystemMessageEvent for
  // custom pro_custom_* templates that wouldn't be picked by service_type).
  const explicitMessageKey: string | undefined = body.messageKey;

  // Check if Green API is configured
  if (!GREEN_API_INSTANCE_ID || !GREEN_API_TOKEN) {
    console.error('Green API not configured. Set GREEN_API_INSTANCE_ID and GREEN_API_TOKEN in environment variables.');
    return {
      statusCode: 500,
      body: JSON.stringify({ message: 'Green API not configured' }),
    };
  }

  let message = '';
  // STRICT recipient resolution. Exactly ONE of:
  //   - `customPhone`        → explicit phone (customer alerts, manual sends)
  //   - `notifyAdmin: true`  → opt-in admin notification (resolves to
  //                             centralina_pro_config.notifications.admin_whatsapp_phone
  //                             via getAdminNotificationPhone())
  // No silent fallback to admin (caused 2026-05-13 08:52 spam) and no fallback
  // to booking.customer_phone (caused 2026-05-13 10:17 duplicate-confirm
  // incident — admin notifications ended up on the customer's phone). Callers
  // that want admin MUST pass `notifyAdmin: true` so the intent is explicit.
  const wantsAdmin = body?.notifyAdmin === true;
  let resolvedPhone = (customPhone || '').toString().trim();
  if (!resolvedPhone && wantsAdmin) {
    const { getAdminNotificationPhone } = await import('./utils/notificationPhone');
    resolvedPhone = (await getAdminNotificationPhone()).toString().trim();
  }
  if (!resolvedPhone) {
    console.warn('[send-whatsapp] No recipient phone (no customPhone, no notifyAdmin) — skipping send. templateKey=', templateKey, 'messageKey=', explicitMessageKey);
    return {
      statusCode: 200,
      body: JSON.stringify({
        message: 'No recipient phone — notification skipped',
        success: true,
        skipped: true,
        reason: 'no_recipient_phone',
      }),
    };
  }
  // 2026-08-14: il numero non veniva ripulito MAI e finiva cosi' com'e' dentro
  // `chatId`. Un numero salvato con il '+', con spazi, con parentesi, oppure
  // incollato da iPhone/Android — che antepone un LEFT-TO-RIGHT OVERRIDE
  // U+202D invisibile — produce un chatId che WhatsApp non riconosce. Green
  // API risponde comunque con un idMessage, quindi il gestionale annunciava
  // "messaggio inviato" e il cliente non riceveva niente: nessun errore,
  // nessun log, nessun modo di accorgersene.
  let targetPhone = resolvedPhone.replace(/\D/g, '');
  // Prefisso internazionale scritto come 00: 0039340... -> 39340...
  if (targetPhone.startsWith('00')) targetPhone = targetPhone.substring(2);
  // Numero italiano senza prefisso (10 cifre): si antepone 39. NON si tocca
  // un numero estero (es. francese 336..., 11 cifre), che e' gia' completo.
  if (targetPhone.length === 10) targetPhone = '39' + targetPhone;
  if (targetPhone.length < 8) {
    console.error('[send-whatsapp] numero inutilizzabile dopo la pulizia:', JSON.stringify(resolvedPhone), '->', targetPhone);
    return {
      statusCode: 200,
      body: JSON.stringify({
        success: false,
        skipped: true,
        reason: 'invalid_phone',
        message: `Numero non valido: "${resolvedPhone}"`,
      }),
    };
  }
  // Track the resolved Pro key so we can look up the email toggle after WhatsApp send.
  let usedTemplateKey: string | null = null;

  // Template key support: load template from system_messages and apply variables
  if (templateKey && !customMessage) {
    try {
      const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

      // Route legacy key → Pro key (Messaggi di Sistema Pro is the only source).
      // Passa serviceType nel context così il resolver, in caso di conflitto
      // (più template che claimano lo stesso evento), preferisce quello con
      // target_service_type matchante il booking corrente.
      const resolvedKey = await resolveKeyForContext(templateKey, { serviceType: booking?.service_type ?? undefined });
      if (resolvedKey === null) {
        console.log(`[send-whatsapp] No Pro template mapped for "${templateKey}" — skipping send`);
        return {
          statusCode: 200,
          body: JSON.stringify({
            message: `No Pro template mapped for "${templateKey}" — skipped`,
            success: true,
            skipped: true,
            reason: 'pro_template_unavailable',
          }),
        };
      }

      // 2026-05-19 HARDENING: rifiuta SEMPRE l'invio se il resolver torna una
      // chiave legacy (presente in OLD_TO_PRO). I template legacy esistono solo
      // come alias di routing — il loro body non deve mai partire. Se questo
      // controllo scatta, c'è un bug nella mappatura admin / Programmazione.
      // Loggiamo forte cosi' direzione vede subito in console / Netlify logs.
      const { OLD_TO_PRO: LEGACY_KEYS } = await import('../../src/utils/proTemplateRouting');
      if (Object.prototype.hasOwnProperty.call(LEGACY_KEYS, resolvedKey)) {
        console.error(`[send-whatsapp] BLOCKED legacy template send "${resolvedKey}" (caller passed templateKey=${templateKey}). Legacy templates are routing aliases only — assegna l'evento a un pro_* in Messaggi di Sistema Pro > Programmazione.`);
        return {
          statusCode: 200,
          body: JSON.stringify({
            message: `Legacy template "${resolvedKey}" blocked — only pro_* templates can fire`,
            success: true,
            skipped: true,
            reason: 'legacy_template_blocked',
          }),
        };
      }

      const { data: tpl } = await sb
        .from('system_messages')
        .select('message_body, include_header, is_enabled, target_service_type')
        .eq('message_key', resolvedKey)
        .maybeSingle();

      usedTemplateKey = resolvedKey;

      if (tpl && tpl.is_enabled === false) {
        console.log(`[send-whatsapp] Template "${resolvedKey}" is disabled — skipping send`);
        return {
          statusCode: 200,
          body: JSON.stringify({
            message: `Template "${resolvedKey}" is disabled — notification skipped`,
            success: true,
            skipped: true,
            reason: 'template_disabled'
          }),
        };
      }

      // target_service_type guard: BUG FIX 2026-05. Prima questo filtro
      // era applicato SOLO dal cron `process-scheduled-system-messages-cron`.
      // I template fired da event-callback (rental_new_customer,
      // carwash_new_customer, ecc.) lo ignoravano completamente, quindi
      // impostare "Solo Noleggio" su un template non impediva l'invio per
      // bookings lavaggio/meccanica. Adesso lo controlliamo qui per
      // qualunque path d'invio basato su template_key.
      if (tpl && tpl.target_service_type && tpl.target_service_type !== 'all'
          && !saltaFiltroServizio(templateKey, resolvedKey)) {
        const tplSvc = String(tpl.target_service_type).toLowerCase();
        const bookingSvc = String(booking?.service_type || 'rental').toLowerCase();
        // 'rental' è il default per i booking senza service_type esplicito.
        // 'prime_wash' è l'umbrella che racchiude car_wash + mechanical —
        // stesso semantic della cron filter in triggerSystemMessageEvent.ts.
        // 2026-08-10: prima QUALSIASI service_type diverso da car_wash /
        // mechanical veniva schiacciato su 'rental'. Un template limitato a
        // "Solo Mare" non poteva quindi matchare nulla: le prenotazioni barca
        // risultavano 'rental' e il guard le scartava. Mare, Aria e Soggiorni
        // ora conservano la propria identita'.
        const normalised = bookingSvc === 'mechanical_service' ? 'mechanical'
          : bookingSvc === 'car_wash' ? 'car_wash'
          : bookingSvc === 'mechanical' ? 'mechanical'
          : bookingSvc === 'boat_rental' ? 'boat_rental'
          : bookingSvc === 'heli_rental' ? 'heli_rental'
          : bookingSvc === 'stay_rental' ? 'stay_rental'
          : 'rental';
        const matches =
          tplSvc === normalised
          || (tplSvc === 'car_wash' && normalised === 'car_wash')
          || (tplSvc === 'mechanical' && normalised === 'mechanical')
          || (tplSvc === 'rental' && normalised === 'rental')
          || (tplSvc === 'prime_wash' && (normalised === 'car_wash' || normalised === 'mechanical'));
        if (!matches) {
          console.log(`[send-whatsapp] Template "${resolvedKey}" target_service_type=${tplSvc} but booking is ${normalised} — skipping send`);
          return {
            statusCode: 200,
            body: JSON.stringify({
              message: `Template "${resolvedKey}" target_service_type=${tplSvc} doesn't match booking service ${normalised} — notification skipped`,
              success: true,
              skipped: true,
              reason: 'service_type_mismatch'
            }),
          };
        }
      }

      if (tpl?.message_body) {
        let rendered = tpl.message_body;

        // CUSTOM VARIABLES — pre-load all enabled rows from
        // system_message_variables and merge into templateVars (caller-provided
        // vars win on collision). Cosi' {address_main} / {promo_ferragosto} /
        // etc. definiti dall'admin si sostituiscono automaticamente in OGNI
        // template senza dover toccare i singoli body.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let mergedVars: Record<string, any> = {};
        try {
          const { data: customVars } = await sb
            .from('system_message_variables')
            .select('key, value, is_enabled')
            .eq('is_enabled', true);
          if (Array.isArray(customVars)) {
            for (const row of customVars) {
              const k = String((row as { key?: unknown }).key || '').trim();
              const v = String((row as { value?: unknown }).value ?? '');
              if (k) mergedVars[k] = v;
            }
          }
        } catch (e) {
          console.error('[send-whatsapp-notification] custom vars load failed (non-fatal):', e instanceof Error ? e.message : String(e));
        }
        // 2026-05-28: ALSO inject booking-derived vars so the templateKey
        // branch has the same placeholders as the legacy messageKey branch.
        // Bug: cancellation template used {custName}/{bookingRef} and they
        // came through as literal text (then stripped by the safety net),
        // leaving "Salve ," instead of "Salve Mario,".
        if (booking) {
          const customerName = booking.customer_name || booking.booking_details?.customer?.fullName || 'Cliente';
          const bookingShortId = booking.id ? String(booking.id).substring(0, 8).toUpperCase() : '';
          const bookingDerived: Record<string, string> = {
            nome: customerName.split(' ')[0],
            customer_name: customerName,
            cliente: customerName,
            custName: customerName,
            full_name: customerName,
            fullName: customerName,
            customer_email: booking.customer_email || booking.booking_details?.customer?.email || '',
            customer_phone: booking.customer_phone || booking.booking_details?.customer?.phone || '',
            booking_id: bookingShortId,
            booking_ref: bookingShortId,
            bookingRef: bookingShortId,
            ref: bookingShortId,
            reference: bookingShortId,
            codice: bookingShortId,
            vehicle_name: booking.vehicle_name || '',
            plate: booking.vehicle_plate || booking.booking_details?.vehicle?.plate || '',
            targa: booking.vehicle_plate || booking.booking_details?.vehicle?.plate || '',
            service_name: booking.service_name || booking.booking_details?.serviceName || booking.booking_details?.service_name || '',
            servizio: booking.service_name || booking.booking_details?.serviceName || '',
            // {autista} = primo nome dell'autista assegnato a ritiro/riconsegna.
            autista: (() => {
              const bd = booking.booking_details || {};
              // 2026-08-27: piu' autisti per tratto (autisti_ritiro/_riconsegna).
              // Le chiavi singole restano come mirror del primo autista, quindi
              // qui uniamo array e singoli e deduplichiamo per nome.
              const autArr = (v: any) => Array.isArray(v) ? v : (v ? [v] : []);
              const names = [
                ...autArr(bd.autisti_ritiro), ...autArr(bd.autisti_riconsegna),
                bd.autista_ritiro, bd.autista_riconsegna, bd.autista,
              ].filter(Boolean).map((a: any) => a?.full_name)
                .filter(Boolean)
                .map((n: string) => String(n).split(' ')[0]);
              return [...new Set(names)].join(' / ');
            })(),
          };
          // mergedVars stay authoritative (custom DB vars + caller templateVars)
          // — booking-derived only fills the gaps.
          for (const [k, v] of Object.entries(bookingDerived)) {
            if (mergedVars[k] === undefined || mergedVars[k] === '') mergedVars[k] = v;
          }
        }
        // Caller-provided vars overlay everything else.
        // 2026-05-29 BUG FIX: i caller passano chiavi GIA' tra graffe
        // (es. '{customer_name}', '{vehicle_name}', '{plate}') mentre le
        // booking-derived qui sopra usano chiavi NUDE ('customer_name', ...).
        // Con lo spread grezzo `{ ...mergedVars, ...templateVars }` le due
        // forme NON collidono, quindi restavano ENTRAMBE in mergedVars: nel
        // loop di sostituzione la chiave nuda (fallback 'Cliente' / '' perche'
        // il caller passa solo booking:{id,service_type}) veniva iterata PRIMA
        // e vinceva, azzerando nome cliente e targa nel messaggio di conferma
        // prenotazione. Normalizziamo le graffe della chiave cosi' il valore
        // reale del caller sovrascrive davvero il fallback booking-derived.
        if (templateVars && typeof templateVars === 'object') {
          for (const [k, v] of Object.entries(templateVars)) {
            const ck = String(k).replace(/^\s*\{+\s*|\s*\}+\s*$/g, '').trim();
            if (ck) mergedVars[ck] = v;
          }
        }
        if (Object.keys(mergedVars).length > 0) {
          // Normalise each key: strip optional leading/trailing braces and any
          // surrounding whitespace, then substitute EVERY wrapped form the
          // template may contain:
          //   {name}  {{name}}  { name }  (name)  ( name )  *{name}*
          // We support BOTH curly braces AND parentheses because admins
          // naturally write "(nome)" in Italian copy. Also handles callers
          // that pass bare keys (`'name'`) OR wrapped keys (`'{name}'`).
          //
          // Aliases: caller passes `customer_name` but Italian template
          // says `{nome}` (or vice versa) — we expand each var to its
          // common synonyms so neither side has to know the other's
          // convention. Prevents silent "Salve (nome)," leaks.
          const ALIASES: Record<string, string[]> = {
            customer_name: ['nome', 'cliente', 'fullName', 'full_name', 'firstName'],
            nome:          ['customer_name', 'cliente', 'fullName', 'full_name', 'firstName'],
            firstName:     ['nome', 'customer_name', 'cliente'],
            full_name:     ['customer_name', 'nome', 'cliente', 'fullName'],
            email:         ['customer_email'],
            customer_email:['email'],
            phone:         ['telefono', 'customer_phone'],
            customer_phone:['telefono', 'phone'],
            booking_id:    ['ref', 'reference', 'codice'],
          };
          const escRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const replaceFor = (key: string, value: string) => {
            // Se la variabile e' VUOTA e occupa una riga da sola (con bullet
            // "•", "-", "*", bold "*...*" o whitespace), elimina la riga
            // intera + il prefisso bullet. Cosi' "• {km_illimitati}" sparisce
            // pulito quando il booking non ha km illimitati.
            if (value === '') {
              rendered = rendered.replace(new RegExp(`^[ \\t]*[•\\-\\*]?[ \\t]*\\*?\\{\\{?\\s*${escRx(key)}\\s*\\}?\\}\\*?[ \\t]*\\n?`, 'gm'), '');
              rendered = rendered.replace(new RegExp(`^[ \\t]*[•\\-\\*]?[ \\t]*\\(\\s*${escRx(key)}\\s*\\)[ \\t]*\\n?`, 'gm'), '');
            }
            // {key}, {{key}}, ${key}, % key %  → all curly variants
            rendered = rendered.replace(new RegExp(`\\{\\{?\\s*${escRx(key)}\\s*\\}?\\}`, 'g'), value);
            // (key), ( key ) → parens variant (Italian admin templates)
            rendered = rendered.replace(new RegExp(`\\(\\s*${escRx(key)}\\s*\\)`, 'g'), value);
          };
          for (const [rawKey, val] of Object.entries(mergedVars)) {
            const cleanKey = String(rawKey).replace(/^\s*\{+\s*|\s*\}+\s*$/g, '').trim();
            if (!cleanKey) continue;
            const value = String(val ?? '');
            replaceFor(cleanKey, value);
            for (const alias of ALIASES[cleanKey] || []) replaceFor(alias, value);
          }
          // Safety net: qualunque placeholder {var} / {{var}} ancora presente
          // non era ne' costruito ne' definito in system_message_variables.
          // Rimuovi la riga se sta da sola, altrimenti sostituisci inline con
          // stringa vuota. Cosi' una variabile aggiunta alla legenda ma non
          // ancora popolata non finisce mai a video come "{nuova_var}" letterale.
          // Niente parens-cleanup qui: e' un alias opzionale e troppi testi
          // legittimi sono "(parola)" da preservare.
          //
          // 2026-05-30: regex piu' permissive sul contenuto del placeholder.
          // Prima `[a-zA-Z0-9_]+` lasciava passare letterali come `{vehicle name}`,
          // `{nome.utente}`, `{auto-targa}`. Ora cattura QUALSIASI carattere
          // non-`{}` lungo 1-60 char (evita di mangiare interi blocchi di
          // testo accidentalmente). Risolto in produzione: alcuni template
          // admin-edited usavano placeholder con punti/trattini e finivano
          // letterali nel messaggio al cliente.
          const PLACEHOLDER_INNER = '[^{}\\n]{1,60}'
          rendered = rendered
            .replace(new RegExp(`^[ \\t]*[•\\-\\*]?[ \\t]*\\*?\\{\\{?\\s*${PLACEHOLDER_INNER}\\s*\\}?\\}\\*?[ \\t]*\\n?`, 'gm'), '')
            .replace(new RegExp(`\\{\\{?\\s*${PLACEHOLDER_INNER}\\s*\\}?\\}`, 'g'), '');
          // Cleanup finale: collapse 3+ newlines into 2 (preserva paragraph
          // breaks legittimi, rimuove gli extra introdotti da vars vuote)
          rendered = rendered.replace(/\n{3,}/g, '\n\n').trim();
        }
        // OPT-IN wrapper: only attach header/footer when this specific
        // template's include_header is explicitly TRUE (no implicit default).
        if (tpl.include_header === true && !skipHeader) {
          const { data: wrapRows } = await sb
            .from('system_messages')
            .select('message_key, message_body, is_enabled')
            .in('message_key', ['pro_wrapper_header', 'pro_wrapper_footer']);
          const hdr = wrapRows?.find((w: any) => w.message_key === 'pro_wrapper_header' && w.is_enabled !== false)?.message_body || '';
          const ftr = wrapRows?.find((w: any) => w.message_key === 'pro_wrapper_footer' && w.is_enabled !== false)?.message_body || '';
          // 2026-05-29: dedup wrapper se il body contiene gia' header/footer.
          const norm = (s: string) => s.replace(/\*/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
          const nr = norm(rendered);
          const skipHdr = hdr && nr.startsWith(norm(hdr));
          const skipFtr = ftr && nr.endsWith(norm(ftr));
          rendered = [skipHdr ? '' : hdr, rendered, skipFtr ? '' : ftr].filter(Boolean).join('\n\n');
        }
        message = rendered;
      }
    } catch (e) {
      console.warn('[send-whatsapp] Template key lookup failed:', e);
    }
  }

  // Clean phone number - Green API format: 393457905205 (no + or spaces)
  // 2026-06-04: rimuovi TUTTO ciò che non è una cifra, non solo spazi/-/+/().
  // I numeri incollati portano spesso caratteri Unicode invisibili (es. il
  // mark direzionale U+202D/U+200E, zero-width space) che la vecchia regex
  // lasciava nel chatId: Green API rifiutava l'invio (errore 500 su un singolo
  // destinatario "che ha WhatsApp"). \D li elimina tutti, ovunque siano.
  targetPhone = targetPhone.replace(/\D/g, '');
  // Handle 00 international prefix (e.g., 00393921900763)
  if (targetPhone.startsWith('00')) {
    targetPhone = targetPhone.substring(2);
  }
  // 2026-05-30: REGOLA — un numero SENZA prefisso internazionale è ITALIANO.
  // I cellulari italiani iniziano con '3' e hanno 9-10 cifre (es. 3516880919,
  // 348399597). Se manca il country code (numero che inizia con '3' e non è
  // già un numero internazionale che inizia con 39 + lunghezza piena),
  // prependiamo '39'. Prima si gestiva SOLO il caso esatto di 10 cifre, quindi
  // un mobile italiano di altra lunghezza restava senza prefisso e Green API
  // non consegnava. NB: un vero italiano con prefisso è '39' + 9/10 cifre
  // (lunghezza 11/12); un numero di 10 cifre che inizia con '3' è SENZA
  // prefisso → va prefissato.
  if (/^3\d{8,9}$/.test(targetPhone)) {
    // 9-10 cifre, inizia con 3, nessun country code → mobile italiano
    targetPhone = '39' + targetPhone;
  } else if (targetPhone.length === 10) {
    // fallback storico: qualsiasi altro numero locale a 10 cifre → Italia
    targetPhone = '39' + targetPhone;
  }

  // Handle custom message (from admin lottery ticket sales, birthdays, etc.)
  if (message) {
    // Already set from templateKey — skip other branches
  } else if (customMessage) {
    message = customMessage;
  }
  // Booking notifications — body comes EXCLUSIVELY from Messaggi di Sistema Pro.
  // Template lookup happens further down in the `if (messageKey)` block.
  // If no Pro template resolves, the send is skipped there (no hardcoded fallback).
  else if (!booking) {
    return {
      statusCode: 400,
      body: JSON.stringify({ message: 'No valid data provided for notification' }),
    };
  }

  // Legacy hardcoded composition removed — body now comes exclusively from Messaggi di Sistema Pro.

  // ── Load message body from Messaggi di Sistema Pro ──
  // Determine the message key based on booking type
  // When customPhone is set, this is a CUSTOMER message — use _customer variant if available
  const isCustomerMessage = !!customPhone;
  let messageKey = '';
  if (explicitMessageKey) {
    // Caller has selected a specific Pro template (es. cron / trigger inline
    // dei Messaggi di Sistema Pro). Bypass derivazione da service_type.
    messageKey = explicitMessageKey;
  } else if (booking && !message) {
    // BUG FIX 2026-05-13: solo se Branch 1 (templateKey) NON ha gia' prodotto
    // un messaggio. Prima questa derivazione veniva SEMPRE eseguita quando
    // booking era truthy — anche dopo che il caller aveva passato un
    // templateKey esplicito risolto correttamente. Il risultato era che il
    // codice rieseguiva la risoluzione su una chiave derivata (es.
    // 'carwash_new_customer') e poi il guard target_service_type a riga 433
    // (strict equality, NO umbrella prime_wash → car_wash come Branch 1)
    // rigettava l'invio del template Prime Wash custom con
    // skipped: service_type_mismatch, anche se Branch 1 lo aveva accettato.
    const serviceType = booking.service_type;
    const isEdit = booking.isEdit;
    // 2026-08-10: Mare, Aria e Soggiorni hanno finalmente le loro chiavi.
    // Prima cadevano nell'`else` insieme al Noleggio Terra, quindi chi
    // prenotava una barca riceveva il messaggio della macchina — e la
    // direzione non aveva modo di scrivergli un testo diverso.
    if (serviceType === 'car_wash') {
      messageKey = isEdit ? 'carwash_modified' : (isCustomerMessage ? 'carwash_new_customer' : 'carwash_new');
    } else if (serviceType === 'mechanical') {
      messageKey = isEdit ? 'mechanical_modified' : (isCustomerMessage ? 'mechanical_new_customer' : 'mechanical_new');
    } else if (serviceType === 'boat_rental') {
      messageKey = isEdit ? 'boat_modified' : (isCustomerMessage ? 'boat_new_customer' : 'boat_new_admin');
    } else if (serviceType === 'heli_rental') {
      messageKey = isEdit ? 'heli_modified' : (isCustomerMessage ? 'heli_new_customer' : 'heli_new_admin');
    } else if (serviceType === 'stay_rental') {
      messageKey = isEdit ? 'stay_modified' : (isCustomerMessage ? 'stay_new_customer' : 'stay_new_admin');
    } else {
      messageKey = isEdit ? 'rental_modified' : (isCustomerMessage ? 'rental_new_customer' : 'rental_new');
    }
  }

  // If a template exists in DB, use it (admin may have edited it).
  // Header/footer wrapper policy: OPT-IN ONLY. Default off. The wrapper
  // is applied only when:
  //   - the template row has include_header === true, OR
  //   - the global global_header_footer row has include_header === true
  // AND the caller hasn't passed skipHeader=true. This way nothing gets
  // a hardcoded auto-wrapper "MESSAGGIO AUTOMATICO GENERATO DA RENTORA"
  // unless the operator explicitly enables it per-template.
  let finalMessage = message;
  let useHeader = false; // OPT-IN: caller / template must explicitly enable

  // For custom messages (no template), check the global include_header flag.
  if (!messageKey && customMessage) {
    try {
      const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
      const { data: globalSetting } = await supabase
        .from('system_messages')
        .select('include_header')
        .eq('message_key', 'global_header_footer')
        .single();
      useHeader = globalSetting?.include_header === true && !skipHeader;
    } catch { /* keep default off */ }
  }

  if (messageKey) {
    try {
      // Route every legacy key to its Pro equivalent. If the Pro template is
      // missing/disabled/empty, the resolver returns null → we skip the send
      // entirely rather than fall back to any hardcoded text.
      const resolved = await resolveKeyForContext(messageKey, { serviceType: booking?.service_type ?? undefined });
      if (resolved === null) {
        console.log(`[send-whatsapp] no Pro template mapped for "${messageKey}" — skipping send`);
        return {
          statusCode: 200,
          body: JSON.stringify({
            message: `No Pro template mapped for "${messageKey}" — skipped`,
            success: true,
            skipped: true,
            reason: 'pro_template_unavailable',
          }),
        };
      }
      messageKey = resolved;
      usedTemplateKey = messageKey;

      // 2026-05-19 HARDENING: gli stessi controlli anti-legacy del path
      // templateKey. Se per qualunque motivo il resolver torna una chiave
      // legacy (es. handled_events mancante in tutti i pro_*), blocca subito.
      const { OLD_TO_PRO: LEGACY_KEYS_2 } = await import('../../src/utils/proTemplateRouting');
      if (Object.prototype.hasOwnProperty.call(LEGACY_KEYS_2, messageKey)) {
        console.error(`[send-whatsapp] BLOCKED legacy template send "${messageKey}" (derived from booking). Aggiorna handled_events di un pro_* in Messaggi di Sistema Pro > Programmazione.`);
        return {
          statusCode: 200,
          body: JSON.stringify({
            message: `Legacy template "${messageKey}" blocked — only pro_* templates can fire`,
            success: true,
            skipped: true,
            reason: 'legacy_template_blocked',
          }),
        };
      }

      const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
      let { data: tpl } = await supabase
        .from('system_messages')
        .select('message_body, include_header, is_enabled, target_service_type')
        .eq('message_key', messageKey)
        .maybeSingle();

      // Fallback: if _customer variant not found, try base key
      if (!tpl && isCustomerMessage && messageKey.endsWith('_customer')) {
        const baseKey = messageKey.replace('_customer', '');
        const { data: baseTpl } = await supabase
          .from('system_messages')
          .select('message_body, include_header, is_enabled, target_service_type')
          .eq('message_key', baseKey)
          .maybeSingle();
        tpl = baseTpl;
      }

      // If template exists and is explicitly disabled → DO NOT SEND
      if (tpl && tpl.is_enabled === false) {
        console.log(`[send-whatsapp] Template "${messageKey}" is disabled in Messaggi di Sistema — skipping send`);
        return {
          statusCode: 200,
          body: JSON.stringify({
            message: `Template "${messageKey}" is disabled — notification skipped`,
            success: true,
            skipped: true,
            reason: 'template_disabled'
          }),
        };
      }

      // target_service_type guard (vedi nota nel primo path templateKey
      // sopra): blocca l'invio se il template è configurato per un solo
      // tipo di servizio e il booking è di tipo diverso.
      // BUG FIX 2026-05-13: prima usava `tplSvc !== normalised` (strict),
      // quindi un template prime_wash veniva rigettato per booking car_wash.
      // Ora usa la stessa umbrella logic di Branch 1 (riga 168-173).
      if (tpl && (tpl as { target_service_type?: string }).target_service_type && (tpl as { target_service_type?: string }).target_service_type !== 'all') {
        const tplSvc = String((tpl as { target_service_type?: string }).target_service_type).toLowerCase();
        const bookingSvc = String(booking?.service_type || 'rental').toLowerCase();
        // 25/08/2026: questa normalizzazione era rimasta indietro rispetto a
        // quella del path templateKey (riga ~245, fix del 10/08). Qui Mare,
        // Aria e Soggiorni venivano ancora schiacciati su 'rental', quindi un
        // template limitato a "Solo Mare" non matchava MAI la prenotazione di
        // una barca e l'invio veniva saltato come service_type_mismatch —
        // senza errore visibile, il cliente semplicemente non riceveva nulla.
        // Le due copie del guard devono restare identiche.
        const normalised = bookingSvc === 'mechanical_service' ? 'mechanical'
          : bookingSvc === 'car_wash' ? 'car_wash'
          : bookingSvc === 'mechanical' ? 'mechanical'
          : bookingSvc === 'boat_rental' ? 'boat_rental'
          : bookingSvc === 'heli_rental' ? 'heli_rental'
          : bookingSvc === 'stay_rental' ? 'stay_rental'
          : 'rental';
        const matches =
          tplSvc === normalised
          || (tplSvc === 'prime_wash' && (normalised === 'car_wash' || normalised === 'mechanical'));
        if (!matches) {
          console.log(`[send-whatsapp] Template "${messageKey}" target_service_type=${tplSvc} but booking is ${normalised} — skipping send`);
          return {
            statusCode: 200,
            body: JSON.stringify({
              message: `Template "${messageKey}" target_service_type=${tplSvc} doesn't match booking service ${normalised} — notification skipped`,
              success: true,
              skipped: true,
              reason: 'service_type_mismatch'
            }),
          };
        }
      }

      if (tpl && tpl.message_body) {
        // Use the DB template — it's the source of truth
        finalMessage = tpl.message_body;
        // Opt-in wrapper: only apply when this specific template has
        // include_header === true (and the caller didn't pass skipHeader).
        useHeader = tpl.include_header === true && !skipHeader;

        // Substitute all known variables
        const customerName = booking.customer_name || booking.booking_details?.customer?.fullName || 'Cliente';
        const vars: Record<string, string> = {
          nome: customerName.split(' ')[0],
          customer_name: customerName,
          customer_email: booking.customer_email || booking.booking_details?.customer?.email || '',
          customer_phone: booking.customer_phone || booking.booking_details?.customer?.phone || '',
          booking_id: booking.id.substring(0, 8).toUpperCase(),
          total: (booking.price_total / 100).toFixed(2),
          vehicle_name: booking.vehicle_name || '',
          plate: booking.vehicle_plate || booking.booking_details?.vehicle?.plate || '',
          pickup_location: booking.pickup_location || '',
          // Fallback su pickup_location se dropoff non e' stato modificato:
          // tipicamente il cliente ritira e riconsegna nello stesso posto.
          dropoff_location: booking.dropoff_location || booking.pickup_location || '',
          insurance: await (async () => {
            const insId = booking.booking_details?.insuranceOption || booking.insurance_option || '';
            if (!insId) return 'N/A';
            // Look up insurance name from Centralina Pro config (match by ID or legacy name)
            try {
              const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
              const { data: proRow } = await sb.from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle();
              const insuranceList = proRow?.config?.insurance;
              if (Array.isArray(insuranceList)) {
                // Legacy ID → name mapping for bookings created before Pro UIDs
                const legacyMap: Record<string, string[]> = {
                  RCA: ['RCA', 'rca'],
                  KASKO_BASE: ['Kasko Base', 'Base'],
                  KASKO_BLACK: ['Kasko Black', 'Black'],
                  KASKO_SIGNATURE: ['Kasko Signature', 'Signature'],
                  DR7: ['Kasko DR7', 'DR7'],
                  KASKO_DR7: ['Kasko DR7', 'DR7'],
                };
                const searchNames = legacyMap[insId];
                for (const cat of insuranceList) {
                  const allOpts = [...(cat.all || [])];
                  for (const opts of Object.values(cat.byFascia || {})) allOpts.push(...(opts as any[]));
                  // Match by Pro UID
                  const byId = allOpts.find((o: any) => o.id === insId);
                  if (byId) return byId.name;
                  // Match by legacy name
                  if (searchNames) {
                    const byName = allOpts.find((o: any) => searchNames.some(n => o.name?.includes(n)));
                    if (byName) return byName.name;
                  }
                }
              }
            } catch { /* fallback */ }
            // Final fallback: humanize the ID
            return insId.replace(/_/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase());
          })(),
          payment_status: (() => {
            const ps = booking.payment_status;
            if (ps === 'paid' || ps === 'succeeded' || ps === 'completed') return 'Pagato';
            if (ps === 'pending' || ps === 'unpaid') return 'Da saldare';
            return ps || 'Da saldare';
          })(),
          service_name: booking.service_name || booking.booking_details?.serviceName || booking.booking_details?.service_name || '',
          notes: booking.booking_details?.notes || '',
        };

        // Italian-language aliases — the Pro templates often use {servizio},
        // {targa}, {pagamento}, {payment_info}, {note}. Without these the
        // placeholders leaked as raw text to the admin/customer.
        vars.servizio = vars.service_name;
        vars.targa = vars.plate;
        vars.nota = vars.notes;
        vars.note = vars.notes;
        vars.pagamento = vars.payment_status;
        vars.payment_info = vars.payment_status;
        vars.totale = vars.total;
        vars.importo = vars.total;
        vars.amount = vars.total;
        vars.cliente = vars.customer_name;

        // Acconto Giornaliero (evento on_acconto): il "booking" e' sintetico e
        // porta i dati della riga acconti_giornalieri. Le variabili restano
        // vuote per tutti gli altri messaggi.
        const isAcconto = Boolean(booking.acconto_data || booking.acconto_causale || booking.acconto_note || booking.operatore_nome);
        if (isAcconto) {
          vars.operatore = booking.operatore_nome || vars.customer_name;
          vars.collaboratore = vars.operatore;
          vars.causale = booking.acconto_causale || '';
          vars.metodo = booking.payment_method || '';
          vars.metodo_pagamento = vars.metodo;
          vars.data_acconto = booking.acconto_data || '';
          vars.acconto = vars.total;
          vars.importo_acconto = vars.total;
          // La nota scritta in tab Acconti viaggiava fino al sender e li' si
          // fermava: {note}/{nota} restavano agganciate a booking_details, che
          // per un acconto e' vuoto. Il collaboratore riceveva un importo senza
          // il "perche'".
          vars.note = booking.acconto_note || '';
          vars.nota = vars.note;
        }
        vars.booking_ref = vars.booking_id;
        vars.bookingRef = vars.booking_id;

        // Link configurabili da Marketing → Social Links
        // (centralina_pro_config.config.marketing). Niente hardcoded
        // fallback: se admin non li ha settati, le variabili restano
        // vuote nel messaggio (segnale chiaro di config mancante).
        try {
          const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
          const { data: cfgRow } = await sb.from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle();
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const mk = ((cfgRow?.config || {}) as any).marketing || {};
          vars.review_link = mk.google_review_link || process.env.GOOGLE_REVIEW_URL || process.env.GOOGLE_REVIEW_LINK || '';
          vars.website = mk.website_url || process.env.WEBSITE_URL || '';
          vars.sito = vars.website;
          vars.instagram = mk.instagram_url || '';
          vars.facebook = mk.facebook_url || '';
          // Link personalizzati creati dall'admin in Centralina → Marketing.
          // Ogni link diventa una variabile {<slug>} dove slug = lowercase
          // del titolo con underscore (stesso slug mostrato nella UI).
          if (Array.isArray(mk.custom_links)) {
            for (const l of mk.custom_links as Array<{ title?: string; url?: string }>) {
              if (typeof l?.title !== 'string' || typeof l?.url !== 'string') continue;
              const slug = l.title.toLowerCase().trim()
                .replace(/[^a-z0-9\s\-_]/g, '')
                .replace(/[\s\-]+/g, '_')
                .replace(/_+/g, '_')
                .replace(/^_|_$/g, '')
                .substring(0, 30);
              if (slug) vars[slug] = l.url;
            }
          }
        } catch {
          vars.review_link = process.env.GOOGLE_REVIEW_URL || process.env.GOOGLE_REVIEW_LINK || '';
          vars.website = process.env.WEBSITE_URL || '';
          vars.sito = vars.website;
          vars.instagram = '';
          vars.facebook = '';
        }

        // Format dates if available
        if (booking.pickup_date) {
          const pd = new Date(booking.pickup_date);
          vars.pickup_date = pd.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' });
          vars.pickup_time = pd.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' });
        }
        if (booking.dropoff_date) {
          const dd = new Date(booking.dropoff_date);
          vars.dropoff_date = dd.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' });
          vars.dropoff_time = dd.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' });
        }
        if (booking.appointment_date) {
          const ad = new Date(booking.appointment_date);
          vars.date = ad.toLocaleDateString('it-IT', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' });
          vars.time = ad.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' });
        }

        // Cauzione (deposit) for template
        const depAmount = Number(booking.deposit_amount ?? booking.booking_details?.deposit ?? 0);
        const depOption = booking.booking_details?.depositOption;
        const depStatus = booking.booking_details?.deposit_status;
        if (depOption === 'no_deposit') {
          // 2026-05-21: solo "Senza cauzione". Niente "+30%" hardcoded,
          // niente "(supplemento €X,XX)". Il surcharge e' gia' contato
          // nel totale visualizzato a parte.
          vars.deposit = 'Senza cauzione';
        } else {
          const statusLbl = depStatus === 'incassata' ? 'Pagata' : 'Da saldare';
          vars.deposit = testoCauzione(depAmount, booking.booking_details, (n) => `€${n.toFixed(2)} - ${statusLbl}`);
        }

        // KM info for template — same logic as contract
        const tplUnlimitedKm = booking.booking_details?.unlimited_km;
        const tplKmLimit = booking.booking_details?.km_limit;
        const tplKmPackage = booking.booking_details?.kmPackage;
        const pkgUnlimited =
          tplKmPackage?.type === 'unlimited'
          || tplKmPackage?.distance === 'unlimited'
          || Number(tplKmPackage?.includedKm) >= 9999;
        const isUnlim = tplUnlimitedKm === true || tplKmLimit === 'Illimitati' || Number(tplKmLimit) >= 9999 || pkgUnlimited;
        if (isUnlim) {
          vars.km_info = 'Illimitati';
        } else if (tplKmLimit && tplKmLimit !== '0') {
          const isNum = !isNaN(Number(tplKmLimit)) && !String(tplKmLimit).toLowerCase().includes('km');
          vars.km_info = isNum ? `${tplKmLimit} Km` : String(tplKmLimit);
        } else if (tplKmPackage?.includedKm && Number(tplKmPackage.includedKm) > 0) {
          vars.km_info = `${tplKmPackage.includedKm} Km`;
        } else {
          vars.km_info = booking.booking_details?.total_km ? `${booking.booking_details.total_km} Km` : 'Illimitati';
        }
        // Variabile dedicata "km illimitati" — formato coerente con le altre
        // voci del preventivo ("Lavaggio Finale = 9,90", "No cauzione = 49,00").
        // Vuoto se km limitati (line-strip rimuove anche il bullet "•" davanti).
        const unlimKmCost = Number(
            booking.booking_details?.unlimited_km_total
            ?? booking.booking_details?.extras?.unlimited_km_total
            ?? booking.booking_details?.kmPackage?.cost
            ?? 0
        );
        const fmtEur = (n: number) => n.toFixed(2).replace('.', ',');
        if (isUnlim) {
            vars.km_illimitati = unlimKmCost > 0
                ? `Km Illimitati = ${fmtEur(unlimKmCost)}`
                : 'Km Illimitati = Incluso';
        } else {
            vars.km_illimitati = '';
        }
        vars.unlimited_km = vars.km_illimitati;
        // Solo l'importo grezzo (senza label), per template che vogliono
        // mostrare label e prezzo su righe separate.
        vars.km_illimitati_importo = (isUnlim && unlimKmCost > 0)
            ? fmtEur(unlimKmCost)
            : '';

        // KM package details (type + cost) for template
        if (tplKmPackage) {
          const kmType = tplKmPackage.type === 'unlimited' ? 'Illimitati' : (tplKmPackage.distance || `${tplKmPackage.includedKm || 100} Km`);
          const kmCost = Number(tplKmPackage.cost || 0);
          vars.km_package = kmCost > 0 ? `${kmType} (€${kmCost.toFixed(2)})` : `${kmType} inclusi`;
        } else {
          vars.km_package = vars.km_info;
        }

        // Replace all {variable} placeholders
        for (const [k, v] of Object.entries(vars)) {
          finalMessage = finalMessage.replace(new RegExp(`\\{${k}\\}`, 'g'), v || '');
        }

        // Acconto: causale e nota sono facoltative in tab Acconti. Quando
        // mancano, la riga "Causale:" resterebbe monca nel messaggio, quindi
        // si toglie tutta. Limitato all'acconto: altrove un rigo che finisce
        // con ":" e' spesso un titolo con il contenuto sotto.
        if (isAcconto) {
          finalMessage = finalMessage
            .replace(/^[ \t]*[•\-*]?[ \t]*\*?[^:\n]{1,40}\*?:[ \t]*$/gm, '')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        }
      }
    } catch (e) {
      console.warn('[send-whatsapp] Template fetch failed:', e);
    }
  }

  // Hard gate: never send an empty body (used to rely on hardcoded composition above).
  if (!finalMessage || !finalMessage.trim()) {
    console.log('[send-whatsapp] empty finalMessage — skipping send (no Pro template matched)');
    return {
      statusCode: 200,
      body: JSON.stringify({
        message: 'No Pro template resolved — skipped',
        success: true,
        skipped: true,
        reason: 'empty_body_no_template',
      }),
    };
  }

  // 2026-05-30: secondary hard gate. Anche con body presente, blocca l'invio se:
  //   (a) dopo le sostituzioni il body si e' ridotto a < 20 char "significativi"
  //       (i.e. tutto era placeholder e i fallback non c'erano), OPPURE
  //   (b) il body contiene ancora literal "{...}" letterali (safety net miss).
  // In entrambi i casi logghiamo forte cosi' direzione individua quale template
  // e' mal-configurato in Messaggi di Sistema Pro.
  const meaningfulChars = finalMessage.replace(/[\s\W]/g, '').length;
  const leftoverPlaceholderMatch = finalMessage.match(/\{[^{}\n]{1,60}\}/);
  if (meaningfulChars < 20 || leftoverPlaceholderMatch) {
    console.error(
      `[send-whatsapp] BLOCKED suspicious message body — too short or contains leftover placeholders. ` +
      `templateKey=${templateKey} messageKey=${explicitMessageKey} usedTemplateKey=${usedTemplateKey} ` +
      `bookingId=${booking?.id || 'n/a'} serviceType=${booking?.service_type || 'n/a'} ` +
      `meaningfulChars=${meaningfulChars} leftover=${leftoverPlaceholderMatch?.[0] || '—'} ` +
      `body=${JSON.stringify(finalMessage.substring(0, 200))}`
    );
    return {
      statusCode: 200,
      body: JSON.stringify({
        message: 'Body collapsed to placeholders/whitespace — skipped (template likely misconfigured)',
        success: true,
        skipped: true,
        reason: 'body_collapsed_or_unresolved',
        debug: {
          meaningfulChars,
          leftoverPlaceholder: leftoverPlaceholderMatch?.[0] || null,
          templateKey,
          usedTemplateKey,
        }
      }),
    };
  }

  // Wrap with Messaggi di Sistema Pro header/footer if enabled.
  // NO HARDCODED FALLBACK: if the pro_wrapper_* rows are missing or disabled,
  // the message goes out without a wrapper.
  let wrappedMessage = finalMessage;
  if (useHeader) {
    try {
      const supabaseWrap = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
      const { data: wrappers } = await supabaseWrap
        .from('system_messages')
        .select('message_key, message_body, is_enabled')
        .in('message_key', ['pro_wrapper_header', 'pro_wrapper_footer']);
      const headerTpl = wrappers?.find((w: any) => w.message_key === 'pro_wrapper_header' && w.is_enabled !== false);
      const footerTpl = wrappers?.find((w: any) => w.message_key === 'pro_wrapper_footer' && w.is_enabled !== false);
      const header = headerTpl?.message_body || '';
      const footer = footerTpl?.message_body || '';
      // 2026-05-29: dedup — non prependere header se finalMessage gia' inizia
      // con quel testo (admin ha incollato il wrapper nel body). Idem footer.
      const norm = (s: string) => s.replace(/\*/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
      const nf = norm(finalMessage);
      const skipHdr = header && nf.startsWith(norm(header));
      const skipFtr = footer && nf.endsWith(norm(footer));
      wrappedMessage = [skipHdr ? '' : header, finalMessage, skipFtr ? '' : footer].filter(Boolean).join('\n\n');
    } catch {
      wrappedMessage = finalMessage;
    }
  }

  // 2026-07-20: LINGUA AUTOMATICA — traduci il messaggio nella lingua del
  // prefisso del destinatario (IT resta IT). Fail-safe: se la traduzione
  // fallisce, si invia comunque il testo originale in italiano.
  try {
    const targetLang = langFromPhone(targetPhone, 'en');
    if (targetLang && targetLang !== 'it' && wrappedMessage && SUPABASE_URL && SUPABASE_SERVICE_KEY) {
      const sbTx = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
      wrappedMessage = await translateText(sbTx, wrappedMessage, targetLang, 'it');
    }
  } catch (e) {
    console.warn('[send-whatsapp] auto-translate skipped:', e);
  }

  // Interruttore System Control: WhatsApp spento = nessun invio, nessuna coda
  // di ripresa. Risposta di "saltato" (success:false) come gli altri skip.
  const fermaWa = await funzioneFerma('invio_whatsapp', businessDaServiceType(booking?.service_type));
  if (fermaWa) {
    console.warn('[send-whatsapp-notification] invio saltato: ' + fermaWa);
    return {
      statusCode: 200,
      body: JSON.stringify({ success: false, skipped: true, reason: 'invio_whatsapp_off', message: fermaWa }),
    };
  }

  // 01/10/2026: dati comuni a log e coda, calcolati PRIMA dell'invio cosi'
  // anche un fallimento lascia traccia in sent_messages_log (prima si
  // registrava solo il successo: il guasto Green API del 30/09 era invisibile).
  const logCustomerName = booking?.customer_name || booking?.booking_details?.customer?.fullName || body.customerName || 'N/A';
  const logTemplateLabel = body.type || (customMessage ? 'Messaggio Manuale' : booking?.service_type || 'Notifica');
  const scriviLog = async (esitoLog: EsitoGreenApi, inCoda = false): Promise<void> => {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return;
    try {
      const { error: logErr } = await createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)
        .from('sent_messages_log')
        .insert(rigaLogWhatsapp({ nome: logCustomerName, telefono: targetPhone, testo: wrappedMessage, etichetta: logTemplateLabel, esito: esitoLog, inCoda }));
      if (logErr) console.error('Log failed:', logErr.message);
    } catch (e: unknown) {
      console.error('Log failed:', e);
    }
  };

  // Chiave di idempotenza: quella della ripresa System Control se c'e',
  // altrimenti destinatario + giorno + impronta della richiesta. Due richieste
  // identiche nello stesso giorno = una sola operazione in coda.
  const isRitentativo = body?.systemControlRetry === true && typeof body?.idempotencyKey === 'string' && !!body.idempotencyKey;
  const payloadRichiesta: Record<string, unknown> = { ...(body || {}) };
  delete payloadRichiesta.idempotencyKey;
  delete payloadRichiesta.systemControlRetry;
  const primoTentativoAt = payloadRichiesta._waPrimoTentativoAt;
  delete payloadRichiesta._waPrimoTentativoAt;
  const chiaveWa: string = isRitentativo
    ? String(body.idempotencyKey)
    : `wa:${targetPhone}:${new Date().toISOString().slice(0, 10)}:${impronta([JSON.stringify(payloadRichiesta)])}`;

  // Ripresa di un messaggio rimasto in coda troppo a lungo: non parte piu'
  // (un promemoria di ieri non serve). Risposta "skipped" = operazione annullata.
  if (isRitentativo && reinvioScaduto(primoTentativoAt)) {
    return {
      statusCode: 200,
      body: JSON.stringify({ success: false, skipped: true, reason: 'reinvio_scaduto', message: `Messaggio in coda da oltre ${REINVIO_SCADE_ORE} ore: non inviato.` }),
    };
  }

  try {
    // Send via Green API
    const greenApiUrl = `https://api.greenapi.com/waInstance${GREEN_API_INSTANCE_ID}/sendMessage/${GREEN_API_TOKEN}`;

    let esito: EsitoGreenApi;
    try {
      const response = await fetch(greenApiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          chatId: `${targetPhone}@c.us`,
          message: wrappedMessage,
        }),
      });
      esito = classificaRispostaGreenApi(response.status, leggiCorpo(await response.text()));
    } catch (fetchErr: unknown) {
      esito = classificaEccezioneGreenApi(fetchErr);
    }

    if (esito.tipo !== 'inviato') {
      console.error('Green API error:', esito.motivo);
      // Istanza non autorizzata/bloccata/quota: il messaggio sicuramente non
      // e' partito, quindi riparte da solo quando l'istanza torna. Ogni altro
      // errore resta da riprendere a mano (potrebbe essere partito).
      const payloadCoda: Record<string, unknown> = {
        ...payloadRichiesta,
        _waPrimoTentativoAt: typeof primoTentativoAt === 'string' ? primoTentativoAt : new Date().toISOString(),
      };
      // 09/11/2026: un invio della coda massiva ("Tutti i clienti" di
      // Messaggi Sistema Pro) NON va nella ripresa del System Control: la
      // ripresa lo rimanderebbe fuori dal tetto di 50/ora e, se la coda lo
      // rimette in fila, due volte. Decide la coda (send-whatsapp-campaign-chunk)
      // leggendo `esito` nella risposta.
      const automatica = daCodaMassiva ? false : reinvioAutomaticoSicuro(esito, payloadCoda, sanifica(payloadCoda));
      await scriviLog(esito, automatica);
      try {
        await segnaChiamata('green_api', false, { errore: esito.motivo, status: esito.status });
        const gruppo = await registraEvento({
          messaggio: `Messaggio WhatsApp non inviato: ${esito.motivo}`,
          categoria: 'notifiche', modulo: 'Messaggi', funzione: 'send-whatsapp-notification',
          integrazione: 'green_api', severita: 'medio',
          contesto: { destinatario: targetPhone, tipo: body?.type || null, esito: esito.tipo },
        });
        if (!daCodaMassiva) await accodaOperazione({
          tipo: 'messaggio_whatsapp',
          chiaveIdempotenza: chiaveWa,
          descrizione: `Messaggio WhatsApp a ${targetPhone}${body?.type ? ` (${body.type})` : ''}`,
          integrazione: 'green_api', entitaTipo: 'messaggio', entitaId: targetPhone,
          endpoint: 'send-whatsapp-notification',
          payload: payloadCoda,
          errore: esito.motivo,
          gruppoId: gruppo.gruppoId, automatica,
        });
      } catch (scErr) {
        console.warn('[send-whatsapp] System Control non raggiungibile:', scErr);
      }

      // Ripresa dal worker con l'istanza ancora giu': risposta "sospesa"
      // (reason '<chiave>_off', vedi interpretaRisposta), cosi' l'operazione
      // torna in coda senza consumare un tentativo.
      if (isRitentativo && esito.tipo === 'istanza_non_disponibile') {
        return {
          statusCode: 200,
          body: JSON.stringify({ success: false, skipped: true, reason: 'green_api_istanza_off', message: `Istanza WhatsApp non disponibile (${esito.motivo}).` }),
        };
      }
      return {
        statusCode: 500,
        body: JSON.stringify({
          message: 'Error sending WhatsApp notification',
          error: esito.motivo,
          queued: !daCodaMassiva,
          autoRetry: automatica,
          esito: esito.tipo,
        }),
      };
    }

    console.log('✅ WhatsApp notification sent via Green API:', esito.idMessage);

    // Log to sent_messages_log (scriviLog non lancia mai)
    await scriviLog(esito);
    // Salute dell'integrazione: un invio riuscito azzera i fallimenti di fila,
    // cosi' dopo il ritorno dell'istanza il pannello non resta "in errore".
    await segnaChiamata('green_api', true);
    // La stessa richiesta era in coda (es. rifatta a mano dopo il guasto)?
    // La si chiude, cosi' il worker non la rimanda una seconda volta.
    await chiudiOperazione(chiaveWa, isRitentativo ? 'System Control' : 'invio diretto');

    // ── Optional email channel ──
    // If the template has send_email=true in Messaggi di Sistema Pro and
    // we have a recipient email, dispatch the same body via Resend.
    // Non-blocking: failures don't affect the WhatsApp success response.
    if (usedTemplateKey && SUPABASE_URL && SUPABASE_SERVICE_KEY) {
      try {
        const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
        const { data: emailMeta } = await sb
          .from('system_messages')
          .select('send_email, email_subject, label')
          .eq('message_key', usedTemplateKey)
          .maybeSingle();
        if (emailMeta?.send_email) {
          // Copia per un altro firmatario: solo la SUA email, mai quella del
          // titolare (che l'ha gia' ricevuta col proprio invio).
          const recipientEmail = body.soloQuestoNumero === true ? (body.customerEmail || null) :
            body.customerEmail ||
            body.customer_email ||
            booking?.customer_email ||
            booking?.booking_details?.customer?.email ||
            null;
          if (recipientEmail && typeof recipientEmail === 'string' && recipientEmail.includes('@')) {
            const subject = (emailMeta.email_subject?.trim?.()) || emailMeta.label || 'DR7';
            const html = wrapAsEmailHtml(wrappedMessage);
            const sent = await sendEmailViaResend(recipientEmail, subject, html, businessDaServiceType(booking?.service_type));
            if (sent.ok) {
              console.log(`[send-whatsapp] Email also sent to ${recipientEmail} (subject: "${subject}")`);
            } else {
              console.error(`[send-whatsapp] Email send failed (non-blocking): ${sent.error}`);
            }
          } else {
            console.log(`[send-whatsapp] Template "${usedTemplateKey}" has send_email=true but no recipient email available`);
          }
        }
      } catch (emailErr) {
        console.error('[send-whatsapp] Email channel failed (non-blocking):', emailErr);
      }
    }

    return {
      statusCode: 200,
      body: JSON.stringify({
        message: 'WhatsApp notification sent via Green API',
        success: true,
        messageId: esito.idMessage
      }),
    };
  } catch (error: any) {
    console.error('Error sending WhatsApp notification:', error);

    // ── System Control ──────────────────────────────────────────────────
    // 01/10/2026: gli errori di Green API sono gestiti sopra (log + coda).
    // Qui arriva solo un errore imprevisto: non si sa se il messaggio e'
    // partito, quindi resta 'automatica: false' (lo rilancia una persona).
    try {
      await segnaChiamata('green_api', false, { errore: String(error?.message || error) });
      const gruppo = await registraEvento({
        messaggio: `Messaggio WhatsApp non inviato: ${error?.message || error}`,
        categoria: 'notifiche', modulo: 'Messaggi', funzione: 'send-whatsapp-notification',
        integrazione: 'green_api', severita: 'medio',
        contesto: { destinatario: targetPhone, tipo: body?.type || null },
      });
      // Coda massiva: l'esito incerto lo gestisce la coda, mai una ripresa qui.
      if (!daCodaMassiva) await accodaOperazione({
        tipo: 'messaggio_whatsapp',
        chiaveIdempotenza: chiaveWa,
        descrizione: `Messaggio WhatsApp a ${targetPhone}${body?.type ? ` (${body.type})` : ''}`,
        integrazione: 'green_api', entitaTipo: 'messaggio', entitaId: targetPhone,
        endpoint: 'send-whatsapp-notification',
        payload: payloadRichiesta,
        errore: String(error?.message || error),
        gruppoId: gruppo.gruppoId, automatica: false,
      });
    } catch (scErr) {
      console.warn('[send-whatsapp] System Control non raggiungibile:', scErr);
    }

    return {
      statusCode: 500,
      body: JSON.stringify({ message: 'Error sending WhatsApp notification', error: error.message }),
    };
  }
};

/**
 * 15/10/2026 (direzione): "cualsiasi cosa ca doit l'envoyer a tous".
 * Un messaggio su una prenotazione (link di pagamento, contratto, conferma,
 * modifica...) partiva SOLO al numero che il chiamante passava, cioe' il 1°
 * guidatore. Il 2° guidatore, il garante e i fideiussori non ricevevano nulla.
 *
 * Qui, quando il destinatario e' il TITOLARE della prenotazione, lo stesso
 * messaggio parte anche a ogni altra persona della prenotazione — le stesse
 * che firmano il contratto (buildReviewRecipients). Ognuna riceve il testo
 * col proprio nome e nella lingua del proprio prefisso.
 *
 * Restano personali: OTP e link di firma (il token e' di UN firmatario) e le
 * recensioni (hanno gia' il loro elenco destinatari). Un messaggio a un altro
 * numero (staff, admin) non viene mai moltiplicato.
 */
const MAI_A_TUTTI = /otp|signature|firma|review|recensione|referral|birthday|compleanno/i;
const soloCifre = (v: unknown): string => String(v || '').replace(/\D/g, '').replace(/^00/, '').replace(/^39(?=\d{9,10}$)/, '').replace(/^0+/, '');

async function altriDestinatari(body: any): Promise<{ name: string; phone: string; email: string | null }[]> {
  if (body?.soloQuestoNumero === true || body?.notifyAdmin === true) return [];
  // `prenotazioneId`: per i chiamanti che di proposito non passano booking.id
  // (cambierebbe le variabili del template) ma vogliono l'invio a tutti.
  const bookingId = body?.booking?.id || body?.prenotazioneId;
  if (!bookingId || !body?.customPhone || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) return [];
  const chiavi = [body.templateKey, body.messageKey, body.type].filter(Boolean).join(' ');
  if (MAI_A_TUTTI.test(chiavi)) return [];
  const { data: row } = await createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)
    .from('bookings').select('customer_name, customer_phone, customer_email, booking_details')
    .eq('id', bookingId).maybeSingle();
  if (!row) return [];
  const persone = buildReviewRecipients(row);
  const titolare = persone.find(p => p.role === 'CLIENTE');
  const numero = soloCifre(body.customPhone);
  // Solo se il messaggio era per il titolare: un invio gia' diretto a un
  // 2° guidatore o a un garante non va rimbalzato su tutti gli altri.
  if (!titolare?.phone || soloCifre(titolare.phone) !== numero) return [];
  return persone
    .filter(p => p.role !== 'CLIENTE' && p.phone && soloCifre(p.phone) !== numero)
    .map(p => ({ name: p.name, phone: p.phone as string, email: p.email }));
}

const handler: Handler = async (event, context) => {
  const risposta = (await inviaUno(event, context, () => {})) as HandlerResponse;
  if (event.httpMethod !== 'POST' || !risposta) return risposta;
  try {
    const body = JSON.parse(event.body || '{}');
    // Se al titolare non e' partito per una regola (template spento, filtro
    // servizio, WhatsApp fermo) non deve partire neanche agli altri.
    const esito = (() => { try { return JSON.parse((risposta as { body?: string }).body || '{}'); } catch { return {}; } })();
    if (esito?.skipped && esito?.reason !== 'invalid_phone') return risposta;
    const altri = await altriDestinatari(body);
    for (const p of altri) {
      const nomeVars: Record<string, string> = {};
      if (body.templateVars && typeof body.templateVars === 'object') {
        for (const k of Object.keys(body.templateVars)) {
          const ck = k.replace(/^\s*\{+\s*|\s*\}+\s*$/g, '').trim();
          if (['customer_name', 'nome', 'cliente', 'fullName', 'full_name', 'firstName'].includes(ck)) {
            nomeVars[k] = ck === 'firstName' ? p.name.split(' ')[0] : p.name;
          }
        }
      }
      const copia = {
        ...body,
        customPhone: p.phone,
        soloQuestoNumero: true,
        customerEmail: p.email || '',
        customer_email: p.email || '',
        booking: { ...body.booking, customer_name: p.name, customer_email: p.email || '' },
        ...(body.templateVars ? { templateVars: { ...body.templateVars, ...nomeVars } } : {}),
      };
      const r = await inviaUno({ ...event, body: JSON.stringify(copia) }, context, () => {});
      console.log(`[send-whatsapp] copia a ${p.name} (${p.phone}) per prenotazione ${body.booking?.id || body.prenotazioneId}: ${(r as { statusCode?: number })?.statusCode}`);
    }
  } catch (e) {
    console.error('[send-whatsapp] invio agli altri firmatari non riuscito:', e);
  }
  return risposta;
};

export { handler };

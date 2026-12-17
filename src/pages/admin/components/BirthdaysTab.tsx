import { useState, useEffect, useMemo } from 'react'
import { ScheletroTabella, ScheletroTesto } from '../../../components/Scheletro'
import { supabase } from '../../../supabaseClient'
import Button from './Button'
import { logger } from '../../../utils/logger'
import NumeroTelefono from '../../../components/NumeroTelefono'

interface CustomerBirthday {
    id: string
    full_name: string
    phone: string | null
    email: string | null
    data_nascita: string | null
    days_until: number
    has_marketing_consent: boolean
    already_sent_this_year: boolean
}

interface BirthdaySentRecord {
    customer_id: string
    year: number
    sent_at: string
}

// Momenti di invio selezionabili: OGNI giorno da 30 giorni prima del
// compleanno a 30 giorni dopo, il giorno stesso compreso. Positivo = prima,
// negativo = dopo, come la colonna trigger_offset_hours che legge il cron.
const OPZIONI_ANTICIPO = Array.from({ length: 61 }, (_, i) => 30 - i)

function etichettaAnticipo(giorni: number): string {
    if (giorni === 0) return 'Il giorno stesso'
    const n = Math.abs(giorni)
    const parola = n === 1 ? '1 giorno' : `${n} giorni`
    return giorni > 0 ? `${parola} prima` : `${parola} dopo`
}

// Il body del messaggio compleanno vive in Messaggi di Sistema Pro →
// "Messaggio Compleanno" (key `pro_marketing_compleanno`). Niente più
// fallback locale: se il template è mancante/disattivato il tab mostra
// un avviso e l'invio viene bloccato.

export default function BirthdaysTab() {
    const [customers, setCustomers] = useState<CustomerBirthday[]>([])
    const [, setSentRecords] = useState<BirthdaySentRecord[]>([])
    const [loading, setLoading] = useState(true)
    const [sending, setSending] = useState<string | null>(null)
    const [bulkSending, setBulkSending] = useState(false)
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

    // Filters
    const [daysRange, setDaysRange] = useState(10)
    const [showOnlyWithConsent, setShowOnlyWithConsent] = useState(false)
    const [showOnlyWithPhone, setShowOnlyWithPhone] = useState(true)
    const [showOnlyNotSent, setShowOnlyNotSent] = useState(false)

    // Birthday message template — single source of truth: Messaggi di
    // Sistema Pro → "Messaggio Compleanno" (key `pro_marketing_compleanno`).
    // Il body viene letto da `system_messages` ad ogni load così l'invio
    // (sia manuale qui che automatico dal cron) usa SEMPRE lo stesso testo
    // editato in Messaggi di Sistema Pro. Niente più copia locale in
    // app_settings → niente più desincronizzazione.
    const currentYear = new Date().getFullYear()
    const [messageTemplate, setMessageTemplate] = useState('')
    const [proTemplateMissing, setProTemplateMissing] = useState(false)
    // 14/09/2026 — QUANDO partono gli auguri. Il valore vero sta in
    // system_messages.trigger_offset_hours del template compleanno (positivo =
    // giorni PRIMA, negativo = giorni DOPO, 0 = il giorno stesso): e' quello
    // che legge il cron send-birthday-messages. Qui si legge e si scrive lo
    // stesso campo, cosi' quello che si vede nel tab e' quello che parte
    // davvero. Prima il tab scriveva "prossimi 10 giorni" fissi mentre
    // l'invio era gia' impostato sul giorno stesso: due numeri diversi per
    // la stessa cosa.
    const [anticipoGiorni, setAnticipoGiorni] = useState(0)
    const [idTemplateCompleanno, setIdTemplateCompleanno] = useState<string | null>(null)
    const [salvandoAnticipo, setSalvandoAnticipo] = useState(false)
    // URL del sito impostato in admin → Marketing → Social Links (UI).
    // Storage: centralina_pro_config.config.marketing.website_url.
    // Sostituito nel template via il placeholder canonico {website_url} con
    // alias retro-compat {website} / {link} / {sito}.
    const [websiteUrl, setWebsiteUrl] = useState('https://dr7.app')

    // Salva il momento di invio sul template Pro del compleanno: e' l'unico
    // posto da cui il cron send-birthday-messages legge l'anticipo, quindi
    // scriverlo qui cambia davvero quando parte il messaggio.
    async function salvaAnticipo(giorni: number) {
        if (!idTemplateCompleanno) return
        const precedente = anticipoGiorni
        setAnticipoGiorni(giorni)
        setSalvandoAnticipo(true)
        try {
            const { error } = await supabase
                .from('system_messages')
                .update({ trigger_offset_hours: giorni * 24 })
                .eq('id', idTemplateCompleanno)
            if (error) throw error
        } catch (err) {
            setAnticipoGiorni(precedente)
            logger.error('Errore salvataggio anticipo compleanno:', err)
            alert('Errore nel salvataggio: ' + (err instanceof Error ? err.message : String(err)))
        } finally {
            setSalvandoAnticipo(false)
        }
    }

    // 17/12/2026 (direzione): stesso formato dei Codici Sconto, DR7-XXXX-XXXX. I vecchi BDAY-* restano validi.
    function generateDiscountCode(): string {
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
        let code = 'DR7-'
        for (let i = 0; i < 4; i++) {
            code += chars.charAt(Math.floor(Math.random() * chars.length))
        }
        code += '-'
        for (let i = 0; i < 4; i++) {
            code += chars.charAt(Math.floor(Math.random() * chars.length))
        }
        return code
    }

    // Genera DUE codici (Supercar €100 + Lavaggio €10) salvati nella tabella
    // unica `discount_codes` — la stessa che il sito interroga via
    // validate-discount-code, e che usa anche il cron send-birthday-messages.
    // Restituisce { supercarCode, lavaggioCode } pronti per il template.
    async function generateBirthdayCodes(customerName: string): Promise<{ supercarCode: string; lavaggioCode: string }> {
        const ensureUnique = async (): Promise<string> => {
            for (let i = 0; i < 5; i++) {
                const candidate = generateDiscountCode()
                const { data: existing } = await supabase
                    .from('discount_codes')
                    .select('id')
                    .eq('code', candidate)
                    .maybeSingle()
                if (!existing) return candidate
            }
            return generateDiscountCode() + '-' + Date.now().toString(36).toUpperCase()
        }

        const supercarCode = await ensureUnique()
        const lavaggioCode = await ensureUnique()

        const now = new Date()
        const expires = new Date(now); expires.setDate(expires.getDate() + 30); expires.setHours(23, 59, 59, 999)
        const traceMsg = `Codice compleanno — generato per ${customerName}`

        const { error } = await supabase.from('discount_codes').insert([
            {
                code: supercarCode,
                code_type: 'codice_sconto',
                value_type: 'fixed',
                value_amount: 100,
                scope: ['supercar'],
                minimum_spend: 400,
                single_use: true,
                status: 'active',
                customer_email: null,
                customer_phone: null,
                valid_from: now.toISOString(),
                valid_until: expires.toISOString(),
                message: traceMsg,
                usage_conditions: 'Utilizzabile una sola volta. Valido 30 giorni.',
                qr_url: null,
            },
            {
                code: lavaggioCode,
                code_type: 'codice_sconto',
                value_type: 'fixed',
                value_amount: 10,
                scope: ['lavaggi'],
                minimum_spend: 40,
                single_use: true,
                status: 'active',
                customer_email: null,
                customer_phone: null,
                valid_from: now.toISOString(),
                valid_until: expires.toISOString(),
                message: traceMsg,
                usage_conditions: 'Utilizzabile una sola volta. Valido 30 giorni.',
                qr_url: null,
            },
        ])
        if (error) throw error
        return { supercarCode, lavaggioCode }
    }

    // Sostituisce TUTTE le variabili del template compleanno: nome, due
    // codici espliciti, {codice} per retro-compatibilità (= codice supercar)
    // e l'URL del sito configurato in Marketing → Social Links.
    // Placeholder canonico: {website_url} (consigliato in Messaggi di
    // Sistema Pro). Alias retro-compat: {website} / {link} / {sito}.
    function applyBirthdayVariables(template: string, firstName: string, supercarCode: string, lavaggioCode: string): string {
        const map: Record<string, string> = {
            '{nome}': firstName,
            '{codice}': supercarCode,
            '{codice_supercar}': supercarCode,
            '{codice_noleggio}': supercarCode,
            '{codice_lavaggio}': lavaggioCode,
            '{importo_supercar}': '100',
            '{importo_noleggio}': '100',
            '{importo_lavaggio}': '10',
            '{spesa_min_supercar}': '400',
            '{spesa_min_noleggio}': '400',
            '{spesa_min_lavaggio}': '40',
            '{validita_giorni}': '30',
            '{website_url}': websiteUrl,
            '{website}': websiteUrl,
            '{link}': websiteUrl,
            '{sito}': websiteUrl,
        }
        let out = template
        for (const [k, v] of Object.entries(map)) {
            out = out.split(k).join(v)
        }
        return out
    }

    useEffect(() => {
        loadData()
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    async function loadData() {
        setLoading(true)
        try {
            // 05/10/2026 — le cinque letture qui sotto partivano UNA DOPO
            // L'ALTRA (config, template, clienti, invii, consensi): la tab
            // aspettava la somma di cinque giri di rete. Non dipendono l'una
            // dall'altra, quindi ora partono insieme e si elaborano nello
            // stesso ordine di prima.
            //
            // Della config si legge solo `marketing.website_url`: prima
            // arrivava l'intera Centralina Pro (oltre 100 KB) per un URL.
            const configPromise = (async () => {
                try {
                    const { data: cfgRow } = await supabase
                        .from('centralina_pro_config')
                        .select('website_url:config->marketing->website_url')
                        .eq('id', 'main')
                        .maybeSingle()
                    return (cfgRow as { website_url?: unknown } | null)?.website_url
                } catch {
                    return undefined
                }
            })()
            // `.then()` subito: le query Supabase partono solo quando qualcuno
            // le aspetta, senza questo resterebbero in fila come prima.
            const templatePromise = supabase
                .from('system_messages')
                .select('id, message_key, message_body, is_enabled, label, trigger_offset_hours')
                .then(r => r)
            // 05/10/2026 — PostgREST restituisce al massimo 1000 righe: i
            // clienti con data di nascita sono gia' 929, oltre il millesimo
            // sarebbero spariti in silenzio. Si legge a blocchi da 1000, con
            // un ordine fisso (id) perche' i blocchi non si sovrappongano.
            const customersPromise = (async () => {
                const righe: unknown[] = []
                for (let da = 0; ; da += 1000) {
                    const { data, error } = await supabase
                        .from('customers_extended')
                        .select('id, nome, cognome, email, telefono, data_nascita, ragione_sociale, denominazione, tipo_cliente, status')
                        .not('data_nascita', 'is', null)
                        .or('status.is.null,status.neq.blacklist')
                        .order('id', { ascending: true })
                        .range(da, da + 999)
                    if (error) return { data: null, error }
                    righe.push(...(data || []))
                    if (!data || data.length < 1000) break
                }
                return { data: righe, error: null }
            })()
            const sentPromise = supabase
                .from('birthday_messages')
                .select('customer_id, year, sent_at')
                .eq('year', currentYear)
                .then(r => r)
            const consentsPromise = supabase
                .from('user_consents')
                .select('user_id')
                .eq('consent_type', 'marketing')
                .eq('status', 'active')
                .then(r => r)

            // Carica l'URL del sito impostato in admin → Marketing →
            // Social Links (UI). Storage: centralina_pro_config.config.marketing.
            // Cade su https://dr7.app solo se il setting non c'è.
            const url = await configPromise
            if (typeof url === 'string' && url.trim()) setWebsiteUrl(url.trim())

            // Carica il template Pro "Messaggio Compleanno". Match per key
            // canonico, con fallback su label per coprire template rinominati
            // o creati con key custom (pro_custom_*).
            const { data: rows } = await templatePromise
            const candidates = (rows || []) as Array<{ id: string; message_key: string; message_body: string | null; is_enabled: boolean | null; label: string | null; trigger_offset_hours: number | null }>
            const direct = candidates.find(r => r.message_key === 'pro_marketing_compleanno')
            const labelMatch = !direct ? candidates.find(r => {
                const lbl = (r.label || '').toLowerCase()
                return lbl.includes('compleanno') && (r.is_enabled !== false) && r.message_body
            }) : null
            const tpl = direct || labelMatch
            // Anticipo/ritardo dell'invio automatico: stessa riga, stesso campo
            // che legge il cron. Ore -> giorni interi (positivo = prima).
            if (tpl) {
                setIdTemplateCompleanno(tpl.id)
                const ore = Number(tpl.trigger_offset_hours)
                setAnticipoGiorni(Number.isFinite(ore)
                    ? (ore >= 0 ? Math.floor(ore / 24) : -Math.floor(Math.abs(ore) / 24))
                    : 0)
            } else {
                setIdTemplateCompleanno(null)
                setAnticipoGiorni(0)
            }
            if (tpl?.message_body && tpl.is_enabled !== false) {
                setMessageTemplate(tpl.message_body)
                setProTemplateMissing(false)
            } else {
                setMessageTemplate('')
                setProTemplateMissing(true)
            }

            // Load customers with birthdays
            const { data: customersData, error: customersError } = await customersPromise

            if (customersError) throw customersError

            // Load sent birthday messages for current year
            const { data: sentData, error: sentError } = await sentPromise

            if (sentError && sentError.code !== '42P01') {
                logger.warn('birthday_messages table may not exist:', sentError)
            }

            const sentSet = new Set((sentData || []).map(s => s.customer_id))
            setSentRecords(sentData || [])

            // Load marketing consents
            const { data: consentsData } = await consentsPromise

            const consentSet = new Set((consentsData || []).map(c => c.user_id))

            // Process customers
            const today = new Date()
            today.setHours(0, 0, 0, 0)

            const processedCustomers: CustomerBirthday[] = (customersData || [])
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                .map((c: any) => {
                    const fullName = c.tipo_cliente === 'persona_fisica'
                        ? `${c.nome || ''} ${c.cognome || ''}`.trim()
                        : (c.ragione_sociale || c.denominazione || 'Cliente')

                    // Parse birthday and calculate days until
                    let daysUntil = -1
                    if (c.data_nascita) {
                        const birthDate = parseBirthday(c.data_nascita)
                        if (birthDate) {
                            daysUntil = calculateDaysUntilBirthday(birthDate, today)
                        }
                    }

                    return {
                        id: c.id,
                        full_name: fullName || 'Cliente',
                        phone: c.telefono,
                        email: c.email,
                        data_nascita: c.data_nascita,
                        days_until: daysUntil,
                        has_marketing_consent: consentSet.has(c.id),
                        already_sent_this_year: sentSet.has(c.id)
                    }
                })
                .filter((c: CustomerBirthday) => c.days_until >= 0) // Only future birthdays
                .sort((a: CustomerBirthday, b: CustomerBirthday) => a.days_until - b.days_until)

            setCustomers(processedCustomers)
        } catch (error) {
            console.error('Error loading birthday data:', error)
        } finally {
            setLoading(false)
        }
    }

    function parseBirthday(dateStr: string): Date | null {
        if (!dateStr) return null

        // Try different formats
        // Format: DD/MM/YYYY or DD-MM-YYYY
        const ddmmyyyy = dateStr.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
        if (ddmmyyyy) {
            return new Date(parseInt(ddmmyyyy[3]), parseInt(ddmmyyyy[2]) - 1, parseInt(ddmmyyyy[1]))
        }

        // Format: YYYY-MM-DD (ISO)
        const iso = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/)
        if (iso) {
            return new Date(parseInt(iso[1]), parseInt(iso[2]) - 1, parseInt(iso[3]))
        }

        return null
    }

    function calculateDaysUntilBirthday(birthDate: Date, today: Date): number {
        // Get this year's birthday
        let thisYearBirthday = new Date(today.getFullYear(), birthDate.getMonth(), birthDate.getDate())
        thisYearBirthday.setHours(0, 0, 0, 0)

        // If birthday has passed this year, get next year's
        if (thisYearBirthday < today) {
            thisYearBirthday = new Date(today.getFullYear() + 1, birthDate.getMonth(), birthDate.getDate())
        }

        const diffTime = thisYearBirthday.getTime() - today.getTime()
        return Math.ceil(diffTime / (1000 * 60 * 60 * 24))
    }

    function formatBirthday(dateStr: string | null): string {
        if (!dateStr) return '-'
        const date = parseBirthday(dateStr)
        if (!date) return dateStr
        return date.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' })
    }

    // Filtered customers
    const filteredCustomers = useMemo(() => {
        return customers.filter(c => {
            if (c.days_until > daysRange) return false
            if (showOnlyWithConsent && !c.has_marketing_consent) return false
            if (showOnlyWithPhone && !c.phone) return false
            if (showOnlyNotSent && c.already_sent_this_year) return false
            return true
        })
    }, [customers, daysRange, showOnlyWithConsent, showOnlyWithPhone, showOnlyNotSent])

    // Count of customers with birthdays in next 10 days (for badge — currently unused)
    const _upcomingCount = customers.filter(c => c.days_until <= 10 && !c.already_sent_this_year).length
    void _upcomingCount

    // Selectable customers (with phone, not yet sent)
    const selectableCustomers = filteredCustomers.filter(c => c.phone && !c.already_sent_this_year)

    // Toggle selection
    const toggleSelection = (id: string) => {
        const newSet = new Set(selectedIds)
        if (newSet.has(id)) {
            newSet.delete(id)
        } else {
            newSet.add(id)
        }
        setSelectedIds(newSet)
    }

    // Select all visible
    const selectAll = () => {
        const newSet = new Set(selectableCustomers.map(c => c.id))
        setSelectedIds(newSet)
    }

    // Deselect all
    const deselectAll = () => {
        setSelectedIds(new Set())
    }

    // Bulk send messages
    async function sendBulkMessages() {
        const toSend = filteredCustomers.filter(c => selectedIds.has(c.id) && c.phone && !c.already_sent_this_year)

        if (toSend.length === 0) {
            alert('Nessun cliente selezionato')
            return
        }

        if (proTemplateMissing || !messageTemplate.trim()) {
            alert('Template "Messaggio Compleanno" non configurato in Messaggi di Sistema Pro. Aprilo, scrivi il body e attivalo prima di inviare.')
            return
        }

        setBulkSending(true)
        let sent = 0
        let errors = 0
        const generatedCodes: string[] = []

        for (const customer of toSend) {
            try {
                // Genera due codici (Supercar + Lavaggio) e salvali nella
                // tabella `discount_codes` (stessa che usa il sito).
                let supercarCode = ''
                let lavaggioCode = ''
                try {
                    const codes = await generateBirthdayCodes(customer.full_name)
                    supercarCode = codes.supercarCode
                    lavaggioCode = codes.lavaggioCode
                } catch (codeError) {
                    console.error('Error saving discount code:', codeError)
                    errors++
                    continue
                }

                const firstName = customer.full_name.split(' ')[0]
                const personalizedMessage = applyBirthdayVariables(messageTemplate, firstName, supercarCode, lavaggioCode)

                let cleanPhone = customer.phone!.replace(/[\s\-+()]/g, '').replace(/[^\d]/g, '')
                if (cleanPhone.startsWith('00')) {
                    cleanPhone = cleanPhone.substring(2)
                }
                if (cleanPhone.length === 10) {
                    cleanPhone = '39' + cleanPhone
                }

                const response = await fetch('/.netlify/functions/send-whatsapp-notification', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        customMessage: personalizedMessage,
                        customPhone: cleanPhone
                    })
                })

                const result = await response.json()

                if (response.ok && result.success) {
                    // Record as sent
                    await supabase
                        .from('birthday_messages')
                        .insert({
                            customer_id: customer.id,
                            year: currentYear,
                            message_text: personalizedMessage,
                            sent_via: 'green_api'
                        })

                    setCustomers(prev => prev.map(c =>
                        c.id === customer.id ? { ...c, already_sent_this_year: true } : c
                    ))
                    generatedCodes.push(`${customer.full_name}: Supercar ${supercarCode} · Lavaggio ${lavaggioCode}`)
                    sent++
                } else {
                    errors++
                }

                // Small delay between messages (Green API rate limit)
                await new Promise(resolve => setTimeout(resolve, 1500))
            } catch (error) {
                console.error('Error sending to', customer.full_name, error)
                errors++
            }
        }

        setBulkSending(false)
        setSelectedIds(new Set())
        alert(`Invio completato!\n\nInviati: ${sent}\nErrori: ${errors}\n\nCodici generati:\n${generatedCodes.join('\n')}`)
    }

    async function sendBirthdayMessage(customer: CustomerBirthday) {
        if (!customer.phone) {
            alert('Questo cliente non ha un numero di telefono')
            return
        }

        if (proTemplateMissing || !messageTemplate.trim()) {
            alert('Template "Messaggio Compleanno" non configurato in Messaggi di Sistema Pro. Aprilo, scrivi il body e attivalo prima di inviare.')
            return
        }

        setSending(customer.id)

        try {
            // Genera due codici (Supercar + Lavaggio) nella tabella `discount_codes`.
            const { supercarCode, lavaggioCode } = await generateBirthdayCodes(customer.full_name)

            // Compila il template Pro: {nome}, {codice_supercar}, {codice_lavaggio}, ecc.
            const firstName = customer.full_name.split(' ')[0]
            const personalizedMessage = applyBirthdayVariables(messageTemplate, firstName, supercarCode, lavaggioCode)

            // Clean phone number
            let cleanPhone = customer.phone.replace(/[\s\-+()]/g, '').replace(/[^\d]/g, '')
            if (cleanPhone.startsWith('00')) {
                cleanPhone = cleanPhone.substring(2)
            }
            if (cleanPhone.length === 10) {
                cleanPhone = '39' + cleanPhone
            }

            // Send via Green API (automated)
            const response = await fetch('/.netlify/functions/send-whatsapp-notification', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    customMessage: personalizedMessage,
                    customPhone: cleanPhone
                })
            })

            const result = await response.json()

            if (!response.ok || !result.success) {
                throw new Error(result.error || result.message || 'Errore invio messaggio')
            }

            // Record the message as sent
            const { error: insertError } = await supabase
                .from('birthday_messages')
                .insert({
                    customer_id: customer.id,
                    year: currentYear,
                    message_text: personalizedMessage,
                    sent_via: 'green_api'
                })

            if (insertError) {
                console.error('Error recording birthday message:', insertError)
            }

            // Update local state
            setCustomers(prev => prev.map(c =>
                c.id === customer.id ? { ...c, already_sent_this_year: true } : c
            ))

            // Show success with both codes
            alert(`Messaggio inviato a ${customer.full_name}!\n\nSupercar (€100): ${supercarCode}\nLavaggio (€10): ${lavaggioCode}`)
        } catch (error: unknown) {
          const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error sending birthday message:', error)
            alert('Errore nell\'invio: ' + (_errMsg || 'Errore sconosciuto'))
        } finally {
            setSending(null)
        }
    }

    if (loading) {
        return (
            <div className="flex items-center justify-center py-20">
                <ScheletroTabella righe={8} colonne={5} className="w-full" />
            </div>
        )
    }

    // Real metrics derived from already-loaded customer + sent data.
    const compleanniOggi = customers.filter(c => c.days_until === 0).length
    // Il conteggio segue la finestra scelta nel filtro, non piu' 10 giorni
    // fissi: l'etichetta e il numero dicono la stessa cosa.
    const daAuguriInFinestra = customers.filter(c => c.days_until >= 0 && c.days_until <= daysRange).length
    const messaggiInviati = customers.filter(c => c.already_sent_this_year).length

    return (
        <div className="space-y-6">
            {/* Hero header */}
            <div className="rounded-2xl border border-theme-border bg-gradient-to-br from-theme-bg-secondary to-theme-bg-primary p-6 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex items-start gap-4 min-w-0">
                        <div className="w-12 h-12 rounded-2xl bg-dr7-gold/15 text-dr7-gold flex items-center justify-center shrink-0">
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M20 21v-8H4v8M21 13H3"/>
                                <path d="M12 13V8M8 8c0-2 4-2 4 0M16 8c0-2-4-2-4 0M4 21h16"/>
                            </svg>
                        </div>
                        <div className="min-w-0">
                            <h2 className="text-xl sm:text-2xl font-semibold text-theme-text-primary">Compleanni Marketing</h2>
                            <p className="text-sm text-theme-text-muted mt-1 max-w-2xl">
                                Automazione di auguri di compleanno e tracking degli invii in tempo reale per ottimizzare il fatturato.
                                {compleanniOggi > 0 && (
                                    <span className="ml-2 text-amber-400 font-medium">
                                        {compleanniOggi} compleanni oggi.
                                    </span>
                                )}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-3">
                        <Button variant="secondary" onClick={loadData} disabled={bulkSending}>
                            Aggiorna
                        </Button>
                        {selectedIds.size > 0 && (
                            <Button variant="primary" onClick={sendBulkMessages} disabled={bulkSending}>
                                {bulkSending ? 'Invio…' : `Invia a ${selectedIds.size}`}
                            </Button>
                        )}
                    </div>
                </div>
            </div>

            {/* KPI strip */}
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
                <KpiCardBD label="Compleanni Oggi" value={String(compleanniOggi)} accent="rose" icon="cake" />
                <KpiCardBD label={`Da Auguri (prossimi ${daysRange}gg)`} value={String(daAuguriInFinestra)} accent="amber" icon="clock" />
                <KpiCardBD label="Messaggi Inviati" value={String(messaggiInviati)} accent="green" icon="check" />
                <KpiCardBD label="Tasso di Apertura" value="—" accent="blue" icon="eye" decorative />
                <KpiCardBD label="Codici Convertiti" value="—" accent="purple" icon="ticket" decorative />
                <KpiCardBD label="Fatturato Generato" value="—" accent="gold" icon="euro" decorative />
            </div>

            {/* Quando partono gli auguri automatici. Scrive lo stesso campo che
                legge il cron (system_messages.trigger_offset_hours del template
                compleanno): qui e in Messaggi di Sistema Pro si vede sempre lo
                stesso valore. */}
            <div className="bg-theme-bg-tertiary p-4 rounded-lg border border-theme-border">
                <div className="flex flex-wrap items-center gap-3">
                    <label className="text-theme-text-primary text-sm font-medium">Invio automatico auguri</label>
                    <select
                        value={anticipoGiorni}
                        disabled={salvandoAnticipo || !idTemplateCompleanno}
                        onChange={(e) => salvaAnticipo(parseInt(e.target.value))}
                        className="bg-theme-bg-secondary border border-theme-border rounded px-3 py-1.5 text-theme-text-primary text-sm disabled:opacity-50"
                    >
                        {OPZIONI_ANTICIPO.map(g => (
                            <option key={g} value={g}>{etichettaAnticipo(g)}</option>
                        ))}
                    </select>
                    <span className="text-theme-text-muted text-sm">
                        {salvandoAnticipo
                            ? 'Salvataggio…'
                            : idTemplateCompleanno
                                ? `Il messaggio parte ${etichettaAnticipo(anticipoGiorni).toLowerCase()}, una volta all'anno per cliente.`
                                : 'Template compleanno non trovato in Messaggi di Sistema Pro.'}
                    </span>
                </div>
            </div>

            {/* Filters */}
            <div className="bg-theme-bg-tertiary p-4 rounded-lg border border-theme-border">
                <div className="flex flex-wrap gap-4 items-center justify-between">
                    <div className="flex flex-wrap gap-4 items-center">
                        {/* Days Range */}
                        <div className="flex items-center gap-2">
                            <label className="text-theme-text-muted text-sm">Prossimi</label>
                            <select
                                value={daysRange}
                                onChange={(e) => setDaysRange(parseInt(e.target.value))}
                                className="bg-theme-bg-secondary border border-theme-border rounded px-3 py-1.5 text-theme-text-primary text-sm"
                            >
                                {[1, 2, 3, 5, 7, 10, 14, 21, 30].map(g => (
                                    <option key={g} value={g}>{g === 1 ? '1 giorno' : `${g} giorni`}</option>
                                ))}
                            </select>
                        </div>

                        {/* Consent Filter */}
                        <label className="flex items-center gap-2 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={showOnlyWithConsent}
                                onChange={(e) => setShowOnlyWithConsent(e.target.checked)}
                                className="rounded border-theme-border bg-theme-bg-secondary text-dr7-gold focus:ring-dr7-gold"
                            />
                            <span className="text-theme-text-muted text-sm">Solo con consenso marketing</span>
                        </label>

                        {/* Phone Filter */}
                        <label className="flex items-center gap-2 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={showOnlyWithPhone}
                                onChange={(e) => setShowOnlyWithPhone(e.target.checked)}
                                className="rounded border-theme-border bg-theme-bg-secondary text-dr7-gold focus:ring-dr7-gold"
                            />
                            <span className="text-theme-text-muted text-sm">Solo con telefono</span>
                        </label>

                        {/* Not Sent Filter */}
                        <label className="flex items-center gap-2 cursor-pointer">
                            <input
                                type="checkbox"
                                checked={showOnlyNotSent}
                                onChange={(e) => setShowOnlyNotSent(e.target.checked)}
                                className="rounded border-theme-border bg-theme-bg-secondary text-dr7-gold focus:ring-dr7-gold"
                            />
                            <span className="text-theme-text-muted text-sm">Non ancora inviato quest'anno</span>
                        </label>
                    </div>

                    {/* Selection Controls */}
                    <div className="flex gap-2">
                        <Button variant="secondary" onClick={selectAll} disabled={selectableCustomers.length === 0}>
                            Seleziona tutti ({selectableCustomers.length})
                        </Button>
                        {selectedIds.size > 0 && (
                            <Button variant="danger" onClick={deselectAll}>
                                Deseleziona
                            </Button>
                        )}
                    </div>
                </div>
            </div>

            {/* Big inline anteprima removed — the compact "Messaggio Auguri
                Attivo" card in the bottom strip already shows the live
                template snippet, matching the marketing-dashboard design.
                The proTemplateMissing warning still surfaces in that card. */}

            {/* Customers Table */}
            <div className="bg-theme-bg-tertiary rounded-lg overflow-hidden border border-theme-border">
                <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm text-theme-text-muted">
                        <thead className="bg-theme-bg-secondary/50 text-theme-text-secondary uppercase font-medium">
                            <tr>
                                <th className="p-4 w-12"></th>
                                <th className="p-4">Cliente</th>
                                <th className="p-4">Telefono</th>
                                <th className="p-4">Data Nascita</th>
                                <th className="p-4 text-center">Giorni</th>
                                <th className="p-4 text-center">Consenso</th>
                                <th className="p-4 text-center">Stato Invio</th>
                                <th className="p-4 text-right">Azione</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-theme-border">
                            {filteredCustomers.map((customer) => (
                                <tr key={customer.id} className={`hover:bg-theme-bg-hover/50 transition-colors ${selectedIds.has(customer.id) ? 'bg-dr7-gold/10' : ''}`}>
                                    <td className="p-4">
                                        {customer.phone && !customer.already_sent_this_year ? (
                                            <input
                                                type="checkbox"
                                                checked={selectedIds.has(customer.id)}
                                                onChange={() => toggleSelection(customer.id)}
                                                className="rounded border-theme-border bg-theme-bg-secondary text-dr7-gold focus:ring-dr7-gold"
                                                disabled={bulkSending}
                                            />
                                        ) : (
                                            <span className="text-theme-text-muted">-</span>
                                        )}
                                    </td>
                                    <td className="p-4 font-medium text-theme-text-primary">{customer.full_name}</td>
                                    <td className="p-4">
                                        {customer.phone ? (
                                            <a href={`tel:${customer.phone}`} className="text-blue-400 hover:underline">
                                                <NumeroTelefono valore={customer.phone} />
                                            </a>
                                        ) : (
                                            <span className="text-theme-text-muted">-</span>
                                        )}
                                    </td>
                                    <td className="p-4">{formatBirthday(customer.data_nascita)}</td>
                                    <td className="p-4 text-center">
                                        <span className={`px-2 py-1 rounded text-xs font-medium ${
                                            customer.days_until === 0
                                                ? 'bg-green-900/50 text-green-300'
                                                : customer.days_until <= 3
                                                    ? 'bg-orange-900/50 text-orange-300'
                                                    : 'bg-theme-bg-tertiary text-theme-text-secondary'
                                        }`}>
                                            {customer.days_until === 0 ? 'OGGI' : `${customer.days_until}g`}
                                        </span>
                                    </td>
                                    <td className="p-4 text-center">
                                        {customer.has_marketing_consent ? (
                                            <span className="text-green-400" title="Consenso marketing attivo">
                                                <svg className="w-5 h-5 inline" fill="currentColor" viewBox="0 0 20 20">
                                                    <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                                                </svg>
                                            </span>
                                        ) : (
                                            <span className="text-theme-text-muted" title="Nessun consenso marketing">
                                                <svg className="w-5 h-5 inline" fill="currentColor" viewBox="0 0 20 20">
                                                    <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                                                </svg>
                                            </span>
                                        )}
                                    </td>
                                    <td className="p-4 text-center">
                                        {customer.already_sent_this_year ? (
                                            <span className="px-2 py-1 bg-green-900/50 text-green-300 rounded text-xs font-medium">
                                                INVIATO
                                            </span>
                                        ) : (
                                            <span className="px-2 py-1 bg-theme-bg-tertiary text-theme-text-secondary rounded text-xs font-medium">
                                                DA INVIARE
                                            </span>
                                        )}
                                    </td>
                                    <td className="p-4 text-right">
                                        <Button
                                            variant="primary"
                                            onClick={() => sendBirthdayMessage(customer)}
                                            disabled={!customer.phone || sending === customer.id}
                                            className="!py-1.5 !px-3 !text-xs"
                                        >
                                            {sending === customer.id ? (
                                                <span className="flex items-center gap-1">
                                                    <svg className="animate-spin h-3 w-3" viewBox="0 0 24 24">
                                                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                                                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                                                    </svg>
                                                    Invio...
                                                </span>
                                            ) : customer.already_sent_this_year ? (
                                                'Reinvia'
                                            ) : (
                                                <span className="flex items-center gap-1">
                                                    <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
                                                        <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
                                                    </svg>
                                                    WhatsApp
                                                </span>
                                            )}
                                        </Button>
                                    </td>
                                </tr>
                            ))}
                            {filteredCustomers.length === 0 && (
                                <tr>
                                    <td colSpan={8} className="p-8 text-center text-theme-text-muted">
                                        {customers.length === 0
                                            ? 'Nessun cliente con data di nascita registrata'
                                            : 'Nessun compleanno nei prossimi giorni con i filtri selezionati'}
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Legend */}
            <div className="bg-theme-bg-tertiary p-4 rounded-lg border border-theme-border">
                <h4 className="text-theme-text-primary font-semibold mb-2">Legenda</h4>
                <div className="flex flex-wrap gap-4 text-sm">
                    <div className="flex items-center gap-2">
                        <span className="px-2 py-1 bg-green-900/50 text-green-300 rounded text-xs font-medium">OGGI</span>
                        <span className="text-theme-text-muted">Compleanno oggi</span>
                    </div>
                    <div className="flex items-center gap-2">
                        <span className="px-2 py-1 bg-orange-900/50 text-orange-300 rounded text-xs font-medium">1-3g</span>
                        <span className="text-theme-text-muted">Compleanno imminente</span>
                    </div>
                    <div className="flex items-center gap-2">
                        <span className="text-green-400">
                            <svg className="w-4 h-4 inline" fill="currentColor" viewBox="0 0 20 20">
                                <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                            </svg>
                        </span>
                        <span className="text-theme-text-muted">Consenso marketing attivo</span>
                    </div>
                </div>
            </div>

            {/* Side panels — Performance / Conversioni / Top */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-5 shadow-sm">
                    <h3 className="text-sm font-semibold text-theme-text-primary mb-4">Performance Compleanni</h3>
                    <div className="flex items-center gap-4">
                        <DonutPct percent={customers.length > 0 ? (messaggiInviati / customers.length) * 100 : 0} total={customers.length} />
                        <ul className="flex-1 space-y-2 text-xs">
                            <PerfRow color="bg-green-500" label="Inviati" value={`${customers.length > 0 ? Math.round((messaggiInviati / customers.length) * 100) : 0}%`} />
                            <PerfRow color="bg-amber-500" label="Da inviare" value={`${customers.length > 0 ? Math.round(((customers.length - messaggiInviati) / customers.length) * 100) : 0}%`} />
                            <PerfRow color="bg-blue-500" label="Con consenso" value={`${customers.length > 0 ? Math.round((customers.filter(c => c.has_marketing_consent).length / customers.length) * 100) : 0}%`} />
                            <PerfRow color="bg-purple-500" label="Con telefono" value={`${customers.length > 0 ? Math.round((customers.filter(c => c.phone).length / customers.length) * 100) : 0}%`} />
                        </ul>
                    </div>
                </div>

                <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-5 shadow-sm">
                    <div className="flex items-center justify-between mb-4">
                        <h3 className="text-sm font-semibold text-theme-text-primary">Conversioni & Fatturato</h3>
                        <span className="text-[10px] uppercase tracking-wider text-theme-text-muted">decorativo</span>
                    </div>
                    <ul className="space-y-3 text-sm">
                        <li className="flex items-center justify-between">
                            <span className="text-theme-text-muted">Messaggi inviati</span>
                            <span className="text-theme-text-primary font-semibold">{messaggiInviati}</span>
                        </li>
                        <li className="flex items-center justify-between">
                            <span className="text-theme-text-muted">Codici generati</span>
                            <span className="text-theme-text-primary font-semibold">—</span>
                        </li>
                        <li className="flex items-center justify-between">
                            <span className="text-theme-text-muted">Tasso di conversione</span>
                            <span className="text-theme-text-primary font-semibold">—</span>
                        </li>
                        <li className="flex items-center justify-between">
                            <span className="text-theme-text-muted">Fatturato generato</span>
                            <span className="text-green-400 font-semibold">—</span>
                        </li>
                    </ul>
                    <p className="mt-3 text-[10px] text-theme-text-muted italic">
                        Saranno disponibili quando i codici compleanno saranno tracciati.
                    </p>
                </div>

                <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-5 shadow-sm">
                    <h3 className="text-sm font-semibold text-theme-text-primary mb-4">Prossimi Compleanni</h3>
                    {customers.length === 0 ? (
                        <p className="text-xs text-theme-text-muted">Nessun compleanno previsto.</p>
                    ) : (
                        <ul className="space-y-2 text-xs">
                            {customers.slice(0, 5).map(c => (
                                <li key={c.id} className="flex items-center justify-between gap-2">
                                    <span className="text-theme-text-primary truncate font-medium">{c.full_name}</span>
                                    <span className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded font-bold ${
                                        c.days_until === 0
                                            ? 'bg-rose-500/15 text-rose-400'
                                            : c.days_until <= 3
                                                ? 'bg-amber-500/15 text-amber-400'
                                                : 'bg-theme-bg-tertiary text-theme-text-muted'
                                    }`}>
                                        {c.days_until === 0 ? 'OGGI' : `+${c.days_until}g`}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </div>

            {/* Bottom strip — Impostazioni / Messaggio / Cronologia / Azioni */}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-5 shadow-sm">
                    <div className="flex items-center justify-between mb-3">
                        <h3 className="text-sm font-semibold text-theme-text-primary">Impostazioni Automazione</h3>
                        <span className="text-[10px] uppercase tracking-wider text-theme-text-muted">decorativo</span>
                    </div>
                    <ul className="space-y-2 text-xs">
                        <li className="flex justify-between"><span className="text-theme-text-muted">Stato</span><span className="text-green-400 font-semibold">Attiva</span></li>
                        <li className="flex justify-between"><span className="text-theme-text-muted">Anticipo</span><span className="text-theme-text-primary font-semibold">Segue il template (0 = giorno stesso)</span></li>
                        <li className="flex justify-between"><span className="text-theme-text-muted">Orario invio</span><span className="text-theme-text-primary font-semibold">~09:00 (Italia)</span></li>
                        <li className="flex justify-between"><span className="text-theme-text-muted">Canale</span><span className="text-theme-text-primary font-semibold">WhatsApp</span></li>
                        <li className="flex justify-between"><span className="text-theme-text-muted">Codice sconto</span><span className="text-theme-text-primary font-semibold">Auto</span></li>
                    </ul>
                </div>

                <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-5 shadow-sm">
                    <div className="flex items-center justify-between mb-3">
                        <h3 className="text-sm font-semibold text-theme-text-primary">Messaggio Auguri Attivo</h3>
                        <span className="text-[10px] uppercase tracking-wider text-theme-text-muted">live</span>
                    </div>
                    {proTemplateMissing ? (
                        <p className="text-xs text-amber-400">Template <code className="bg-theme-bg-tertiary px-1 rounded">pro_marketing_compleanno</code> mancante o disattivato.</p>
                    ) : messageTemplate ? (
                        <p className="text-xs text-theme-text-secondary line-clamp-6 leading-relaxed whitespace-pre-line">
                            {messageTemplate.slice(0, 240)}{messageTemplate.length > 240 ? '…' : ''}
                        </p>
                    ) : (
                        <ScheletroTesto righe={2} />
                    )}
                    <p className="mt-3 text-[10px] text-theme-text-muted">
                        Modifica in <span className="text-dr7-gold">Messaggi di Sistema Pro → Messaggio Compleanno</span>.
                    </p>
                </div>

                <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-5 shadow-sm">
                    <h3 className="text-sm font-semibold text-theme-text-primary mb-3">Cronologia Invii Recenti</h3>
                    {(() => {
                        const recentSent = customers.filter(c => c.already_sent_this_year).slice(0, 4)
                        if (recentSent.length === 0) {
                            return <p className="text-xs text-theme-text-muted">Nessun invio ancora registrato.</p>
                        }
                        return (
                            <ul className="space-y-2 text-xs">
                                {recentSent.map(c => (
                                    <li key={c.id} className="flex items-center justify-between gap-2">
                                        <span className="text-theme-text-primary truncate font-medium">{c.full_name}</span>
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-500/10 text-green-400 shrink-0">Inviato</span>
                                    </li>
                                ))}
                            </ul>
                        )
                    })()}
                </div>

                <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-5 shadow-sm">
                    <h3 className="text-sm font-semibold text-theme-text-primary mb-3">Azioni Rapide</h3>
                    <div className="space-y-2">
                        <button
                            onClick={loadData}
                            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl border border-theme-border bg-theme-bg-primary text-xs font-medium text-theme-text-secondary hover:border-dr7-gold/40 hover:text-theme-text-primary transition-colors"
                        >
                            <span className="text-dr7-gold">↻</span>
                            Aggiorna Lista
                        </button>
                        {selectedIds.size > 0 && (
                            <button
                                onClick={sendBulkMessages}
                                disabled={bulkSending}
                                className="w-full flex items-center gap-2 px-3 py-2 rounded-xl bg-dr7-gold text-white text-xs font-semibold hover:opacity-90 transition-opacity disabled:opacity-50"
                            >
                                <span>📨</span>
                                Invia a {selectedIds.size}
                            </button>
                        )}
                        <button
                            disabled
                            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl border border-theme-border bg-theme-bg-primary text-xs font-medium text-theme-text-muted opacity-60 cursor-not-allowed"
                        >
                            <span>👁</span>
                            Anteprima Messaggio
                        </button>
                        <button
                            disabled
                            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl border border-theme-border bg-theme-bg-primary text-xs font-medium text-theme-text-muted opacity-60 cursor-not-allowed"
                        >
                            <span>📊</span>
                            Esporta Report
                        </button>
                    </div>
                </div>
            </div>
        </div>
    )
}

/* ── Sub-components for Compleanni Marketing layout ────────────── */

function KpiCardBD(props: {
    label: string
    value: string
    accent: 'rose' | 'amber' | 'green' | 'blue' | 'purple' | 'gold'
    icon: 'cake' | 'clock' | 'check' | 'eye' | 'ticket' | 'euro'
    decorative?: boolean
}) {
    const accentMap: Record<typeof props.accent, { bg: string; text: string }> = {
        rose: { bg: 'bg-rose-500/10', text: 'text-rose-400' },
        amber: { bg: 'bg-amber-500/10', text: 'text-amber-400' },
        green: { bg: 'bg-green-500/10', text: 'text-green-400' },
        blue: { bg: 'bg-blue-500/10', text: 'text-blue-400' },
        purple: { bg: 'bg-purple-500/10', text: 'text-purple-400' },
        gold: { bg: 'bg-dr7-gold/10', text: 'text-dr7-gold' },
    }
    const a = accentMap[props.accent]
    const iconMap: Record<typeof props.icon, React.ReactElement> = {
        cake: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-8H4v8M21 13H3"/><path d="M12 13V8M8 8c0-2 4-2 4 0M16 8c0-2-4-2-4 0M4 21h16"/></svg>,
        clock: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>,
        check: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6L9 17l-5-5"/></svg>,
        eye: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>,
        ticket: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5h18a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-4V7a2 2 0 0 1 2-2z"/><line x1="13" y1="5" x2="13" y2="19"/></svg>,
        euro: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 10h12M4 14h9M19 6.7A6.6 6.6 0 0 0 14.3 5C10.8 5 8 7.8 8 11.3v1.4C8 16.2 10.8 19 14.3 19c1.8 0 3.4-.6 4.7-1.7"/></svg>,
    }
    return (
        <div className={`rounded-2xl border bg-theme-bg-secondary p-4 shadow-sm hover:shadow-md transition-shadow ${props.decorative ? 'border-theme-border/60 opacity-90' : 'border-theme-border'}`}>
            <div className="flex items-start justify-between gap-2 mb-2">
                <span className="text-[11px] text-theme-text-muted uppercase tracking-wider">{props.label}</span>
                <span className={`w-8 h-8 rounded-xl flex items-center justify-center ${a.bg} ${a.text}`}>
                    {iconMap[props.icon]}
                </span>
            </div>
            <p className="text-xl font-bold text-theme-text-primary truncate">{props.value}</p>
            {props.decorative && <p className="text-[10px] text-theme-text-muted mt-0.5">decorativo</p>}
        </div>
    )
}

function DonutPct({ percent, total }: { percent: number; total: number }) {
    const r = 28
    const c = 2 * Math.PI * r
    const dash = (Math.min(100, Math.max(0, percent)) / 100) * c
    return (
        <div className="relative w-24 h-24 shrink-0">
            <svg viewBox="0 0 64 64" className="w-full h-full -rotate-90">
                <circle cx="32" cy="32" r={r} fill="none" stroke="currentColor" strokeWidth="8" className="text-theme-bg-tertiary" />
                <circle
                    cx="32" cy="32" r={r}
                    fill="none" stroke="currentColor" strokeWidth="8"
                    strokeDasharray={`${dash} ${c - dash}`}
                    strokeLinecap="round"
                    className="text-green-400"
                />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-xl font-bold text-theme-text-primary leading-none">{total}</span>
                <span className="text-[9px] uppercase tracking-wider text-theme-text-muted mt-0.5">Total</span>
            </div>
        </div>
    )
}

function PerfRow({ color, label, value }: { color: string; label: string; value: string }) {
    return (
        <li className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 min-w-0">
                <span className={`w-2.5 h-2.5 rounded-sm shrink-0 ${color}`} />
                <span className="text-theme-text-secondary truncate">{label}</span>
            </span>
            <span className="text-theme-text-primary font-semibold tabular-nums">{value}</span>
        </li>
    )
}

// Export birthday count for badge in navigation
// eslint-disable-next-line react-refresh/only-export-components

// Il contatore vive in src/hooks/useBirthdayCount.ts: importarlo da qui
// tirerebbe l'intera tab nel chunk principale del gestionale.
export { useBirthdayCount } from '../../../hooks/useBirthdayCount'

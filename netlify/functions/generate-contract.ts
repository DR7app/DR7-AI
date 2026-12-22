import { Handler } from '@netlify/functions'
import fs from 'fs'
import path from 'path'
import { clausolaKasko } from '../../src/utils/clausolaKasko'
import { tipoDaEtichetta } from '../../src/utils/tipoCategoria'
import { createClient } from '@supabase/supabase-js'
import { PDFDocument, rgb, StandardFonts, PDFName, PDFArray, PDFDict, PDFString, PDFHexString, concatTransformationMatrix, popGraphicsState, pushGraphicsState, rectangle, clip, endPath } from 'pdf-lib'
import { contenutoPng, posizioneLogo } from './utils/riquadroLogo'
import { caricaAsset } from './utils/mandatoRatePdf'
import { requireAuth } from './require-auth'
import { computeRentalBillingDays } from './utils/computeRentalBillingDays'
import { loadBusinessConfig, businessRowForServiceType } from './utils/businessConfig'
import { datiContrattoMancanti, elencoLeggibile } from './utils/datiContrattoMancanti'
import { createHash, randomUUID } from 'crypto'
import QRCode from 'qrcode'
import { funzioneFerma, businessDaServiceType } from './utils/systemControl'
import { percorsoStorage } from '../../src/utils/percorsoStorage'
import { tariffaSforoKm, kmInclusiContratto } from '../../src/utils/sforoKmContratto'
import { TERRITORIO_CONFIG_KEY, quadroContratto, territorioContratto } from '../../src/utils/condizioniConsegna'
import { aggiungiRigheConsegna } from './utils/righeConsegnaContratto'
import { nellaLinguaDelTelefono } from './utils/i18n'
import { formatIbanGroups } from '../../src/utils/ibanValidation'
import {
    adattaCorpo, campi2026, eModello2026, leggiPostiFirma, noteContratto, postiFirma, ruoloFirmatario, ruoloProprietario,
    scriviNote, segnaPostiFirma, socioVandalici, spunta, timbraLocatore, type Persona, type PostoFirma,
} from './utils/contratto2026'
import { isPrenotazioneTour } from '../../src/utils/prenotazioneTour'

const supabaseUrl = process.env.VITE_SUPABASE_URL!
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY!
const supabaseKeyType = process.env.SUPABASE_SERVICE_ROLE_KEY ? 'service_role' : 'anon'
console.log('[generate-contract] supabase keyType:', supabaseKeyType)

const supabase = createClient(supabaseUrl, supabaseServiceKey)

/**
 * Nome del modello PDF da usare per questa prenotazione.
 *
 * Si legge la categoria del mezzo e si cerca il suo `contract_template` in
 * Centralina Pro > Categorie & Fascia, sulla riga del business della
 * prenotazione (Mare, Aria, Soggiorni hanno le proprie categorie) con
 * fallback su `main`.
 *
 * Nessuna categoria, nessun modello impostato o categoria non trovata ->
 * 'master_contract.pdf', il comportamento storico.
 */
/**
 * Modello del BUSINESS, per convenzione sul nome del file nel bucket
 * `templates`. E' lo stesso meccanismo del Noleggio Terra, che usa
 * `master_contract.pdf`: ogni business ha il suo file e lo si carica dalla
 * sua tab Contratti.
 *
 * Un contratto di noleggio barca non e' un contratto di noleggio auto: se il
 * file del business non esiste si ricade sul master, ma il posto per metterlo
 * c'e' e non serve toccare il codice.
 */
function modelloDelBusiness(serviceType?: string | null): string {
    switch (String(serviceType || '').toLowerCase()) {
        case 'boat_rental': return 'contract_mare.pdf'
        case 'heli_rental': return 'contract_aria.pdf'
        case 'stay_rental': return 'contract_soggiorni.pdf'
        default: return 'master_contract.pdf'
    }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function resolveTemplateName(booking: any): Promise<string> {
    const MASTER = 'master_contract.pdf'
    void MASTER
    try {
        const categoria = String(
            booking?.booking_details?.vehicle?.category
            || booking?.booking_details?.vehicle_category
            || booking?.category
            || ''
        ).trim()

        let cat = categoria
        if (!cat && booking?.vehicle_id) {
            const { data: v } = await supabase.from('vehicles').select('category').eq('id', booking.vehicle_id).maybeSingle()
            cat = String(v?.category || '').trim()
        }
        // Mare, Aria e Soggiorni non hanno categorie sulle prenotazioni: si
        // passa direttamente al modello del business.
        if (!cat) return modelloDelBusiness(booking?.service_type)

        const { business, main } = await loadBusinessConfig(supabase, booking?.service_type)
        const cerca = (cfg: Record<string, unknown> | null): string | null => {
            const list = cfg?.categories
            if (!Array.isArray(list)) return null
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const row = (list as any[]).find(c => String(c?.id || '').toLowerCase() === cat.toLowerCase())
            const nome = String(row?.contract_template || '').trim()
            return nome || null
        }
        const perCategoria = cerca(business) || cerca(main)
        if (perCategoria) return perCategoria
        return modelloDelBusiness(booking?.service_type)
    } catch (e) {
        console.warn('[generate-contract] resolveTemplateName fallito, uso il modello del business:', (e as Error).message)
        return modelloDelBusiness(booking?.service_type)
    }
}


/**
 * Helper: popola i campi AcroForm "Azienda" del contratto.
 * Nomi field VERIFICATI sul template master_contract.pdf (63 field totali).
 *
 * Sezione AZIENDA del template (9 field):
 *   CompanyName                         → Regione sociale
 *   CompanyEmail                        → E mail aziendale
 *   CompanyAddress                      → Sede legale
 *   CompanyPhone                        → Telefono
 *   CompanyRepresentativeName           → Nome e cognome (rappresentante legale)
 *   CompanyRepresentativeIDNumber       → Numero carta d'identita'
 *   CompanyRepresentativeIDIssueDate    → Data rilascio
 *   CompanyRepresentativeIDExpiryDate   → Data scadenza
 *   CompanyRepresentativeIDIssuePlace   → Luogo rilascio
 *
 * NOTA: il template NON ha un field per "Codice fiscale / partita iva"
 * dell'azienda — il box visibile e' solo testo statico, non compilabile.
 * Per fixarlo definitivamente serve aggiornare il PDF aggiungendo un
 * AcroForm text field chiamato `CompanyVAT` sopra il box.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildAziendaFields(customer: any, booking: any, isAzienda: boolean): Record<string, string> {
    if (!isAzienda) return {}
    const ragSoc = customer?.ragione_sociale || customer?.denominazione || booking?.customer_name || ''
    // Aziende: indirizzo in sede_legale (preferito) o indirizzo_azienda.
    const indir = customer?.sede_legale
        || customer?.indirizzo_azienda
        || customer?.indirizzo
        || customer?.sede_operativa
        || ''
    const tel = customer?.telefono || ''
    const email = customer?.email || ''
    const piva = customer?.partita_iva || ''
    // Rappresentante legale (per ora opzionale — i dati sono in customer.metadata
    // o in colonne dedicate se aggiunte).
    const repName = customer?.rappresentante_legale_nome
        || customer?.rappresentante_nome
        || customer?.metadata?.rappresentante?.nome
        || ''
    const repIdNum = customer?.rappresentante_documento_numero
        || customer?.metadata?.rappresentante?.documento_numero
        || ''
    const repIdIssueDate = customer?.rappresentante_documento_rilascio
        || customer?.metadata?.rappresentante?.documento_rilascio
        || ''
    const repIdExpiryDate = customer?.rappresentante_documento_scadenza
        || customer?.metadata?.rappresentante?.documento_scadenza
        || ''
    const repIdIssuePlace = customer?.rappresentante_documento_luogo
        || customer?.metadata?.rappresentante?.documento_luogo
        || ''

    return {
        // Field PDF AcroForm veri (verificati)
        CompanyName: ragSoc,
        CompanyEmail: email,
        CompanyAddress: indir,
        CompanyPhone: tel,
        CompanyRepresentativeName: repName,
        CompanyRepresentativeIDNumber: repIdNum,
        CompanyRepresentativeIDIssueDate: repIdIssueDate ? new Date(repIdIssueDate).toLocaleDateString('it-IT') : '',
        CompanyRepresentativeIDExpiryDate: repIdExpiryDate ? new Date(repIdExpiryDate).toLocaleDateString('it-IT') : '',
        CompanyRepresentativeIDIssuePlace: repIdIssuePlace,
        // CompanyVAT non esiste nel template attuale: lo popoliamo comunque
        // cosi' quando il template verra' aggiornato per includere il field,
        // il valore arrivera' senza bisogno di tocco al codice.
        CompanyVAT: piva,
    }
}

/**
 * Il LOCATORE: DR7 stessa. Sul modello uniforme la sezione "DATI LOCATORE"
 * e' vuota come tutte le altre, quindi va riempita a ogni contratto invece di
 * essere stampata nel PDF.
 *
 * I valori si possono cambiare da Centralina Pro (`config.locatore`) senza
 * toccare il codice; senza quella chiave valgono questi, gli stessi che
 * stampa la fattura.
 */
interface DatiLocatore {
    ragione_sociale: string
    email: string
    sede_legale: string
    telefono: string
    piva: string
    logo_url: string
}
const LOCATORE_PREDEFINITO: DatiLocatore = {
    ragione_sociale: 'DR7 S.p.A.',
    email: 'info@dr7.app',
    sede_legale: 'Via del Fangario 25, 09122 Cagliari (CA)',
    telefono: '+39 345 790 5205',
    piva: '04104640927',
    logo_url: 'https://dr7.app/DR7logo1.png',
}
function datiLocatore(config: Record<string, unknown> | null | undefined): DatiLocatore {
    // `partita_iva` e' il nome che usa Centralina Pro; `piva` resta accettato
    // per le righe salvate prima che la sezione esistesse.
    const l = (config?.locatore || {}) as Partial<DatiLocatore> & { partita_iva?: string }
    const primoPieno = (...v: (string | undefined)[]) => v.find(x => typeof x === 'string' && x.trim() !== '') || ''
    return {
        ragione_sociale: primoPieno(l.ragione_sociale, LOCATORE_PREDEFINITO.ragione_sociale),
        email: primoPieno(l.email, LOCATORE_PREDEFINITO.email),
        sede_legale: primoPieno(l.sede_legale, LOCATORE_PREDEFINITO.sede_legale),
        telefono: primoPieno(l.telefono, LOCATORE_PREDEFINITO.telefono),
        piva: primoPieno(l.partita_iva, l.piva, LOCATORE_PREDEFINITO.piva),
        logo_url: primoPieno(l.logo_url, LOCATORE_PREDEFINITO.logo_url),
    }
}

/** Rettangolo di una casella del modulo, con la pagina su cui sta. */
interface Riquadro { pagina: number; x: number; y: number; w: number; h: number }

/**
 * I riquadri di un campo del modulo, dall'alto in basso.
 *
 * Serve perche' sul modello uniforme alcune caselle hanno un nome inventato
 * dall'editor PDF (`Testo4`, `text_59ujqk`) e, peggio, `Testo4` e' UN campo
 * ripetuto su TRE caselle diverse: riempirlo dal modulo scriverebbe lo stesso
 * testo in tutte e tre. Si prendono quindi le coordinate e si scrive sopra,
 * casella per casella.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
/**
 * Su quale pagina sta davvero una casella.
 *
 * 09/09/2026 — Non si guarda il suo `/P`: prima di appiattire il modulo il
 * codice riscrive `/P` su tutti i widget e, per i campi con piu' di un widget
 * (`Testo4`, `Insurance`: il nome sta sul padre, non sull'annotazione), non
 * trovava la pagina e ripiegava sulla prima. Cosi' i dati del locatore
 * finivano stampati sopra al logo della prima pagina e il nome della Kasko in
 * mezzo alla riga della patente. La pagina vera e' quella che ha il widget
 * nei propri `/Annots`; `/P` resta come ultima spiaggia.
 */
/** L'indice della pagina che ha questo widget nei propri /Annots, o null. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function paginaDagliAnnots(pdfDoc: any, w: any): number | null {
    const pagine = pdfDoc.getPages()
    for (let i = 0; i < pagine.length; i++) {
        const annotsRaw = pagine[i].node.get(PDFName.of('Annots'))
        if (!annotsRaw) continue
        const annots = pdfDoc.context.lookup(annotsRaw)
        if (!(annots instanceof PDFArray)) continue
        for (let j = 0; j < annots.size(); j++) {
            if (pdfDoc.context.lookup(annots.get(j)) === w.dict) return i
        }
    }
    return null
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function paginaDelWidget(pdfDoc: any, w: any): number {
    const pagine = pdfDoc.getPages()
    const daAnnots = paginaDagliAnnots(pdfDoc, w)
    if (daAnnots !== null) return daAnnots
    try {
        const pRef = w.P()
        let idx = 0
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        pagine.forEach((pg: any, i: number) => { if (pg.ref === pRef) idx = i })
        return idx
    } catch {
        return 0
    }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function riquadriDelCampo(pdfDoc: any, form: any, nome: string): Riquadro[] {
    try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const campo = form.getFields().find((f: any) => f.getName() === nome)
        if (!campo) return []
        const out: Riquadro[] = []
        for (const w of campo.acroField.getWidgets()) {
            const r = w.getRectangle()
            out.push({ pagina: paginaDelWidget(pdfDoc, w), x: r.x, y: r.y, w: r.width, h: r.height })
        }
        return out.sort((a, b) => (a.pagina - b.pagina) || (b.y - a.y))
    } catch (e) {
        console.warn(`[generate-contract] riquadri di '${nome}' non letti:`, (e as Error).message)
        return []
    }
}

/**
 * 10/09/2026 — I nomi che il modello puo' dare al riquadro delle penali. Uno
 * solo (`PenaliLista`) oppure due affiancati (`PenaliColonna1/2`), come la
 * vecchia tabella a due colonne.
 */
const CASELLE_PENALI = new Set([
    'PenaliLista', 'Penali', 'TabellaPenali', 'PenaliEAddebiti',
    'PenaliColonna1', 'PenaliColonna2',
])

/**
 * Disegna l'elenco delle penali dentro i riquadri del modello come una tabella:
 * una penale per riga, righe alte uguali in tutte le colonne e un filetto di
 * separazione sotto ciascuna, come la tabella stampata di prima. Corpo del
 * testo e altezza riga si calcolano sul riquadro, cosi' una categoria con
 * poche penali riempie lo spazio e una con tante rientra lo stesso.
 */
function disegnaTabellaPenali(
    pagine: any[],
    colonne: { rq: Riquadro; righe: string[] }[],
    font: any,
): void {
    const nRighe = Math.max(...colonne.map(c => c.righe.length), 1)
    const altezzaUtile = Math.min(...colonne.map(c => c.rq.h)) - 4
    const larghezzaUtile = Math.min(...colonne.map(c => c.rq.w)) - 10

    // L'elenco cambia da Centralina Pro: la riga si allarga fino a riempire il
    // riquadro (mai oltre 18 punti, altrimenti le penali si perdono nel vuoto)
    // e si stringe quanto serve quando le voci sono tante. Nessun minimo fisso:
    // meglio scritto piccolo che scritto fuori dal riquadro.
    const altezzaRiga = Math.min(18, altezzaUtile / nRighe)

    // Il corpo segue l'altezza della riga e scende ancora finche' la penale col
    // nome piu' lungo non sta nella colonna.
    let corpo = Math.min(7.5, altezzaRiga * 0.68)
    const piuLunga = colonne.flatMap(c => c.righe).reduce((a, b) => (a.length >= b.length ? a : b), '')
    while (corpo > 3.5 && font.widthOfTextAtSize(piuLunga, corpo) > larghezzaUtile) corpo -= 0.25

    for (const { rq, righe } of colonne) {
        const pg = pagine[rq.pagina]
        if (!pg) continue
        const alto = rq.y + rq.h - 2
        righe.forEach((riga, i) => {
            const cima = alto - i * altezzaRiga
            pg.drawText(riga, {
                x: rq.x + 5,
                y: cima - altezzaRiga + (altezzaRiga - corpo) / 2 + corpo * 0.22,
                size: corpo,
                font,
                color: rgb(0, 0, 0),
            })
            // Filetto sotto la riga, tranne l'ultima: e' il bordo del riquadro.
            if (i < righe.length - 1) {
                pg.drawLine({
                    start: { x: rq.x + 2, y: cima - altezzaRiga },
                    end: { x: rq.x + rq.w - 2, y: cima - altezzaRiga },
                    thickness: 0.4,
                    color: rgb(0.72, 0.72, 0.72),
                })
            }
        })
    }
    console.log(`[generate-contract] Penali: ${nRighe} righe, corpo ${corpo}, riga ${altezzaRiga.toFixed(1)}pt`)
}

// Helper function to sanitize text for WinAnsi encoding
// Transliterates Cyrillic and other non-Latin characters to Latin equivalents
function sanitizeForPDF(text: string): string {
    if (!text) return ''

    // Cyrillic to Latin transliteration map (for characters that look similar)
    const cyrillicToLatin: Record<string, string> = {
        // Uppercase
        'А': 'A', 'В': 'B', 'Е': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O',
        'Р': 'P', 'С': 'C', 'Т': 'T', 'У': 'Y', 'Х': 'X',
        // Lowercase
        'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x',
        // Other common Cyrillic
        'Б': 'B', 'Г': 'G', 'Д': 'D', 'Ж': 'Zh', 'З': 'Z', 'И': 'I', 'Й': 'Y',
        'Л': 'L', 'П': 'P', 'Ф': 'F', 'Ц': 'Ts', 'Ч': 'Ch', 'Ш': 'Sh', 'Щ': 'Shch',
        'Ы': 'Y', 'Э': 'E', 'Ю': 'Yu', 'Я': 'Ya',
        'б': 'b', 'г': 'g', 'д': 'd', 'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'y',
        'л': 'l', 'п': 'p', 'ф': 'f', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'shch',
        'ы': 'y', 'э': 'e', 'ю': 'yu', 'я': 'ya',
        'Ё': 'Yo', 'ё': 'yo', 'Ъ': '', 'ъ': '', 'Ь': '', 'ь': ''
    }

    // Replace Cyrillic characters with Latin equivalents
    let result = text
    for (const [cyrillic, latin] of Object.entries(cyrillicToLatin)) {
        result = result.replace(new RegExp(cyrillic, 'g'), latin)
    }

    // Remove any remaining non-WinAnsi characters
    result = result.replace(/[^\x20-\x7E\xA0-\xFF\u20AC]/g, '')

    // Normalize whitespace
    return result.replace(/\s+/g, ' ').trim()
}

/**
 * 10/09/2026 — Riempie una casella "elenco" del contratto: il testo arriva gia'
 * su piu' righe (una penale per riga) e deve restare cosi'. `sanitizeForPDF`
 * schiaccerebbe tutto su una riga sola, quindi qui si ripulisce riga per riga.
 * Il corpo del testo si abbassa da 8 a 4 punti finche' l'elenco non ci sta
 * dentro il riquadro disegnato nel PDF: una categoria con quaranta penali
 * stampa piccolo, ma stampa tutto.
 */
function riempiCasellaMultiriga(field: any, testo: string): void {
    const righe = testo.split('\n').map(r => sanitizeForPDF(r)).filter(r => r !== '')
    const pulito = righe.join('\n')
    try { field.enableMultiline() } catch { /* il modello la dichiara gia' */ }
    try { field.disableRichFormatting() } catch { /* non e' un campo rich text */ }

    // Misure del riquadro: senza widget si resta sul corpo 7 di default.
    let larghezza = 0
    let altezza = 0
    try {
        for (const w of field.acroField.getWidgets()) {
            const r = w.getRectangle()
            larghezza = Math.max(larghezza, r.width)
            altezza = Math.max(altezza, r.height)
        }
    } catch { /* misure non leggibili */ }

    let corpo = 7
    if (larghezza > 12 && altezza > 12) {
        for (const prova of [8, 7, 6.5, 6, 5.5, 5, 4.5, 4]) {
            // Helvetica: una lettera occupa circa mezzo corpo in larghezza.
            const perRiga = Math.max(1, Math.floor((larghezza - 6) / (prova * 0.5)))
            const totale = righe.reduce((n, r) => n + Math.max(1, Math.ceil(r.length / perRiga)), 0)
            if (totale * prova * 1.15 <= altezza - 4) { corpo = prova; break }
            corpo = prova
        }
    }

    try { field.setFontSize(corpo) } catch { /* il campo tiene l'aspetto sul widget */ }
    try {
        for (const w of field.acroField.getWidgets()) {
            w.dict.set(PDFName.of('DA'), PDFString.of(`/Helvetica ${corpo} Tf 0 g`))
        }
    } catch { /* il campo tiene gia' l'aspetto sul campo */ }
    field.setText(pulito)
}

// 2026-07-13: Riconduzione contratto per ESTENSIONE (nessuna nuova firma).
// Ristampa la firma autografa originale (salvata su signature_requests.
// signature_image) sul PDF rigenerato con le nuove date, aggiunge una pagina di
// attestazione, mantiene la firma 'signed' e invia il PDF via WhatsApp. Ritorna
// null se non c'e' immagine firma (contratto legacy) → il chiamante mantiene il
// PDF firmato originale intatto.
async function reconductSignedContract(params: {
    supabase: any; booking: any; signedReqs: any[]; newUnsignedPdfBytes: Uint8Array
    contractNumber: string; pickupDate: Date; dropoffDate: Date; customerPhone: string
}): Promise<string | null> {
    const { supabase, booking, signedReqs, newUnsignedPdfBytes, contractNumber, pickupDate, dropoffDate, customerPhone } = params
    const signedReq = signedReqs[0] // firmatario primario (per attestazione + update)
    // Firmatari distinti (guidatori / garante), dedup per telefono/email/nome,
    // in ordine di firma. La LOCATORE (Ilenia) è sempre disegnata a parte.
    const distinctSigners: any[] = []
    const seenSigners = new Set<string>()
    for (const r of [...signedReqs].sort((a, b) => new Date(a.signed_at || 0).getTime() - new Date(b.signed_at || 0).getTime())) {
        const k = String(r.signer_phone || r.signer_email || r.signer_name || r.id)
        if (seenSigners.has(k)) continue
        seenSigners.add(k)
        distinctSigners.push(r)
    }
    // La firma DR7 è ELETTRONICA via OTP (eIDAS), NON un'immagine autografa: la
    // "firma" è l'attestazione. Quindi la riconduzione NON richiede un'immagine —
    // rigenera il contratto con le nuove date + pagina di attestazione che cita
    // la firma OTP originale. Se in futuro ci fosse anche un'immagine firma
    // (signature_image) la ristampiamo, ma non è necessaria.
    // 2026-07-16 (direzione): il ricondotto mostra la firma CON le nuove date.
    // Re-render FEDELE del certificato di firma esistente (sigilli "DR7 Trust
    // Verified Seal" identici a Trustera: nome, data firma ORIGINALE, cert ID, QR
    // verifica, AuditTrail, logo) sul PDF nuove-date, dai DATI della firma
    // originale. Valido per la clausola di riconduzione sottoscritta: NON e' una
    // firma nuova, e' la rappresentazione della firma gia' apposta.
    const pdfDoc = await PDFDocument.load(newUnsignedPdfBytes)
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica)
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold)
    {
        const origHash = String(signedReq.signed_pdf_hash || signedReq.original_pdf_hash || signedReq.id || '').replace(/[^a-f0-9]/gi, '')
        const certId = `TR-${new Date().getFullYear()}-${(origHash || 'DR7TRUST0').slice(0, 8).toUpperCase()}`
        const verifyUrl = `https://dr7trust.com/verify/${origHash || signedReq.id || ''}`
        let qrImage: any = null
        try { qrImage = await pdfDoc.embedPng(new Uint8Array(await QRCode.toBuffer(verifyUrl, { type: 'png', width: 300, margin: 1, color: { dark: '#000000ff', light: '#ffffff00' } }))) }
        catch (e: any) { console.warn('[reconduct] QR non generato:', e?.message) }
        let logoImage: any = null
        try { const lr = await fetch('https://dr7trust.com/dr7trust-logo.png'); if (lr.ok) logoImage = await pdfDoc.embedPng(new Uint8Array(await lr.arrayBuffer())) }
        catch (e: any) { console.warn('[reconduct] logo non caricato:', e?.message) }

        const grayC = rgb(0.35, 0.35, 0.35), lightGrayC = rgb(0.75, 0.75, 0.75), darkGreen = rgb(0.06, 0.35, 0.18)
        const drawSeal = (pg: any, signerName: string, signedAtIso: string | undefined, sx: number, sy: number, scala = 1) => {
            const sw = 130, sh = 42
            if (scala !== 1) pg.pushOperators(pushGraphicsState(), concatTransformationMatrix(scala, 0, 0, scala, sx * (1 - scala), sy * (1 - scala)))
            // 17/12/2026: senza sfondo ne' cornice, come DR7 Trust (coprirebbe il timbro).
            const headerY = sy + sh - 12
            if (logoImage) {
                const hLogoH = 9, hLogoW = (logoImage.width / logoImage.height) * hLogoH
                pg.drawImage(logoImage, { x: sx + 4, y: headerY - 1, width: hLogoW, height: hLogoH })
                pg.drawText('Verified Seal', { x: sx + 4 + hLogoW + 2, y: headerY + 1, size: 4.5, font, color: lightGrayC })
            } else {
                pg.drawText('DR7 Trust  Verified Seal', { x: sx + 4, y: headerY + 1, size: 4.5, font: fontBold, color: grayC })
            }
            const infoX = sx + 4, infoY = headerY - 9
            pg.drawText(signerName || 'Firmatario', { x: infoX, y: infoY, size: 5.5, font: fontBold, color: rgb(0.1, 0.1, 0.1) })
            const d = new Date(signedAtIso || new Date().toISOString())
            const dd = String(d.getDate()).padStart(2, '0'), mo = String(d.getMonth() + 1).padStart(2, '0'), yy = d.getFullYear(), hh = String(d.getHours()).padStart(2, '0'), mi = String(d.getMinutes()).padStart(2, '0')
            pg.drawText(`${dd}/${mo}/${yy} — ${hh}:${mi} CET`, { x: infoX, y: infoY - 7, size: 4, font, color: grayC })
            pg.drawText(`ID: ${certId}`, { x: infoX, y: infoY - 13, size: 3.5, font, color: lightGrayC })
            if (qrImage) pg.drawImage(qrImage, { x: sx + sw - 13 - 4, y: infoY - 3, width: 13, height: 13 })
            pg.drawText('Verifica ', { x: sx + 4, y: sy + 2, size: 3, font, color: lightGrayC })
            pg.drawText('AuditTrail', { x: sx + 4 + font.widthOfTextAtSize('Verifica ', 3), y: sy + 2, size: 3, font: fontBold, color: darkGreen })
            if (logoImage) { const lH = 6, lW = (logoImage.width / logoImage.height) * lH; pg.drawImage(logoImage, { x: sx + sw - lW - 4, y: sy + 1, width: lW, height: lH }) }
            if (scala !== 1) pg.pushOperators(popGraphicsState())
        }
        try {
            const pages = pdfDoc.getPages()
            const lastPage = pages[pages.length - 1]
            const { width: lastW } = lastPage.getSize()
            // Posizioni come Trustera: LOCATORE x=40; 1° guidatore x=230; 2°
            // guidatore x=437; ulteriori firmatari (garante) centrati in basso.
            const sealPos = (i: number) => i === 0 ? { x: 230, y: 135 } : i === 1 ? { x: 437, y: 135 } : { x: (lastW - 130) / 2, y: 35 }
            const posti = leggiPostiFirma(pdfDoc)
            if (posti) {
                // Modello 2026: ogni firmatario nei suoi riquadri.
                const metti = (nome: string, quando: string | undefined, dove: PostoFirma[] | undefined) =>
                    (dove || []).forEach(q => pages[q.p - 1] && drawSeal(pages[q.p - 1], nome, quando, q.x, q.y, q.s))
                metti('Ilenia Campagnola', signedReq.signed_at, posti.locatore)
                for (const s of distinctSigners) {
                    const nome = s.signer_name || booking.customer_name || ''
                    metti(nome, s.signed_at, posti[ruoloFirmatario(nome, s.signer_phone, booking.booking_details, booking.customer_name || '')])
                }
            } else {
                drawSeal(lastPage, 'Ilenia Campagnola', signedReq.signed_at, 40, 135) // FIRMA LOCATORE (azienda)
                distinctSigners.forEach((s, i) => {
                    const p = sealPos(i)
                    drawSeal(lastPage, s.signer_name || (i === 0 ? (booking.customer_name || '') : ''), s.signed_at, p.x, p.y)
                })
            }
        } catch (e: any) { console.error('[reconduct] disegno sigilli fallito:', e?.message) }
    }

    const nowRome = new Date().toLocaleString('it-IT', { timeZone: 'Europe/Rome' })
    const origSignedRome = signedReq.signed_at ? new Date(signedReq.signed_at).toLocaleString('it-IT', { timeZone: 'Europe/Rome' }) : 'N/D'
    const newUnsignedHash = createHash('sha256').update(Buffer.from(newUnsignedPdfBytes)).digest('hex')
    const page = pdfDoc.addPage([595.28, 841.89]); const { width, height } = page.getSize()
    const black = rgb(0, 0, 0), gray = rgb(0.4, 0.4, 0.4), gold = rgb(0.83, 0.69, 0.22), lightGray = rgb(0.95, 0.95, 0.95)
    let y = height - 60
    page.drawText('ATTESTAZIONE DI RICONDUZIONE CONTRATTO', { x: 50, y, size: 16, font: fontBold, color: black }); y -= 8
    page.drawLine({ start: { x: 50, y }, end: { x: width - 50, y }, thickness: 2, color: gold }); y -= 30
    page.drawRectangle({ x: 45, y: y - 120, width: width - 90, height: 130, color: lightGray, borderColor: rgb(0.85, 0.85, 0.85), borderWidth: 1 })
    page.drawText('ESTENSIONE NOLEGGIO', { x: 55, y, size: 10, font: fontBold, color: gray }); y -= 20
    for (const [label, value] of [['Documento:', contractNumber || 'N/A'], ['Cliente:', signedReq.signer_name || booking.customer_name || ''], ['Firma originale (OTP eIDAS) del:', origSignedRome], ['Email OTP:', signedReq.signer_email || ''], ['Nuovo ritiro:', pickupDate.toLocaleDateString('it-IT')], ['Nuova riconsegna:', dropoffDate.toLocaleDateString('it-IT')], ['Data riconduzione:', nowRome]] as [string, string][]) {
        page.drawText(label, { x: 55, y, size: 10, font: fontBold, color: black }); page.drawText(String(value), { x: 200, y, size: 10, font, color: black }); y -= 18
    }
    y -= 28
    for (const line of ['Il presente contratto e stato ricondotto alle nuove date di noleggio a', 'seguito del pagamento dell\'estensione richiesta dal cliente.', '', 'Ai sensi della clausola di riconduzione accettata e sottoscritta dal', 'cliente al momento della firma originale, l\'estensione NON richiede una', 'nuova firma: la firma elettronica avanzata gia apposta resta valida ed', 'efficace anche per le nuove date sopra indicate.']) {
        page.drawText(line, { x: 55, y, size: 10, font, color: black }); y -= 16
    }
    y -= 20
    page.drawText('DR7 S.p.A. - Via del Fangario 25, 09122 Cagliari (CA) - P.IVA 04104640927', { x: 55, y, size: 8, font, color: gray })

    const signedPdfBytes = await pdfDoc.save()
    const signedPdfHash = createHash('sha256').update(Buffer.from(signedPdfBytes)).digest('hex')
    // 26/09/2026 — percorso passato da percorsoStorage: un nome con accenti o spazi
    // faceva rifiutare il file allo storage (incidente firma "Huracán").
    const fileName = percorsoStorage(`signed/${contractNumber || booking.id}_ricondotto_${Date.now()}.pdf`)
    const { error: upErr } = await supabase.storage.from('contracts').upload(fileName, signedPdfBytes, { contentType: 'application/pdf', upsert: false })
    if (upErr) { console.error('[reconduct] upload fallito:', upErr.message); return null }
    const { data: pub } = supabase.storage.from('contracts').getPublicUrl(fileName)
    const signedPdfUrl = pub.publicUrl

    // Aggiorna il record firma col ricondotto. In try/catch: un problema DB non
    // deve MAI bloccare l'invio del contratto al cliente. Nessuna dipendenza da
    // colonne extra → NESSUNA migration necessaria per la riconduzione.
    try {
        await supabase.from('signature_requests').update({ signed_pdf_url: signedPdfUrl, signed_pdf_hash: signedPdfHash, original_pdf_hash: newUnsignedHash, updated_at: new Date().toISOString() }).eq('id', signedReq.id)
    } catch (e: any) { console.warn('[reconduct] update signature_requests fallito (non blocca invio):', e?.message) }
    try {
        const GREEN_API_INSTANCE_ID = process.env.GREEN_API_INSTANCE_ID, GREEN_API_TOKEN = process.env.GREEN_API_TOKEN
        // Interruttore System Control: WhatsApp spento = contratto ricondotto ma non inviato.
        const fermaWa = await funzioneFerma('invio_whatsapp', businessDaServiceType((booking as { service_type?: string | null }).service_type))
        if (fermaWa) console.warn('[generate-contract] invio saltato: ' + fermaWa)
        // 15/10/2026 (direzione): il ricondotto partiva SOLO al numero del
        // cliente. Ora va a TUTTI quelli che hanno firmato (2° guidatore,
        // garante, fideiussori), un invio per numero.
        const numeri: string[] = []
        for (const raw of [customerPhone, ...distinctSigners.map(s => s.signer_phone)]) {
            let n = String(raw || '').replace(/\D/g, '')
            if (n.startsWith('00')) n = n.substring(2)
            if (n.length === 10) n = '39' + n
            if (n.length >= 8 && !numeri.includes(n)) numeri.push(n)
        }
        if (GREEN_API_INSTANCE_ID && GREEN_API_TOKEN && numeri.length > 0 && !fermaWa) {
            const cacheBustedUrl = `${signedPdfUrl}${signedPdfUrl.includes('?') ? '&' : '?'}v=${Date.now()}`
            // 2026-07-16: caption editabile da Messaggi di Sistema Pro
            // (template pro_contratto_ricondotto_estensione). Variabili:
            // {numero_contratto}/{contratto}, {data_riconsegna}/{data}. Fallback
            // hardcoded se il template manca o e' disattivato.
            const dataRiconsegna = dropoffDate.toLocaleDateString('it-IT')
            let caption = `Contratto ${contractNumber || ''} aggiornato per estensione fino al ${dataRiconsegna} — firma gia valida, nessuna nuova firma richiesta. DR7`
            try {
                const { data: tpl } = await supabase.from('system_messages')
                    .select('message_body, is_enabled')
                    .eq('message_key', 'pro_contratto_ricondotto_estensione').maybeSingle()
                if (tpl?.message_body && tpl.is_enabled !== false) {
                    caption = String(tpl.message_body)
                        .split('{numero_contratto}').join(contractNumber || '')
                        .split('{contratto}').join(contractNumber || '')
                        .split('{data_riconsegna}').join(dataRiconsegna)
                        .split('{data}').join(dataRiconsegna)
                }
            } catch (e: any) { console.warn('[reconduct] template caption fallback:', e?.message) }
            for (const cleanPhone of numeri) {
                try {
                    await fetch(`https://api.greenapi.com/waInstance${GREEN_API_INSTANCE_ID}/sendFileByUrl/${GREEN_API_TOKEN}`, {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ chatId: `${cleanPhone}@c.us`, urlFile: cacheBustedUrl, fileName: `${contractNumber || booking.id}_ricondotto.pdf`, caption: await nellaLinguaDelTelefono(cleanPhone, caption) }),
                    })
                } catch (e: any) { console.error(`[reconduct] WhatsApp errore verso ${cleanPhone}:`, e?.message) }
            }
        }
    } catch (e: any) { console.error('[reconduct] WhatsApp errore:', e?.message) }
    return signedPdfUrl
}

/** Le firme valide della prenotazione, dalla piu' recente. */
// 2026-07-16 FIX (Ricardo Garbati): la firma puo' essere legata alla
// prenotazione via booking_id OPPURE via contract_id: si cerca in entrambi i
// modi, altrimenti la riconduzione non scattava e partiva una nuova richiesta.
async function firmeApposte(bookingId: string): Promise<any[]> {
    const { data: byBooking } = await supabase
        .from('signature_requests').select('*')
        .eq('booking_id', bookingId).eq('status', 'signed')
        .order('signed_at', { ascending: false })
    if (byBooking && byBooking.length > 0) return byBooking
    const { data: ctrRows } = await supabase.from('contracts').select('id').eq('booking_id', bookingId)
    const contractIds = (ctrRows || []).map((c: any) => c.id).filter(Boolean)
    if (contractIds.length === 0) return []
    const { data: byContract } = await supabase
        .from('signature_requests').select('*')
        .in('contract_id', contractIds).eq('status', 'signed')
        .order('signed_at', { ascending: false })
    return byContract || []
}

/** La firma e' sul modello 2026? Lo dice il PDF firmato; null = PDF non leggibile. */
async function firmataSulModello2026(firma: any): Promise<boolean | null> {
    const m = String(firma?.signed_pdf_url || '').match(/\/storage\/v1\/object\/(?:public|sign)\/([^/]+)\/(.+?)(?:\?.*)?$/)
    if (!m) return null
    try {
        const { data, error } = await supabase.storage.from(m[1]).download(decodeURIComponent(m[2]))
        if (error || !data) return null
        return leggiPostiFirma(await PDFDocument.load(await data.arrayBuffer(), { updateMetadata: false })) !== null
    } catch (e) {
        console.warn('[generate-contract] PDF firmato non letto:', (e as Error).message)
        return null
    }
}

/** Il contratto in uso fino al 15/12/2026 (netlify.toml, included_files). */
function leggiModelloPrecedente(): Uint8Array {
    const rel = path.join('netlify', 'functions', 'assets', 'contratto', 'modello-precedente.pdf')
    for (const base of [process.env.LAMBDA_TASK_ROOT, process.cwd()]) {
        if (!base) continue
        try { return new Uint8Array(fs.readFileSync(path.join(base, rel))) } catch { /* prossimo */ }
    }
    throw new Error('Modello di contratto precedente non trovato')
}

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, body: 'Method Not Allowed' }

    // Require authentication
    const { error: authErr } = await requireAuth(event)
    if (authErr) return authErr
    }

    try {
        // `resign`: la modifica appena salvata e' di quelle che, per la
        // configurazione Contratto & Modifiche, impongono la RIFIRMA. In quel
        // caso il contratto vecchio non vale piu' per NESSUNO dei firmatari —
        // vedi il blocco 8a-bis.
        // `verificaDati`: chi chiama dal gestionale chiede di NON stampare un
        // contratto con le caselle vuote — si torna l'elenco di cosa manca e
        // il tab apre la scheda cliente. Le generazioni automatiche (webhook,
        // pagamento) non lo passano: li' un contratto incompleto e' comunque
        // meglio di nessun contratto.
        const { bookingId, reconduct, motivo, resign, verificaDati } = JSON.parse(event.body || '{}')

        if (!bookingId) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Missing bookingId' }) }
        }

        console.log(`[generate-contract] Starting for booking ${bookingId}`)

        // Check environment variables
        if (!supabaseUrl || !supabaseServiceKey) {
            const error = 'Missing Supabase environment variables'
            console.error(`[generate-contract] ${error}`)
            return { statusCode: 500, body: JSON.stringify({ error }) }
        }

        // 1. Fetch Booking Data
        const { data: booking, error: bookingError } = await supabase
            .from('bookings')
            .select('*, booking_details')
            .eq('id', bookingId)
            .single()

        if (bookingError || !booking) {
            const error = `Booking not found: ${bookingError?.message || 'No booking data'}`
            console.error(`[generate-contract] ${error}`)
            return { statusCode: 404, body: JSON.stringify({ error }) }
        }

        // Block contract generation for non-rental bookings (car wash, mechanical, etc.)
        const svcType = booking.service_type || booking.booking_details?.service_type || ''
        if (svcType === 'car_wash' || svcType === 'mechanical_service' || svcType === 'mechanical') {
            console.log(`[generate-contract] Skipping — service_type=${svcType} is not a car rental`)
            return { statusCode: 200, body: JSON.stringify({ success: false, skipped: true, reason: `Contratto non necessario per ${svcType}` }) }
        }
        // 02/12/2026 (direzione): tour (Aria/Mare/Soggiorni o Terra con autista)
        // = il cliente e' passeggero, nessun contratto da firmare.
        if (isPrenotazioneTour(booking)) {
            console.log(`[generate-contract] Skipping — booking ${bookingId} e' un tour con autista`)
            return { statusCode: 200, body: JSON.stringify({ success: false, skipped: true, reason: 'Contratto non necessario per un tour con autista' }) }
        }

        // 2. Fetch Customer Data
        // Priority order:
        // 1. booking.booking_details.customer.customerId (admin-created bookings)
        // 2. booking.user_id (website bookings)
        // 3. Fallback to booking data directly if no customer record found
        const customerId = booking.booking_details?.customer?.customerId || booking.booking_details?.customer?.id || booking.user_id
        let customer = null
        let matchedBy = 'none'

        // Resolve email/phone from booking or booking_details.customer (fallback for older bookings missing top-level fields)
        const resolvedEmail = booking.customer_email || booking.booking_details?.customer?.email
        const resolvedPhone = booking.customer_phone || booking.booking_details?.customer?.phone
        const resolvedName = booking.customer_name || booking.booking_details?.customer?.fullName

        console.log(`[generate-contract] Fetching customer. booking_details.customer.customerId: ${booking.booking_details?.customer?.customerId}, booking_details.customer.id: ${booking.booking_details?.customer?.id}, user_id: ${booking.user_id}, resolved ID: ${customerId}, Email: ${resolvedEmail}, Phone: ${resolvedPhone}`)

        // 1. Try by customer ID (most reliable)
        if (customerId) {
            const { data: cData, error: cError } = await supabase.from('customers_extended').select('*').eq('id', customerId).single()
            if (cError) console.error('[generate-contract] Error fetching by ID:', cError)
            if (cData) {
                console.log('[generate-contract] Found customer by ID:', cData.id, cData.nome, cData.cognome)
                customer = cData
                matchedBy = 'id'
            }
        }

        // 2. Fallback: Try by email
        // roadmap #19: nemmeno l'email e' univoca — la stessa casella (quella
        // dell'agenzia, o dell'admin) puo' stare su piu' lead distinte. Prima
        // si prendeva la piu' recente (`order updated_at .limit(1)`): stesso
        // identico difetto gia' corretto per telefono e nome, rimasto qui.
        // Ora si usa SOLO se identifica un UNICO cliente.
        if (!customer && resolvedEmail) {
            console.log('[generate-contract] Fallback: Fetching by email from customers_extended...', resolvedEmail)
            const { data: emailRows, error: cError } = await supabase.from('customers_extended').select('*').ilike('email', resolvedEmail)
            if (cError) console.error('[generate-contract] Error fetching by email:', cError)
            if (Array.isArray(emailRows) && emailRows.length === 1) {
                customer = emailRows[0]
                matchedBy = 'email'
                console.log('[generate-contract] Found customer by Email (univoco):', customer?.id, customer?.nome, customer?.cognome)
            } else if (Array.isArray(emailRows) && emailRows.length > 1) {
                console.warn(`[generate-contract] Email ${resolvedEmail} condivisa da ${emailRows.length} lead: salto il match per email (roadmap #19). Servono id per non intestare al cliente sbagliato.`)
            }
        }

        // 3. Fallback: Try by phone number (multiple format variations)
        if (!customer && resolvedPhone) {
            console.log('[generate-contract] Fallback: Fetching by phone from customers_extended...', resolvedPhone)
            let phone = resolvedPhone.replace(/\D/g, '')
            if (phone.startsWith('00')) phone = phone.substring(2)
            if (phone.length === 10 && phone.startsWith('3')) phone = '39' + phone
            // Try exact match, with prefix, and without prefix
            const phoneVariants = [phone]
            if (phone.startsWith('39') && phone.length === 12) phoneVariants.push(phone.substring(2)) // without 39
            if (phone.length === 10) phoneVariants.push('39' + phone) // with 39
            phoneVariants.push('+' + phone) // with +

            // roadmap #19: due o piu' lead possono condividere lo STESSO numero e
            // restano SEPARATE. Non si sceglie una a caso (prima: "piu' recente"),
            // altrimenti il contratto viene intestato alla persona sbagliata (caso
            // Mario Ambu). Il telefono si usa SOLO se identifica un UNICO cliente.
            const phoneMatches = new Map<string, typeof customer>()
            for (const pv of phoneVariants) {
                const { data: rows } = await supabase.from('customers_extended').select('*').eq('telefono', pv)
                for (const r of (rows || [])) phoneMatches.set(r.id, r)
            }
            if (phoneMatches.size === 1) {
                customer = [...phoneMatches.values()][0]
                matchedBy = 'phone'
                console.log('[generate-contract] Found customer by Phone (univoco):', customer?.id, customer?.nome, customer?.cognome)
            } else if (phoneMatches.size > 1) {
                console.warn(`[generate-contract] Telefono ${resolvedPhone} condiviso da ${phoneMatches.size} lead: salto il match per telefono (roadmap #19). Servono id/email per non intestare al cliente sbagliato.`)
            }
        }

        // 4. Fallback: Try by customer name in customers_extended
        if (!customer && resolvedName) {
            console.log('[generate-contract] Fallback: Fetching by name from customers_extended...')
            const nameParts = resolvedName.trim().split(/\s+/)
            if (nameParts.length >= 2) {
                // roadmap #19: gli omonimi restano lead separate. Uso il nome SOLO se
                // identifica un UNICO cliente, mai il "piu' recente".
                const { data: nameRows } = await supabase.from('customers_extended').select('*')
                    .or(`and(nome.ilike.%${nameParts[0]}%,cognome.ilike.%${nameParts[nameParts.length - 1]}%),and(nome.ilike.%${nameParts[nameParts.length - 1]}%,cognome.ilike.%${nameParts[0]}%)`)
                if (Array.isArray(nameRows) && nameRows.length === 1) {
                    customer = nameRows[0]
                    matchedBy = 'name'
                    console.log('[generate-contract] Found customer by Name (univoco):', customer?.id, customer?.nome, customer?.cognome)
                } else if (Array.isArray(nameRows) && nameRows.length > 1) {
                    console.warn(`[generate-contract] Nome "${resolvedName}" condiviso da ${nameRows.length} lead: salto il match per nome (roadmap #19).`)
                }
            }
        }

        // 5. Last resort: Try basic customers table
        if (!customer && resolvedEmail) {
            console.log('[generate-contract] Fallback: Fetching by email from basic customers...')
            const { data: cData } = await supabase.from('customers').select('*').eq('email', resolvedEmail).limit(1).maybeSingle()
            if (cData) {
                console.log('[generate-contract] Found customer by Email (basic):', cData.id, cData.full_name)
                customer = { ...cData, tipo_cliente: 'persona_fisica', nome: cData.full_name?.split(' ')[0] || '', cognome: cData.full_name?.split(' ').slice(1).join(' ') || '', indirizzo: cData.notes }
                matchedBy = 'basic_customers'
            }
        }

        console.log(`[generate-contract] Customer resolution: matched by "${matchedBy}", customer ID: ${customer?.id || 'NONE'}`)

        // AUTO-LINKING: If we found a customer but the booking wasn't linked, link it now!
        // roadmap #19: si scrive `bookings.user_id` SOLO se il match e' certo.
        // Ogni fallback qui sopra ormai aggancia solo se il criterio identifica
        // un UNICO cliente; l'unica eccezione e' `basic_customers` (tabella
        // legacy, `.limit(1)`), che quindi non deve mai essere persistita:
        // scriverla renderebbe DEFINITIVO un aggancio incerto e da li' in poi
        // contratto, fattura, messaggi e cauzioni punterebbero alla lead
        // sbagliata senza piu' possibilita' di accorgersene.
        if (customer && !customerId && matchedBy !== 'basic_customers') {
            console.log(`[generate-contract] Auto-linking booking ${bookingId} to customer ${customer.id}`)
            const { error: linkError } = await supabase
                .from('bookings')
                .update({ user_id: customer.id })
                .eq('id', bookingId)

            if (linkError) {
                console.error('[generate-contract] Failed to auto-link booking:', linkError)
            } else {
                console.log('[generate-contract] Booking successfully auto-linked to customer')
            }
        }

        // Final fallback: Use booking data directly if no customer record exists
        if (!customer) {
            console.warn('[generate-contract] WARNING: No customer record found by any method! Using booking data as fallback.')
            const bd = booking.booking_details?.customer || {}
            const nameParts = (resolvedName || '').split(' ')
            customer = {
                tipo_cliente: 'persona_fisica',
                nome: bd.firstName || nameParts[0] || '',
                cognome: bd.lastName || nameParts.slice(1).join(' ') || '',
                email: resolvedEmail || '',
                telefono: resolvedPhone || '',
                indirizzo: bd.address || '',
                codice_fiscale: bd.taxCode || bd.codiceFiscale || '',
                numero_patente: bd.licenseNumber || bd.driverLicense || '',
                patente: bd.licenseNumber || bd.driverLicense || '',
                data_nascita: bd.birthDate || null,
                luogo_nascita: bd.birthPlace || null,
                citta_residenza: bd.city || null,
                provincia_residenza: bd.province || null,
                codice_postale: bd.zipCode || null,
                data_rilascio_patente: bd.licenseIssueDate || null,
            }
            console.log('[generate-contract] Using fallback customer data:', JSON.stringify(customer))
        }

        // 2b. Fetch Vehicle Data (to get plate and other details if missing in booking)
        // Lookup priority: vehicle_id > vehicle_plate > display_name.
        // The name fallback breaks when booking.vehicle_name and
        // vehicles.display_name drift apart (typos like "Turbo S cabrio"
        // vs "Turbo cabrio", trailing spaces, apostrophes). When that
        // happens AND we only matched by name, vehicleData ends up null
        // and the contract prints Targa/Categoria as blank/"standard".
        let vehicleData = null
        if (booking.vehicle_id) {
            const { data: vData } = await supabase.from('vehicles').select('*').eq('id', booking.vehicle_id).maybeSingle()
            vehicleData = vData
        }
        if (!vehicleData && booking.vehicle_plate) {
            const { data: vData } = await supabase.from('vehicles').select('*').eq('plate', booking.vehicle_plate).maybeSingle()
            vehicleData = vData
        }
        if (!vehicleData && booking.vehicle_name) {
            const { data: vData } = await supabase.from('vehicles').select('*').eq('display_name', booking.vehicle_name).maybeSingle()
            vehicleData = vData
        }

        // 3. Prepare Data
        console.log('[generate-contract] Customer data summary:', {
            id: customer?.id,
            nome: customer?.nome,
            cognome: customer?.cognome,
            codice_fiscale: customer?.codice_fiscale,
            indirizzo: customer?.indirizzo,
            citta_residenza: customer?.citta_residenza,
            provincia_residenza: customer?.provincia_residenza,
            codice_postale: customer?.codice_postale,
            data_nascita: customer?.data_nascita,
            luogo_nascita: customer?.luogo_nascita,
            patente: customer?.patente,
            numero_patente: customer?.numero_patente,
            tipo_cliente: customer?.tipo_cliente,
        })

        // CRITICAL: Always prefer customers_extended data over booking snapshot data
        // The booking stores a snapshot (customer_name, customer_email) at creation time,
        // but the customers_extended record has the authoritative/corrected data.
        const clientName = customer?.tipo_cliente === 'azienda'
            ? (customer.denominazione || booking.customer_name || '')
            : (customer?.nome || customer?.cognome)
                ? `${customer.nome || ''} ${customer.cognome || ''}`.trim()
                : (customer?.full_name || booking.customer_name || '')
        const rawAddress = customer?.indirizzo || booking.booking_details?.customer?.address || ''
        const civico = customer?.numero_civico || ''
        const clientAddress = civico ? `${rawAddress} ${civico}`.trim() : rawAddress
        const clientVat = customer?.tipo_cliente === 'azienda' ? customer.partita_iva : customer?.codice_fiscale
        const driverLicense = customer?.numero_patente || customer?.patente || customer?.driver_license_number || ''
        const isAzienda = customer?.tipo_cliente === 'azienda' || customer?.tipo_cliente === 'pubblica_amministrazione'

        console.log('[generate-contract] Resolved contract data:', { clientName, clientAddress, clientVat, driverLicense })

        // ─── Dati mancanti ────────────────────────────────────────────────
        // Il controllo sta QUI e non nei tab: il contratto si genera da
        // Prenotazioni, da Contratti ("Rigenera"), dai Preventivi accettati e
        // dal salvataggio della prenotazione, e ognuno se n'era dimenticato
        // almeno una volta. Un punto solo, quello che stampa.
        const campiMancanti = datiContrattoMancanti(customer)
        if (campiMancanti.length > 0) {
            console.warn(`[generate-contract] Scheda cliente incompleta (${campiMancanti.length}):`, campiMancanti.join(', '))
            if (verificaDati) {
                return {
                    statusCode: 422,
                    body: JSON.stringify({
                        error: `Dati mancanti sulla scheda cliente: ${elencoLeggibile(campiMancanti)}`,
                        datiMancanti: campiMancanti,
                        customerId: customer?.id || null,
                        customerName: clientName || booking.customer_name || '',
                    }),
                }
            }
        }

        // Vehicle Data Prep
        const vehicleName = vehicleData?.display_name || booking.vehicle_name || ''
        const vehiclePlate = vehicleData?.plate || booking.vehicle_plate || ''

        // Smart parse vehicle details
        let parsedColor = vehicleData?.metadata?.color || booking.vehicle_color || ''
        let parsedFuel = vehicleData?.metadata?.fuel || booking.vehicle_fuel || ''
        let parsedSeats = vehicleData?.metadata?.seats || booking.booking_details?.vehicle?.seats || ''
        let parsedBrand = vehicleData?.make || ''
        let parsedModel = vehicleData?.model || ''

        // 1. Extract Color if missing
        if (!parsedColor) {
            const colors = ['White', 'Black', 'Blue', 'Red', 'Silver', 'Grey', 'Gray', 'Orange', 'Green', 'Yellow', 'Bianca', 'Nera', 'Blu', 'Rossa', 'Grigia', 'Arancione', 'Verde', 'Gialla', 'Anthracite', 'Beige', 'Gold', 'Oro'];
            for (const color of colors) {
                if (vehicleName.toLowerCase().includes(color.toLowerCase())) {
                    parsedColor = color;
                    break;
                }
            }
        }

        // 2. Extract Brand & Model if missing
        let nameForModel = vehicleName;
        // Remove color from name for cleaner model extraction
        if (parsedColor) {
            const regex = new RegExp(`\\b${parsedColor}\\b`, 'i');
            nameForModel = nameForModel.replace(regex, '').trim().replace(/\s+/g, ' ');
        }

        if (!parsedBrand) {
            parsedBrand = vehicleName.split(' ')[0]; // Assume first word is brand
        }
        if (!parsedModel) {
            const brandRegex = new RegExp(`^${parsedBrand}`, 'i');
            parsedModel = nameForModel.replace(brandRegex, '').trim().replace(/^[-–]\s*/, '');
        }

        // 3. Default Fuel if missing
        if (!parsedFuel) {
            const lowerName = vehicleName.toLowerCase();
            if (lowerName.includes('ducato') || lowerName.includes('vito') || lowerName.includes('scudo') || lowerName.includes('talento') || lowerName.includes('trafic') || lowerName.includes('transit') || lowerName.includes('diesel')) {
                parsedFuel = 'Diesel';
            } else if (lowerName.includes('hybrid') || lowerName.includes('ibrid')) {
                parsedFuel = 'Ibrida';
            } else if (lowerName.includes('electric') || lowerName.includes('elettric')) {
                parsedFuel = 'Elettrica';
            } else {
                parsedFuel = 'Benzina';
            }
        }

        // 4. Default Seats if missing
        if (!parsedSeats) {
            const lowerName = vehicleName.toLowerCase();
            if (lowerName.includes('panda') || lowerName.includes('500') || lowerName.includes('smart') || lowerName.includes('twizy') || lowerName.includes('mx-5') || lowerName.includes('124')) {
                parsedSeats = '4'; // Small cars / roadsters (MX-5 is 2 actually, but let's stick to simple logic or refine)
                if (lowerName.includes('mx-5') || lowerName.includes('124')) parsedSeats = '2';
            } else if (lowerName.includes('ducato') || lowerName.includes('vito') || lowerName.includes('van') || lowerName.includes('scudo')) {
                parsedSeats = '3';
                if (lowerName.includes('9 posti') || lowerName.includes('passenger') || lowerName.includes('combi')) parsedSeats = '9';
            } else {
                parsedSeats = '5'; // Standard
            }
        }


        const pickupDate = new Date(booking.pickup_date)
        const dropoffDate = new Date(booking.dropoff_date)
        // Numero contratto UNIVOCO. NON usare il count: riusa i numeri dopo
        // una cancellazione e collide su generazioni ravvicinate → duplicati
        // come DR71208 su clienti diversi. Su una RIGENERAZIONE manteniamo il
        // numero gia' assegnato alla prenotazione (NON lo ricalcoliamo, così
        // un contratto esistente non cambia mai numero); altrimenti prendiamo
        // MAX(suffisso)+1 e verifichiamo che sia libero.
        let contractNumber: string
        const { data: existingForBooking } = await supabase
            .from('contracts')
            .select('contract_number, created_at')
            .eq('booking_id', bookingId)
            .order('created_at', { ascending: false })
            .limit(1)
        const existingNumber = existingForBooking?.[0]?.contract_number
        if (existingNumber && /^DR7\d+$/.test(existingNumber)) {
            contractNumber = existingNumber
        } else {
            const { data: allNums } = await supabase.from('contracts').select('contract_number')
            let maxN = 999 // così il primo nuovo è DR71000
            for (const r of allNums || []) {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const m = /^DR7(\d+)$/.exec((r as any).contract_number || '')
                if (m) { const n = parseInt(m[1], 10); if (n > maxN) maxN = n }
            }
            let candidate = maxN + 1
            // Best-effort unicità: salta eventuali numeri già presi.
            for (let i = 0; i < 50; i++) {
                const { count: exists } = await supabase
                    .from('contracts')
                    .select('id', { count: 'exact', head: true })
                    .eq('contract_number', `DR7${candidate}`)
                if (!exists) break
                candidate++
            }
            contractNumber = `DR7${candidate}`
        }

        // KM limit: recognize BOTH shapes.
        //   admin shape:   booking_details.unlimited_km=true  + km_limit='Illimitati'
        //   website shape: booking_details.kmPackage.type='unlimited' + includedKm>=9999
        // 28/09/2026: km inclusi letti con la stessa regola della penale Sforo
        // Km (src/utils/sforoKmContratto.ts). Forma gestionale (km_limit, gia'
        // comprensivo dei km_packages: mai risommarli, contratto a 300 km su
        // una prenotazione da 200 — direzione 03/06/2026) e forma sito
        // (kmPackage.includedKm, gia' base + pacchetto).
        const kmContratto = kmInclusiContratto(booking.booking_details)
        const isUnlimitedKm = kmContratto.illimitati
        const computedTotalKm = kmContratto.totale
        const rawKmLimit = booking.booking_details?.km_limit
        // 2026-05-17: coercion a stringa per evitare TypeError su .includes()
        // se km_limit e' stato salvato come numero.
        const rawKmLimitStr = rawKmLimit == null ? null : String(rawKmLimit)
        const includedKmNum = Number(booking.booking_details?.kmPackage?.includedKm)
        const websiteIncludedKm = Number.isFinite(includedKmNum) && includedKmNum > 0 && includedKmNum < 9999
            ? String(includedKmNum)
            : null
        const kmLimitRaw = isUnlimitedKm
            ? 'Illimitati'
            : (computedTotalKm > 0
                ? String(computedTotalKm)
                : (rawKmLimitStr && rawKmLimitStr !== '0' && rawKmLimitStr !== 'Illimitati'
                    ? rawKmLimitStr
                    : (websiteIncludedKm
                        || booking.booking_details?.total_km
                        || 'Illimitati')))
        // Format KM limit for contract display
        let kmLimitValue: string
        if (kmLimitRaw === '50/giorno') {
            const rentalDays = await computeRentalBillingDays(pickupDate, dropoffDate, supabase)
            const totalKm = 50 * rentalDays
            kmLimitValue = `${totalKm} Km (50 Km/Giorno x ${rentalDays} gg)`
        } else if (kmLimitRaw === '100/giorno') {
            // Legacy format — calculate total from days
            const rentalDays = await computeRentalBillingDays(pickupDate, dropoffDate, supabase)
            const table: Record<number, number> = { 1: 100, 2: 180, 3: 240, 4: 280, 5: 300 }
            const totalKm = rentalDays <= 5 ? (table[rentalDays] || 300) : 300 + ((rentalDays - 5) * 60)
            kmLimitValue = `${totalKm} Km`
        } else if (kmLimitRaw === 'Illimitati') {
            kmLimitValue = 'Illimitati'
        } else if (kmLimitRaw && !isNaN(Number(kmLimitRaw)) && !kmLimitRaw.includes('Km') && !kmLimitRaw.includes('km')) {
            // Pure number from auto-calculation — add "Km" suffix
            kmLimitValue = `${kmLimitRaw} Km`
        } else {
            kmLimitValue = kmLimitRaw
        }
        console.log(`[generate-contract] KM DEBUG: unlimited_km=${booking.booking_details?.unlimited_km} (type: ${typeof booking.booking_details?.unlimited_km}), km_limit=${rawKmLimit}, resolved=${kmLimitValue}`)

        // Helper to format date/time in Rome timezone correctly
        const formatDateRome = (date: Date) => {
            return date.toLocaleDateString('it-IT', {
                day: '2-digit',
                month: '2-digit',
                year: 'numeric',
                timeZone: 'Europe/Rome'
            })
        }
        const formatTimeRome = (date: Date) => {
            return date.toLocaleTimeString('it-IT', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
                timeZone: 'Europe/Rome'
            })
        }

        console.log('[generate-contract] Date debug:', {
            pickup_raw: booking.pickup_date,
            dropoff_raw: booking.dropoff_date,
            pickup_formatted: formatDateRome(pickupDate) + ' ' + formatTimeRome(pickupDate),
            dropoff_formatted: formatDateRome(dropoffDate) + ' ' + formatTimeRome(dropoffDate)
        })

        // 3.5. Fetch Second Driver Data from customers_extended if customer_id is present
        let secondDriverCustomer = null
        const secondDriverId = booking.booking_details?.second_driver?.customer_id

        if (secondDriverId) {
            console.log(`[generate-contract] Fetching second driver data for customer_id: ${secondDriverId}`)
            const { data: sdData, error: sdError } = await supabase
                .from('customers_extended')
                .select('*')
                .eq('id', secondDriverId)
                .single()

            if (sdError) {
                console.error('[generate-contract] Error fetching second driver customer:', sdError)
            } else if (sdData) {
                console.log('[generate-contract] ✅ Found second driver customer data')
                secondDriverCustomer = sdData
            }
        }

        // Fallback: Try by email if ID didn't work
        const secondDriverEmail = booking.booking_details?.second_driver?.email
        if (!secondDriverCustomer && secondDriverEmail) {
            console.log(`[generate-contract] Fallback: Fetching second driver by email: ${secondDriverEmail}`)
            const { data: sdData, error: sdError } = await supabase
                .from('customers_extended')
                .select('*')
                .eq('email', secondDriverEmail)
                .maybeSingle()

            if (sdData) {
                console.log('[generate-contract] ✅ Found second driver customer data by email')
                secondDriverCustomer = sdData
            }
        }

        // Fallback: Try by codice fiscale if email didn't work
        const secondDriverCF = booking.booking_details?.second_driver?.codice_fiscale || booking.booking_details?.second_driver?.tax_code
        if (!secondDriverCustomer && secondDriverCF) {
            console.log(`[generate-contract] Fallback: Fetching second driver by codice_fiscale: ${secondDriverCF}`)
            const { data: sdData, error: sdError } = await supabase
                .from('customers_extended')
                .select('*')
                .eq('codice_fiscale', secondDriverCF)
                .maybeSingle()

            if (sdData) {
                console.log('[generate-contract] ✅ Found second driver customer data by codice_fiscale')
                secondDriverCustomer = sdData
            }

            // Last resort fallback: Try by name + surname
            const secondDriverName = booking.booking_details?.second_driver?.name
            const secondDriverSurname = booking.booking_details?.second_driver?.surname
            if (!secondDriverCustomer && secondDriverName && secondDriverSurname) {
                console.log(`[generate-contract] Last resort: Fetching second driver by name: ${secondDriverName} ${secondDriverSurname}`)
                const { data: sdData, error: sdError } = await supabase
                    .from('customers_extended')
                    .select('*')
                    .eq('nome', secondDriverName)
                    .eq('cognome', secondDriverSurname)
                    .maybeSingle()

                if (sdData) {
                    console.log('[generate-contract] ✅ Found second driver customer data by name+surname')
                    secondDriverCustomer = sdData
                }
            }
        }

        // DEBUG: Log what we found for second driver
        if (secondDriverCustomer) {
            console.log('[generate-contract] 🔍 SECOND DRIVER DATA FOUND:')
            console.log('[generate-contract]   - nome:', secondDriverCustomer.nome)
            console.log('[generate-contract]   - cognome:', secondDriverCustomer.cognome)
            console.log('[generate-contract]   - tipo_patente:', secondDriverCustomer.tipo_patente)
            console.log('[generate-contract]   - numero_patente:', secondDriverCustomer.numero_patente)
            console.log('[generate-contract]   - emessa_da:', secondDriverCustomer.emessa_da)
            console.log('[generate-contract]   - data_rilascio_patente:', secondDriverCustomer.data_rilascio_patente)
            console.log('[generate-contract]   - scadenza_patente:', secondDriverCustomer.scadenza_patente)
            console.log('[generate-contract]   - metadata:', JSON.stringify((secondDriverCustomer as any).metadata))
        } else {
            console.log('[generate-contract] ⚠️  NO SECOND DRIVER CUSTOMER DATA FOUND')
        }

        // 2026-08-25: la RICONDUZIONE non e' piu' una decisione del chiamante.
        // Fino ad oggi ogni "Rinvia contratto", ogni estensione e ogni callback
        // di pagamento passava reconduct:true fisso, quindi le regole di
        // Centralina Pro > Contratto & Modifiche valevano SOLO al Salva della
        // modifica: cambiavi la vettura, salvavi (parte la rifirma), poi un
        // qualsiasi reinvio o il saldo pagato riconduceva lo stesso e il cliente
        // si ritrovava di nuovo il contratto gia' firmato. Qui c'e' l'unico
        // collo di bottiglia: qualunque sia il chiamante, la riconduzione salta
        // se una delle due condizioni e' vera.
        //
        //  1) `booking_details.contratto_rifirma_richiesta` — il Salva ha
        //     deciso RIFIRMA (voce su "rifirma" toccata). Resta finche' una
        //     firma nuova non arriva davvero (la pulisce signature-complete).
        //  2) motivo='estensione' e la voce "Estensione" e' su Rifirma. Prima
        //     quella voce era decorativa: i flussi di estensione riconducevano
        //     sempre, qualunque cosa dicesse la direzione.
        let reconductBloccatoDa: string | null = null
        if (reconduct) {
            const bd = (booking.booking_details || {}) as Record<string, any>
            if (bd.contratto_rifirma_richiesta === true) {
                const voci = Array.isArray(bd.contratto_rifirma_voci) ? bd.contratto_rifirma_voci.join(', ') : ''
                reconductBloccatoDa = `rifirma richiesta al salvataggio${voci ? ` (${voci})` : ''}`
            } else if (motivo === 'estensione') {
                try {
                    // 17/10/2026: come l'admin, prima la riga del business poi `main`
                    // (prima solo `main`: Mare/Aria/Soggiorni ignoravano la loro voce).
                    const rigaBiz = businessRowForServiceType(booking.service_type)
                    const { data: cfgRows } = await supabase
                        .from('centralina_pro_config').select('id, config').in('id', [rigaBiz, 'main'])
                    const daRiga = (id: string) => ((cfgRows || []).find((r: any) => r.id === id)?.config as any)?.contratto_modifica
                    const regole = daRiga(rigaBiz) || daRiga('main') || {}
                    // Default storico 'ricondotto': senza config si comporta come prima.
                    if (String(regole.estensione || 'ricondotto') === 'rifirma') {
                        reconductBloccatoDa = 'voce "Estensione" impostata su Rifirma in Centralina Pro'
                    }
                } catch (cfgErr: any) {
                    console.warn('[generate-contract] regole contratto non lette, riconduzione invariata:', cfgErr?.message)
                }
            }
        }
        // 22/12/2026 (direzione): "lui ha firmato, il garante non ha fatto in tempo,
        // ho modificato la prenotazione e gli ha mandato il contratto gia' firmato
        // solo da lui". Un contratto firmato solo IN PARTE non si riconduce: se
        // qualcuno ha ancora la firma in attesa, la modifica fa rifirmare TUTTI
        // (il PDF cambia, quindi anche la firma gia' apposta viene annullata).
        let firmeIncomplete = false
        if (reconduct && !reconductBloccatoDa) {
            try {
                const { data: ctrIds } = await supabase.from('contracts').select('id').eq('booking_id', bookingId)
                const ids = (ctrIds || []).map((c: any) => c.id).filter(Boolean)
                const filtro = ids.length
                    ? `booking_id.eq.${bookingId},contract_id.in.(${ids.join(',')})`
                    : `booking_id.eq.${bookingId}`
                const { data: inAttesa } = await supabase
                    .from('signature_requests').select('id, role, status')
                    .or(filtro)
                    .in('status', ['pending', 'otp_sent', 'otp_verified'])
                if (inAttesa && inAttesa.length > 0) {
                    const ruoli = Array.from(new Set(inAttesa.map((r: any) => r.role).filter(Boolean))).join(', ')
                    reconductBloccatoDa = `firme incomplete${ruoli ? ` (manca: ${ruoli})` : ''}: rifirmano tutti`
                    firmeIncomplete = true
                }
            } catch (attErr: any) {
                console.warn('[generate-contract] controllo firme in attesa fallito:', attErr?.message)
            }
        }
        if (reconductBloccatoDa) {
            console.log(`[generate-contract] reconduct ${bookingId} ANNULLATO — ${reconductBloccatoDa}: il cliente deve rifirmare`)
        }

        // 15/12/2026: la riconduzione porta la firma gia' apposta su un PDF
        // nuovo, quindi il TESTO deve essere quello firmato. Chi ha firmato il
        // contratto di prima resta su quel modello finche' non rifirma.

        // 4. Fetch Template from Supabase Storage — UNO PER CATEGORIA.
        //
        // 2026-08-14: prima il modello era uno solo, `master_contract.pdf`.
        // Un contratto di noleggio auto, uno di una barca e uno di un
        // soggiorno hanno clausole diverse: la direzione deve poter caricare
        // il proprio modello per ogni categoria senza passare dallo sviluppo.
        //
        // Il modello si imposta in Centralina Pro > Categorie & Fascia, campo
        // "Modello contratto": e' il NOME del file nel bucket `templates`.
        // Vuoto o file assente -> `master_contract.pdf`, cosi' chi non
        // configura niente continua a funzionare esattamente come prima.
        const nomeModello = await resolveTemplateName(booking)
        console.log(`[generate-contract] Modello contratto: ${nomeModello}`)

        // Use timestamp-based cache busting by appending it to the file path
        let templatePath = `${nomeModello}?t=${Date.now()}`
        let { data: templateData, error: templateError } = await supabase.storage
            .from('templates')
            .download(templatePath)

        // 2026-08-14: il fallback sul master vale SOLO dentro il Noleggio
        // Terra (modello di categoria mancante -> master auto, che resta un
        // contratto auto). Per Mare, Aria e Soggiorni ricadere sul master
        // significherebbe far firmare al cliente un contratto di NOLEGGIO AUTO
        // — targa, km, kasko, codice della strada. Meglio nessun contratto che
        // il contratto sbagliato: si fallisce con un messaggio che dice
        // esattamente quale file caricare.
        const businessNonTerra = modelloDelBusiness(booking.service_type) !== 'master_contract.pdf'
        if ((templateError || !templateData) && businessNonTerra) {
            const atteso = modelloDelBusiness(booking.service_type)
            console.error(`[generate-contract] Modello "${nomeModello}" assente per service_type=${booking.service_type}: NIENTE fallback sul contratto auto.`)
            return {
                statusCode: 400,
                body: JSON.stringify({
                    error: `Modello di contratto mancante per questo business. Carica "${atteso}" da Centralina Pro > Contratto & Modifiche prima di generare il contratto. Nessun fallback sul contratto auto.`
                })
            }
        }
        if ((templateError || !templateData) && nomeModello !== 'master_contract.pdf') {
            console.warn(`[generate-contract] Modello "${nomeModello}" non trovato nel bucket templates: uso master_contract.pdf`)
            templatePath = `master_contract.pdf?t=${Date.now()}`
            const retry = await supabase.storage.from('templates').download(templatePath)
            templateData = retry.data
            templateError = retry.error
        }

        if (templateError || !templateData) {
            console.error(`[generate-contract] Template fetch failed:`, templateError)

            // Debug: List files in 'templates' bucket
            const { data: fileList } = await supabase.storage
                .from('templates')
                .list()

            const filesFound = fileList ? fileList.map(f => f.name).join(', ') : 'None'
            console.log(`[generate-contract] Files found in 'templates' bucket: ${filesFound}`)

            return {
                statusCode: 500,
                body: JSON.stringify({
                    error: `Failed to load contract template 'master_contract.pdf' from 'templates' bucket. Files found in bucket: ${filesFound}. Supabase Error: ${templateError?.message}`
                })
            }
        }

        let pdfDoc: PDFDocument
        try {
            const templateBytes = await templateData.arrayBuffer()
            pdfDoc = await PDFDocument.load(templateBytes)
            if (reconduct && !reconductBloccatoDa
                && eModello2026(new Set(pdfDoc.getForm().getFields().map(f => f.getName())), pdfDoc.getPageCount())) {
                const [firmata] = await firmeApposte(bookingId)
                if (firmata) {
                    const su2026 = await firmataSulModello2026(firmata)
                    if (su2026 === null) {
                        reconductBloccatoDa = 'contratto firmato non leggibile: non si sa quale testo e\' stato accettato'
                        console.warn(`[generate-contract] reconduct ${bookingId} ANNULLATO — ${reconductBloccatoDa}`)
                    } else if (!su2026) {
                        pdfDoc = await PDFDocument.load(leggiModelloPrecedente())
                        console.log(`[generate-contract] reconduct ${bookingId}: firma apposta sul modello precedente, si usa quello`)
                    }
                }
            }
        } catch (loadError) {
            console.error(`[generate-contract] PDF Load failed:`, loadError)
            return { statusCode: 500, body: JSON.stringify({ error: 'Invalid PDF template file.' }) }
        }

        // 5. Fill Data
        const form = pdfDoc.getForm()

        // --- DEBUGGING: LOG ALL AVAILABLE FIELDS IN PDF ---
        console.log('--- [DEBUG] PDF FORM FIELDS FOUND ---')
        try {
            const fields = form.getFields()
            const fieldNames = fields.map(f => f.getName())
            console.log('Total fields found:', fieldNames.length)
            console.log('Field Names List:', JSON.stringify(fieldNames, null, 2))
        } catch (err) {
            console.error('Error logging fields:', err)
        }
        // --------------------------------------------------

        // 5a. Generate Dynamic Insurance Responsibility Text based on Vehicle Category
        const vehicleCategory = vehicleData?.category || 'standard'

        // Resolve the category id to its admin-facing label from Centralina Pro
        // (single source of truth for category names). Also read per-category
        // contract clauses (contract_clauses[<catId>]) so direzione puo'
        // gestire un testo Responsabilita' + Penali dedicato per OGNI categoria
        // (Hypercar e' Hypercar, non si lumpa con Supercar).
        let vehicleCategoryLabel: string = vehicleCategory
        let proInsuranceText: string | null = null
        let proPenaltyText: string | null = null
        // 2026-05-17: hoist a scope esterno cosi' la lookup sforo (sotto) puo'
        // riutilizzare la stessa fetch invece di chiamare Supabase due volte.
        let cpCfg: { config?: Record<string, unknown> } | null = null
        try {
            // 2026-08-14: si legge la riga Centralina del BUSINESS della
            // prenotazione (business_mare / business_aria / business_soggiorni),
            // non piu' sempre `main`. Leggendo `main` una prenotazione Mare
            // ereditava le clausole contratto scritte per le auto.
            const rowId = businessRowForServiceType(booking.service_type)
            const { data } = await supabase
                .from('centralina_pro_config')
                .select('config')
                .eq('id', rowId)
                .maybeSingle()
            cpCfg = data as { config?: Record<string, unknown> } | null
            const cfg = (cpCfg?.config || {}) as {
                categories?: { id: string; label: string }[]
                contract_clauses?: Record<string, { insurance_text?: string; penalty_text?: string }>
            }
            if (Array.isArray(cfg.categories)) {
                const match = cfg.categories.find(c => c.id.toLowerCase() === vehicleCategory.toLowerCase())
                if (match?.label) vehicleCategoryLabel = match.label
            }
            if (cfg.contract_clauses) {
                // Case-insensitive lookup: lo slug salvato dall'EditableList e'
                // gia' normalizzato, ma proteggiamo da differenze legacy.
                const key = Object.keys(cfg.contract_clauses).find(
                    k => k.toLowerCase() === vehicleCategory.toLowerCase()
                )
                if (key) {
                    const c = cfg.contract_clauses[key]
                    if (c?.insurance_text && c.insurance_text.trim()) proInsuranceText = c.insurance_text
                    if (c?.penalty_text && c.penalty_text.trim()) proPenaltyText = c.penalty_text
                }
            }
        } catch (_e) { /* fallthrough to id + hardcoded defaults */ }

        // Legacy bucketing (fallback). Usato SOLO se Centralina Pro non ha
        // una clausola specifica per questa categoria. La direzione vede
        // questo testo finche' non sovrascrive in Centralina Pro > Contratti.
        // 20/09/2026 (direzione): la clausola si sceglie dall'ETICHETTA della
        // categoria, non dal suo id.
        //
        // Gli id sono storici: `urban` e' etichettato "Hypercar" (M8 800cv,
        // GLE 63, SL55, Macan GTS) e finiva sul testo delle UTILITARIE, con
        // "da risarcire €2.000 + 30%" su un contratto firmato mentre la
        // Centralina per quella categoria dice 10.000 + 30%. E `supercars`
        // non corrispondeva a `'supercar'` — mancava la s — quindi Ferrari e
        // Lamborghini firmavano il testo generico, senza alcun importo Kasko.
        //
        // Il confronto per id resta come ripiego: serve ai contratti vecchi e
        // alle categorie il cui nome non dice niente.
        const tipoDallEtichetta = tipoDaEtichetta(vehicleCategoryLabel)
        const isSupercarLegacy = tipoDallEtichetta === 'SUPERCAR'
            || (tipoDallEtichetta === null && (vehicleCategory === 'supercar' || vehicleCategory === 'luxury'))
        const isUrbanLegacy = tipoDallEtichetta === 'UTILITARIA' || tipoDallEtichetta === 'FURGONE'
            || (tipoDallEtichetta === null && (vehicleCategory === 'urban' || vehicleCategory === 'economy'))

        let insuranceResponsibilityText = ''

        // 2026-08-14: i testi hardcoded qui sotto (KASKO, franchigie, targa,
        // codice della strada, neopatentati) sono clausole di NOLEGGIO AUTO.
        // Su Mare, Aria e Soggiorni non devono comparire: se la direzione non
        // ha scritto un testo dedicato, il campo resta VUOTO invece di
        // stampare le penali dell'auto dentro il contratto della barca.
        const soloTerra = modelloDelBusiness(booking.service_type) === 'master_contract.pdf'

        // Priorita': testo custom da Centralina Pro per QUESTA categoria.
        // Se direzione ha riempito centralina_pro_config.contract_clauses[<cat>].insurance_text
        // vince sempre sul testo hardcoded di fallback (cosi' "Hypercar e' Hypercar").
        if (proInsuranceText) {
            insuranceResponsibilityText = proInsuranceText
        } else if (!soloTerra) {
            insuranceResponsibilityText = ''
        } else if (isSupercarLegacy) {
            insuranceResponsibilityText = `RESPONSABILITÀ PENALE DEI CLIENTI - SUPERCAR:

KASKO: Furto (solo in caso di restituzione chiave, altrimenti paga il 100% del valore del veicolo) - atti vandalici - agenti atmosferici - incendio - danni & distruzione totale: da risarcire €5.000 + 30% del danno.

KASKO BLACK: Furto (solo in caso di restituzione chiave, altrimenti paga il 100% del valore del veicolo) - atti vandalici - agenti atmosferici - incendio - danni & distruzione totale: da risarcire €5.000 + 10% del danno.

KASKO SIGNATURE: Furto (solo in caso di restituzione chiave, altrimenti paga il 100% del valore del veicolo) - atti vandalici - agenti atmosferici - incendio - danni & distruzione totale: da risarcire €5.000.

LA KASKO NON È ATTIVABILE SE AL MOMENTO DEL DANNO IL CLIENTE ERA SOTTO EFFETTO DI STUPEFACENTI O IN STATO DI EBREZZA.`
        } else if (isUrbanLegacy) {
            insuranceResponsibilityText = `RESPONSABILITÀ PENALE DEI CLIENTI - UTILITARIE E AZIENDALI:

Copertura assicurativa KASKO: Furto (solo in caso di restituzione chiave, altrimenti paga il 100% del valore del veicolo) - atti vandalici - agenti atmosferici - incendio - distruzione totale: da risarcire €2.000 + 30% del valore del danno è attivabile per qualsiasi danno recato alla vettura anche con oggetti non identificabili per mezzo di targa, previo preventivo in officina ufficiale.

LA KASKO NON È ATTIVABILE SE AL MOMENTO DEL DANNO IL CLIENTE ERA SOTTO EFFETTO DI STUPEFACENTI O IN STATO DI EBREZZA.`
        } else {
            // Default for standard vehicles
            insuranceResponsibilityText = `RESPONSABILITÀ PENALE DEI CLIENTI - VEICOLI STANDARD:

Il locatario è pienamente responsabile del veicolo durante il periodo di noleggio e si impegna a:

1. UTILIZZO DEL VEICOLO: Utilizzare il veicolo con cura e diligenza, rispettando tutte le norme del codice della strada.

2. DANNI E FRANCHIGIE:
   - Senza Kasko: Franchigia di €2.000 per danni alla carrozzeria
   - Con Kasko: Franchigia ridotta a €750
   - Il cliente è responsabile del pagamento della franchigia in caso di danni

3. FURTO E INCENDIO:
   - Senza Kasko: Franchigia di €5.000
   - Con Kasko: Franchigia ridotta a €1.500
   - Obbligo di denuncia immediata alle autorità competenti

4. PENALITÀ:
   - Ritardo nella riconsegna: €100 per ogni ora
   - Pulizia straordinaria: €150
   - Rifornimento mancante: €4/litro + €40 servizio
   - Guida non autorizzata: €1.500 + risoluzione immediata del contratto
   - Violazione limiti velocità: Multa + €150 penale
   - Mancata restituzione chiavi/documenti: €300 per elemento

5. RESPONSABILITÀ: Il cliente è responsabile di tutti i danni fino al massimale della franchigia. Eventuali danni superiori saranno a carico del cliente.`
        }

        console.log(`[generate-contract] Using insurance responsibility text for category: ${vehicleCategory}`)

        // 5b. Generate Additional Penalty/Legal Terms (for second large text area)
        let additionalTermsText = ''

        // Stessa priorita' del testo Responsabilita': se direzione ha
        // riempito centralina_pro_config.contract_clauses[<cat>].penalty_text
        // per QUESTA categoria, sovrascrive il default hardcoded.
        if (proPenaltyText) {
            additionalTermsText = proPenaltyText
        } else if (!soloTerra) {
            additionalTermsText = ''
        } else if (isSupercarLegacy) {
            additionalTermsText = `PENALI - SUPERCAR:

Penale fermo del veicolo in caso di incidente o danni 350,00€ al giorno.

Penale per chi fuma dentro l'auto: minima 200€ senza danni solo con odore o residui di cenere, massima di 1500,00€ se oltre all'odore e cenere l'auto presenta danni alla tappezzeria o altro riconducibili ad una sigaretta, costi per la riparazione sempre a carico del cliente.

Penale per guidatore non citato nel contratto 1000,00€ possono guidare solo le persone citate nel contratto.

Penale per benzina mancante pari a 40,00€ x tacca.

Penale per danni a tappezzeria, sedili o interni dell'auto 1000,00€ + costo della riparazione a carico del cliente + fermo del veicolo a carico del cliente.

L'utilizzo della bomboletta sigillante 'gonfia e ripara' in dotazione comporta l'addebito di una penale di €100,00 per pneumatico, salvo maggior danno.

Penale per veicolo riportato in condizioni pessime con sporco su interni (terra/sabbia/ghiaia o altro) o immondizia lasciata in giro nell'auto (esempio tasche delle portiere, vano portaoggetti, vano poggiagomito, tasche dei sedili, tappezzeria, bagagliaio) 30,00€, igienizzazione 100,00€.

Non sono tollerati cani o pelo di cane dentro l'auto: penale 100€.

Penale per chi disattiva completamente i controlli elettronici dell'auto 500,00€.

Per quanto concerne a Multe o sanzioni sono a carico del cliente al 100%.

L'intestatario del contratto dovrà essere presente al momento della consegna e del ritiro dell'auto (in caso di consegna e ritiro a domicilio) penale di 500,00€ + eventuali costi aggiuntivi per ulteriore fermi o per ritardi.

In caso di utilizzo del veicolo su pista o in contesti assimilabili a competizioni, verrà applicata una penale di €5.000, oltre al risarcimento di eventuali danni totali in quanto la kasko non è attivabile.

Dopo 10 minuti di ritardo al check-out scatta la penale minima di 50€ e aumenta di 0,50€ per minuto di ritardo.

Il veicolo non può in alcun modo essere guidato da soggetti neopatentati o comunque non abilitati secondo le restrizioni dell'art. 117 CdS. In caso di violazione, il Cliente risponde integralmente di ogni sanzione, fermo amministrativo e danno derivante.

In caso di Subnoleggio non autorizzato la penale è di €10.000.

Al momento del ritiro dell'auto il cliente deve avere con sé la patente fisica ed è obbligato a consegnarla all'operatore che consegna la vettura.

Non sono accettate denunce di smarrimento della patente. In caso di impossibilità a mostrare la patente fisica al momento del ritiro, il cliente perde la prenotazione e l'importo pagato.`
        } else if (isUrbanLegacy) {
            additionalTermsText = `PENALI - UTILITARIE E AZIENDALI:

Penale fermo del veicolo in caso di incidente o danni 40,00€ al giorno.

Penale per chi fuma dentro l'auto: minima 200€ senza danni solo con odore o residui di cenere, massima di 1500,00€ se oltre all'odore e cenere l'auto presenta danni alla tappezzeria o altro riconducibili ad una sigaretta, costi per la riparazione sempre a carico del cliente.

Penale per guidatore non citato nel contratto 500,00€ possono guidare solo le persone citate nel contratto.

Penale per benzina mancante pari a 25,00€ x tacca.

Penale per danni a tappezzeria, sedili o interni dell'auto 1000,00€ + costo della riparazione a carico del cliente + fermo del veicolo a carico del cliente.

L'utilizzo della bomboletta sigillante 'gonfia e ripara' in dotazione comporta l'addebito di una penale di €100,00 per pneumatico, salvo maggior danno.

Penale per veicolo riportato in condizioni pessime con sporco su interni (terra/sabbia/ghiaia o altro) o immondizia lasciata in giro nell'auto (esempio tasche delle portiere, vano portaoggetti, vano poggiagomito, tasche dei sedili, tappezzeria, bagagliaio) 30,00€, igienizzazione 100,00€.

Penale per chi disattiva completamente i controlli elettronici dell'auto 500,00€.

Per quanto concerne a Multe o sanzioni sono a carico del cliente al 100%.

L'intestatario del contratto dovrà essere presente al momento della consegna e del ritiro dell'auto (in caso di consegna e ritiro a domicilio) penale di 500,00€ + eventuali costi aggiuntivi per ulteriore fermi o per ritardi da parte dell'intestatario del contratto.

Dopo 10 minuti di ritardo al check-out scatta la penale minima di 20€ e aumenta di 0,50€ per minuto di ritardo.

Il veicolo non può in alcun modo essere guidato da soggetti neopatentati o comunque non abilitati secondo le restrizioni dell'art. 117 CdS. In caso di violazione, il Cliente risponde integralmente di ogni sanzione, fermo amministrativo e danno derivante.

Non sono tollerati cani o pelo di cane dentro l'auto: penale 100€.

In caso di Subnoleggio non autorizzato la penale è di €10.000.

Non sono accettate denunce di smarrimento della patente. In caso di impossibilità a mostrare la patente fisica al momento del ritiro, il cliente perde la prenotazione e l'importo pagato.`
        } else {
            // Default for standard vehicles
            additionalTermsText = `CONDIZIONI AGGIUNTIVE - VEICOLI STANDARD:

OBBLIGHI DEL LOCATARIO:
- Riconsegnare il veicolo nelle stesse condizioni in cui è stato ritirato
- Effettuare il pieno di carburante prima della riconsegna
- Rispettare i limiti di velocità e le norme del codice della strada
- Non fumare all'interno del veicolo
- Non trasportare animali senza autorizzazione scritta

LIMITAZIONI D'USO:
- Vietato l'uso per competizioni o gare
- Vietato il traino di rimorchi senza autorizzazione
- Vietato il subaffitto o la cessione a terzi
- Numero massimo di conducenti: 2 (titolare + eventuale secondo guidatore autorizzato)

DEPOSITO CAUZIONALE:
- Deposito richiesto: €1.000 (senza Kasko) / €500 (con Kasko)
- Restituito entro 7 giorni dalla riconsegna se nessun danno
- Trattenuto in caso di danni, multe o violazioni

ASSICURAZIONE:
Il veicolo è coperto da assicurazione Kasko. Il cliente è responsabile per tutti i danni fino alla franchigia indicata.`
        }

        // Resolve location ID or label to a printable address for the contract
        function resolveLocation(loc: string | undefined, details: any, type: 'pickup' | 'return' = 'pickup'): string {
            const DR7_OFFICE = 'Viale Marconi 229, Cagliari, CA, 09100'
            const AIRPORT = 'Aeroporto di Cagliari Elmas'
            if (!loc) return DR7_OFFICE
            const locLower = loc.toLowerCase()
            // Handle location IDs stored by edit flow
            if (loc === 'dr7_office' || locLower.includes('viale marconi')) return DR7_OFFICE
            if (loc === 'cagliari_airport' || (locLower.includes('aeroporto') && locLower.includes('cagliari'))) return AIRPORT
            if (loc === 'alghero_airport' || (locLower.includes('aeroporto') && locLower.includes('alghero'))) return 'Aeroporto di Alghero Fertilia'
            if (locLower.includes('aeroporto')) return loc // Other airports — use as-is
            if (loc === 'domicilio' || locLower.includes('domicilio') || locLower.includes('inserisci indirizzo')) {
                // Use delivery/pickup address from booking_details
                const addr = type === 'pickup'
                    ? details?.delivery_address
                    : details?.pickup_address  // pickup_address = where vehicle is picked up (return)
                if (addr) {
                    const parts = [addr.street, addr.city, addr.province, addr.zip].filter(Boolean)
                    return parts.join(', ') || DR7_OFFICE
                }
                return DR7_OFFICE
            }
            // Already a full address string (from new booking flow)
            return loc
        }

        console.log(`[generate-contract] Using additional terms for category: ${vehicleCategory}`)

        // Nome dell'assicurazione: UNICA fonte Centralina Pro. Qui non c'e'
        // nessuna tabella di nomi: si prende l'id salvato sulla prenotazione e
        // si cerca l'opzione in Centralina.
        // 23/09/2026: anche insurance_option (chiave della conversione da
        // preventivo e colonna top-level): con il solo insuranceOption vuoto
        // il contratto usciva senza Kasko.
        const insuranceOptionId = booking.booking_details?.insuranceOption || booking.booking_details?.insurance_option || booking.insurance_option || booking.booking_details?.insurance || booking.booking_details?.kasko || ''

        // 08/09/2026 — Franchigie sul contratto (Incendio, Furto, Eventi
        // naturali, Eventi sociopolitici, Atti vandalici) + testo Kasko.
        // Stanno sull'OPZIONE assicurativa in Centralina Pro: il contratto deve
        // riportare la lista della Kasko che il cliente ha scelto al booking,
        // per la categoria del veicolo e la fascia del conducente.
        type ProOpzione = {
            id?: string
            name?: string
            franchigie?: Record<string, number | string | null>
        }
        // TIER_2 = Fascia A (esperto), TIER_1 = Fascia B (giovane/patente recente).
        const driverTier: string = booking.booking_details?.driver_tier || ''
        const fasciaPreferita = driverTier === 'TIER_1' ? 'B' : driverTier === 'TIER_2' ? 'A' : ''
        const normalizzaNome = (v: unknown) => String(v ?? '')
            .toLowerCase().replace(/\(.*?\)|\b(no|senza)[\s-]*kasko\b|kasko|formula|compresa/g, '').replace(/[^a-z0-9]/g, '').trim()
        // Le prenotazioni vecchie hanno salvato un id parlante ("KASKO_BASE")
        // invece del codice Centralina. Per ritrovarle si cerca per NOME
        // partendo dall'id stesso della prenotazione — nessun nome di
        // prodotto scritto qui: normalizzaNome toglie "kasko"/"compresa",
        // quindi "KASKO_BASE" e l'opzione Centralina "Kasko Base" combaciano.
        const nomeLegacy = insuranceOptionId.replace(/_/g, ' ')

        function cercaOpzionePro(): ProOpzione | null {
            const categorie = (cpCfg?.config as { insurance?: unknown })?.insurance
            if (!Array.isArray(categorie)) return null
            const cat = String(vehicleCategory || '').toLowerCase()
            // supercars (Centralina) e exotic (anagrafica veicoli) sono la
            // stessa categoria: senza l'alias la lista non si trova mai.
            const alias = cat === 'exotic' ? 'supercars' : cat === 'supercars' ? 'exotic' : ''
            // 12/09/2026 — L'ordine di questa lista e' il bug delle franchigie
            // a zero. Una categoria impostata "per fascia" in Centralina tiene
            // spesso ancora una lista `all` vecchia, con le franchigie a 0:
            // quando la prenotazione non porta la fascia del conducente, la
            // lista `all` veniva letta per PRIMA e il contratto stampava 0 al
            // posto dei 10.000 scritti in Fascia A (Hypercar / Kasko Base).
            // Adesso si rispetta il `mode` della categoria, come fa
            // convertProConfig: per_fascia legge le fasce (prima quella del
            // conducente, poi A, poi le altre) e tiene `all` solo come
            // ultimissima spiaggia per le prenotazioni vecchie.
            const pooldi = (c: Record<string, unknown>): ProOpzione[][] => {
                const out: ProOpzione[][] = []
                const byFascia = c?.byFascia as Record<string, ProOpzione[]> | undefined
                const all = Array.isArray(c?.all) ? (c.all as ProOpzione[]) : null
                const perFascia = String(c?.mode ?? 'per_fascia') !== 'all_tiers'
                const fasce: ProOpzione[][] = []
                if (fasciaPreferita && Array.isArray(byFascia?.[fasciaPreferita])) fasce.push(byFascia![fasciaPreferita])
                // Senza fascia sulla prenotazione si parte da A (conducente
                // esperto): e' la fascia di default del gestionale.
                for (const k of ['A', 'B', ...Object.keys(byFascia || {})]) {
                    if (k === fasciaPreferita) continue
                    const pool = byFascia?.[k]
                    if (Array.isArray(pool) && !fasce.includes(pool)) fasce.push(pool)
                }
                if (perFascia) {
                    out.push(...fasce)
                    if (all) out.push(all)
                } else {
                    if (all) out.push(all)
                    out.push(...fasce)
                }
                return out
            }
            const dellaCategoria = (categorie as Record<string, unknown>[]).filter(c => {
                const id = String(c?.id ?? '').toLowerCase()
                const label = String(c?.label ?? '').toLowerCase()
                return id === cat || (alias && id === alias) || label === cat
            })
            // 1) id esatto nella categoria giusta, 2) stesso nome (booking legacy),
            // 3) id esatto in qualunque categoria (l'id uid e' unico).
            // 17/10/2026: tra 2 e 3, se l'id appartiene a un'ALTRA categoria
            // (veicolo cambiato dopo la scelta: SL55 urban -> Audi RS3
            // aziendali) si cerca la stessa formula per nome nella categoria
            // del veicolo. Prima vinceva il passo 3 e il contratto stampava le
            // franchigie della vettura precedente.
            const nomeDellId = (() => {
                for (const c of categorie as Record<string, unknown>[]) {
                    for (const pool of pooldi(c)) {
                        const o = pool.find(x => x?.id === insuranceOptionId)
                        if (o?.name) return String(o.name)
                    }
                }
                return ''
            })()
            for (const gruppo of [dellaCategoria, categorie as Record<string, unknown>[]]) {
                for (const c of gruppo) {
                    for (const pool of pooldi(c)) {
                        const perId = pool.find(o => o?.id === insuranceOptionId)
                        if (perId) return perId
                    }
                }
                if (gruppo === dellaCategoria) {
                    for (const nome of [nomeLegacy, nomeDellId].filter(Boolean)) {
                        for (const c of gruppo) {
                            for (const pool of pooldi(c)) {
                                const perNome = pool.find(o => normalizzaNome(o?.name) === normalizzaNome(nome))
                                if (perNome) {
                                    if (nome === nomeDellId) console.log(`[generate-contract] Kasko ${insuranceOptionId} di un'altra categoria: uso "${perNome.name}" (${perNome.id}) della categoria del veicolo`)
                                    return perNome
                                }
                            }
                        }
                    }
                }
            }
            return null
        }

        let opzionePro: ProOpzione | null = null
        try {
            opzionePro = cercaOpzionePro()
            console.log(`[generate-contract] Kasko: categoria "${vehicleCategory}", fascia "${fasciaPreferita || '—'}", opzione ${insuranceOptionId} -> ${opzionePro ? `${opzionePro.name} (${opzionePro.id})` : 'NON TROVATA'}`)
        } catch (cfgErr: any) {
            console.warn('[generate-contract] Insurance lookup failed:', cfgErr?.message)
        }

        // Il nome stampato sul contratto e' quello scritto in Centralina Pro
        // per l'opzione che il cliente ha scelto ("Kasko Base"), non
        // l'etichetta corta dell'id legacy ("Base"): se l'opzione si trova,
        // vince sempre lei.
        // Se la Centralina non conosce piu' quell'opzione il nome resta vuoto:
        // meglio una casella vuota che un nome inventato dal codice.
        const insuranceLabel = opzionePro?.name || ''

        // Tabella "FRANCHIGIE E ASSICURAZIONI": due numeri per riga, franchigia
        // in euro e scoperto in percentuale. Nel PDF il simbolo € e il % sono
        // gia' stampati nella cella, quindi qui si scrive il NUMERO e basta.
        // Casella vuota in Centralina = cella vuota sul contratto (non "0").
        const numeroContratto = (v: unknown): string => {
            if (v === '' || v === null || v === undefined) return ''
            const n = Number(v)
            if (!Number.isFinite(n)) return ''
            return n.toLocaleString('it-IT', { maximumFractionDigits: 2 })
        }
        // La prima versione salvava solo l'euro come numero: si accetta ancora.
        const voceFranchigia = (raw: unknown): { eur: unknown; perc: unknown } => {
            if (typeof raw === 'number') return { eur: raw, perc: '' }
            if (raw && typeof raw === 'object') {
                const o = raw as { eur?: unknown; perc?: unknown }
                return { eur: o.eur, perc: o.perc }
            }
            return { eur: '', perc: '' }
        }
        const fr = opzionePro?.franchigie || {}
        const rigaFranchigia = (k: string) => {
            const v = voceFranchigia((fr as Record<string, unknown>)[k])
            return { eur: numeroContratto(v.eur), perc: numeroContratto(v.perc) }
        }
        // Accordo preso con QUESTO cliente, valido solo per questa
        // prenotazione (bottone "Modifica" accanto alla Kasko): sovrascrive i
        // numeri di Centralina senza toccarli. Vale solo se e' della stessa
        // opzione scelta adesso: un prezzo pattuito sulla Kasko DR7 non vale
        // per la Kasko Base.
        const kaskoUnaVolta = (() => {
            const raw = (booking.booking_details as { kasko_una_volta?: unknown } | undefined)?.kasko_una_volta
            if (!raw || typeof raw !== 'object') return null
            const k = raw as Record<string, unknown>
            const stessaOpzione = String(k.opzione_id || '') === String(insuranceOptionId || '')
            return stessaOpzione ? k : null
        })()
        const pieno = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== ''
        const rigaConAccordo = (chiave: string) => {
            const base = rigaFranchigia(chiave)
            const acc = kaskoUnaVolta?.[chiave] as { eur?: unknown; perc?: unknown } | undefined
            if (!acc) return base
            return {
                eur: pieno(acc.eur) ? numeroContratto(acc.eur) : base.eur,
                perc: pieno(acc.perc) ? numeroContratto(acc.perc) : base.perc,
            }
        }
        const franchigieContratto = {
            incendio: rigaConAccordo('incendio'),
            furto: rigaConAccordo('furto'),
            eventi_naturali: rigaConAccordo('eventi_naturali'),
            eventi_sociopolitici: rigaConAccordo('eventi_sociopolitici'),
            atti_vandalici: rigaConAccordo('atti_vandalici'),
            // La riga Kasko sono i campi Franchigia €/Scoperto % dell'opzione
            // scelta: lo stesso numero non si scrive due volte in Centralina.
            kasko: {
                eur: pieno(kaskoUnaVolta?.franchigia_eur)
                    ? numeroContratto(kaskoUnaVolta?.franchigia_eur)
                    : numeroContratto((opzionePro as { deductible_fixed?: unknown } | null)?.deductible_fixed),
                perc: pieno(kaskoUnaVolta?.scoperto_perc)
                    ? numeroContratto(kaskoUnaVolta?.scoperto_perc)
                    : numeroContratto((opzionePro as { deductible_percent?: unknown } | null)?.deductible_percent),
            },
        }
        if (kaskoUnaVolta) {
            console.log('[generate-contract] Kasko modificata per questa prenotazione:', JSON.stringify(franchigieContratto))
        }

        // ─── La clausola Kasko la scrive la Centralina ──────────────────────
        // 20/09/2026 (direzione): fino a oggi il paragrafo era scritto in duro
        // con "€5.000 + 30%" per tutti, mentre la Centralina per questa
        // categoria dice altro (Exotic Cars 15.000, Hypercar 10.000). Il
        // cliente firmava numeri che non erano i suoi.
        //
        // Ora, quando la Centralina conosce la Kasko scelta, il paragrafo si
        // costruisce con i SUOI dati: nome dell'opzione, descrizione della
        // copertura e franchigia/scoperto realmente applicati — compresa la
        // modifica valida solo per questa prenotazione (kasko una volta).
        // Se la direzione ha scritto un testo dedicato per la categoria
        // (contract_clauses) quello vince sempre, come prima.
        if (!proInsuranceText && soloTerra && opzionePro && insuranceLabel) {
            insuranceResponsibilityText = clausolaKasko({
                etichettaCategoria: vehicleCategoryLabel,
                nomeKasko: insuranceLabel,
                copertura: String((opzionePro as { coverage?: unknown }).coverage || ''),
                franchigiaEur: franchigieContratto.kasko.eur,
                scopertoPerc: franchigieContratto.kasko.perc,
                depositoObbligatorio: Number((opzionePro as { mandatory_deposit?: unknown }).mandatory_deposit || 0),
            })
            console.log(`[generate-contract] Clausola Kasko dalla Centralina: ${insuranceLabel} — ${franchigieContratto.kasko.eur || '—'} / ${franchigieContratto.kasko.perc || '—'}%`)
        }

        // 10/09/2026 — La tabella "PENALI E ADDEBITI" del contratto non ha piu'
        // una casella per voce: e' UNA sola casella grande (`PenaliLista`) che
        // stampa, riga per riga, le penali scritte in Centralina Pro > Danni &
        // Penali per la categoria del mezzo. Cosi' Hypercar stampa le sue voci
        // e Urban le sue, e aggiungere una penale non richiede piu' di toccare
        // il PDF.
        let penaliListaTesto = ''
        // Chi preferisce due riquadri affiancati come la vecchia tabella usa
        // PenaliColonna1 / PenaliColonna2: l'elenco si divide a meta' da solo.
        let penaliColonna1 = ''
        let penaliColonna2 = ''
        try {
            const tuttePenali = (cpCfg?.config as { penali?: Record<string, unknown> })?.penali || {}
            const cat = String(vehicleCategory || '').toLowerCase()
            const alias = cat === 'exotic' ? 'supercars' : cat === 'supercars' ? 'exotic' : ''
            const chiave = Object.keys(tuttePenali).find(k => {
                const kk = k.toLowerCase()
                return kk === cat || (alias && kk === alias)
            })
            const lista = chiave ? tuttePenali[chiave] : null
            if (Array.isArray(lista)) {
                const righe = (lista as { label?: string; amount?: unknown; enabled?: boolean }[])
                    .filter(v => v?.enabled !== false && String(v?.label || '').trim() !== '')
                    .map(v => {
                        const nome = String(v.label || '').trim()
                        const n = Number(v?.amount)
                        // Importo vuoto in Centralina = si stampa solo il nome
                        // della penale, senza inventare uno zero.
                        const vuoto = v?.amount === '' || v?.amount === null || v?.amount === undefined || !Number.isFinite(n)
                        return vuoto ? nome : `${nome}: € ${n.toLocaleString('it-IT', { maximumFractionDigits: 2 })}`
                    })
                penaliListaTesto = righe.join('\n')
                const meta = Math.ceil(righe.length / 2)
                penaliColonna1 = righe.slice(0, meta).join('\n')
                penaliColonna2 = righe.slice(meta).join('\n')
                console.log(`[generate-contract] Penali contratto: ${righe.length} righe per categoria "${vehicleCategory}"`)
            } else {
                console.warn(`[generate-contract] Nessuna penale in Centralina Pro per la categoria "${vehicleCategory}"`)
            }
        } catch (penErr: any) {
            console.warn('[generate-contract] Penali lookup failed:', penErr?.message)
        }
        // Stessa tabella in UN solo campo, per chi preferisce una casella unica
        // nel PDF invece di una riga per garanzia. Le voci vuote non compaiono.
        const franchigieLista = ([
            ['Incendio', franchigieContratto.incendio],
            ['Furto', franchigieContratto.furto],
            ['Eventi naturali', franchigieContratto.eventi_naturali],
            ['Eventi sociopolitici', franchigieContratto.eventi_sociopolitici],
            ['Atti vandalici', franchigieContratto.atti_vandalici],
            ['Kasko', franchigieContratto.kasko],
        ] as [string, { eur: string; perc: string }][])
            .filter(([, v]) => v.eur || v.perc)
            .map(([k, v]) => `${k}: ${v.eur ? `€${v.eur}` : ''}${v.eur && v.perc ? ' + ' : ''}${v.perc ? `${v.perc}%` : ''}`)
            .join('\n')
        console.log(`[generate-contract] Insurance resolution: id="${insuranceOptionId}" → label="${insuranceLabel}" (categoria=${vehicleCategory}, fascia=${fasciaPreferita || 'n/d'}, franchigie=${opzionePro?.franchigie ? 'si' : 'no'})`)

        // Il locatore e' DR7: i suoi dati non dipendono dalla prenotazione ma
        // dalla configurazione, cosi' un cambio di sede non impone un deploy.
        const locatore = datiLocatore(cpCfg?.config)

        // Standardized Data Field Map
        // We map to BOTH potential English and Italian field names to be safe, as we don't see the PDF structure directly.
        // The loop below will try to set each key; if the field doesn't exist in the PDF, it will just skip it.
        // vehicleModel is now calculated earlier as parsedModel

        const tariffaSforo = tariffaSforoKm(
            booking,
            (cpCfg?.config as { km?: unknown } | null)?.km,
            vehicleCategory,
        )

        // 15/12/2026: km e carburante ("Vedere quadro strumenti" di default) e
        // territorio consentito. Se il modello ha le caselle si riempiono,
        // altrimenti le righe si disegnano in fondo ai dati del veicolo.
        const quadro = quadroContratto(booking.booking_details)
        const territorio = territorioContratto(booking.booking_details, booking.created_at, cpCfg?.config?.[TERRITORIO_CONFIG_KEY])

        // ─── Modello 2026 (10 pagine): corrispettivo, note, Allegati C e D ───
        const modello2026 = eModello2026(new Set(form.getFields().map(f => f.getName())), pdfDoc.getPageCount())
        const bd2026 = (booking.booking_details || {}) as Record<string, any>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let pianoRate: any = null
        if (modello2026) {
            const { data: piani, error: ePiani } = await supabase.from('booking_rate_piani').select('*')
                .eq('booking_id', bookingId).eq('stato', 'attivo').order('created_at', { ascending: false }).limit(1)
            if (ePiani) console.warn('[generate-contract] piano rate non letto:', ePiani.message)
            pianoRate = piani?.[0] || null
        }
        const persona2026: Persona = {
            nome: clientName || '',
            codiceFiscale: clientVat || '',
            indirizzo: [
                (isAzienda && (customer?.sede_legale || customer?.indirizzo_azienda)) || clientAddress,
                isAzienda ? '' : [customer?.codice_postale, customer?.citta_residenza].filter(Boolean).join(' '),
            ].filter(Boolean).join(', '),
        }
        const gv2026 = bd2026.garante_veicolo
        const vc2026 = bd2026.cauzione_veicolo
        const noto = (v: unknown) => (v && v !== 'N/D' ? String(v) : '')
        const dati2026 = modello2026 ? campi2026({
            azienda: isAzienda,
            prezzoCents: booking.price_total == null ? null : Number(booking.price_total),
            metodo: booking.payment_method || '',
            nRate: pianoRate?.n_rate || 0,
            valoreVeicolo: (vehicleData as any)?.metadata?.valore_veicolo,
            numeroContratto: contractNumber,
            luogoData: `Cagliari, ${new Date().toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' })}`,
            locatore: locatore.ragione_sociale,
            cliente: persona2026,
            sepa: pianoRate?.iban ? {
                riferimento: pianoRate.riferimento_mandato || '',
                iban: formatIbanGroups(pianoRate.iban),
                bic: pianoRate.iban_bic || '',
                titolare: pianoRate.iban_titolare || '',
                titolareCf: pianoRate.iban_titolare_cf || '',
            } : null,
            pegno: bd2026.cauzione_auto ? {
                proprietario: gv2026?.tipo === 'diverso' ? {
                    nome: `${gv2026.nome || ''} ${gv2026.cognome || ''}`.trim(),
                    codiceFiscale: gv2026.codice_fiscale || '',
                    indirizzo: [gv2026.indirizzo, [gv2026.cap, gv2026.citta].filter(Boolean).join(' ')].filter(Boolean).join(', '),
                } : persona2026,
                veicolo: [noto(vc2026?.brand), noto(vc2026?.model), noto(vc2026?.year) && `(${noto(vc2026?.year)})`].filter(Boolean).join(' '),
                targa: bd2026.cauzione_targa || '',
                telaio: vc2026?.telaio || '',
            } : null,
        }) : { testi: {}, spunte: [] }

        const dataMap = {
            // Contract Info
            'ContractNumber': contractNumber,
            'NumeroContratto': contractNumber,
            'Date': new Date().toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' }),
            'Data': new Date().toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' }),
            'PlaceOfIssue': 'Cagliari',
            'LuogoStipula': 'Cagliari',
            'TimeOfIssue': new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' }),
            'OrarioStipula': new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' }),

            // Customer Info — per AZIENDA tutti i campi del "1° Guidatore"
            // (Customer*/Driver*/Nome*/CF/Indirizzo/Patente/etc) ritornano
            // stringa vuota: i dati azienda vanno SOLO nella sezione Azienda
            // sotto (CompanyName/CompanyVAT/CompanyAddress/etc).
            'CustomerName': isAzienda ? '' : (clientName || ''),
            'NomeCognome': isAzienda ? '' : (clientName || ''),
            'CodiceFiscale': isAzienda ? '' : (clientVat || ''),
            'CustomerPhone': isAzienda ? '' : (customer?.telefono || resolvedPhone || ''),
            'Telefono': isAzienda ? '' : (customer?.telefono || resolvedPhone || ''),
            'CustomerEmail': isAzienda ? '' : (customer?.email || resolvedEmail || ''),
            'Email': isAzienda ? '' : (customer?.email || resolvedEmail || ''),
            'CustomerAddress': isAzienda ? '' : (clientAddress || ''),
            'Indirizzo': isAzienda ? '' : (clientAddress || ''),
            'CustomerCity': isAzienda ? '' : (customer?.citta_residenza || ''),
            'Citta': isAzienda ? '' : (customer?.citta_residenza || ''),
            'CustomerProvince': isAzienda ? '' : (customer?.provincia_residenza || ''),
            'Provincia': isAzienda ? '' : (customer?.provincia_residenza || ''),
            'CustomerZipCode': isAzienda ? '' : (customer?.codice_postale || ''),
            'CAP': isAzienda ? '' : (customer?.codice_postale || ''),
            'DriverZipCode': isAzienda ? '' : (customer?.codice_postale || ''),

            // Personal Details — azienda non ha
            'CustomerBirthDate': isAzienda ? '' : (customer?.data_nascita ? new Date(customer.data_nascita).toLocaleDateString('it-IT') : ''),
            'DataNascita': isAzienda ? '' : (customer?.data_nascita ? new Date(customer.data_nascita).toLocaleDateString('it-IT') : ''),
            'CustomerBirthPlace': isAzienda ? '' : (customer?.luogo_nascita || ''),
            'LuogoNascita': isAzienda ? '' : (customer?.luogo_nascita || ''),
            'CittaNascita': isAzienda ? '' : (customer?.luogo_nascita || ''),
            'CustomerBirthProvince': isAzienda ? '' : (customer?.provincia_nascita || ''),
            'ProvinciaNascita': isAzienda ? '' : (customer?.provincia_nascita || ''),
            'CustomerSex': isAzienda ? '' : (customer?.sesso || customer?.metadata?.sesso || ''),
            'Sesso': isAzienda ? '' : (customer?.sesso || customer?.metadata?.sesso || ''),
            'DriverSex': isAzienda ? '' : (customer?.sesso || customer?.metadata?.sesso || ''),

            // License Details — azienda non ha patente
            'DriverLicense': isAzienda ? '' : (customer?.numero_patente || driverLicense || ''),
            'NumeroPatente': isAzienda ? '' : (customer?.numero_patente || driverLicense || ''),
            'DriverLicenseType': isAzienda ? '' : (customer?.tipo_patente || customer?.metadata?.patente?.tipo || 'B'),
            'TipoPatente': isAzienda ? '' : (customer?.tipo_patente || customer?.metadata?.patente?.tipo || 'B'),
            'DriverLicenseIssuedBy': isAzienda ? '' : (customer?.emessa_da || customer?.metadata?.patente?.ente || ''),
            'PatenteEmessaDa': isAzienda ? '' : (customer?.emessa_da || customer?.metadata?.patente?.ente || ''),
            'EmessaDa': isAzienda ? '' : (customer?.emessa_da || customer?.metadata?.patente?.ente || ''),
            'DriverLicenseIssueDate': isAzienda ? '' : (customer?.data_rilascio_patente ? new Date(customer.data_rilascio_patente).toLocaleDateString('it-IT') : (customer?.metadata?.patente?.rilascio || '')),
            'DataRilascioPatente': isAzienda ? '' : (customer?.data_rilascio_patente ? new Date(customer.data_rilascio_patente).toLocaleDateString('it-IT') : (customer?.metadata?.patente?.rilascio || '')),
            'DataRilascio': isAzienda ? '' : (customer?.data_rilascio_patente ? new Date(customer.data_rilascio_patente).toLocaleDateString('it-IT') : (customer?.metadata?.patente?.rilascio || '')),
            'DriverLicenseExpiryDate': isAzienda ? '' : (customer?.scadenza_patente ? new Date(customer.scadenza_patente).toLocaleDateString('it-IT') : (customer?.metadata?.patente?.scadenza || '')),
            'DataScadenzaPatente': isAzienda ? '' : (customer?.scadenza_patente ? new Date(customer.scadenza_patente).toLocaleDateString('it-IT') : (customer?.metadata?.patente?.scadenza || '')),
            'ScadenzaPatente': isAzienda ? '' : (customer?.scadenza_patente ? new Date(customer.scadenza_patente).toLocaleDateString('it-IT') : (customer?.metadata?.patente?.scadenza || '')),
            'Scadenza': isAzienda ? '' : (customer?.scadenza_patente ? new Date(customer.scadenza_patente).toLocaleDateString('it-IT') : (customer?.metadata?.patente?.scadenza || '')),

            // Vehicle Fields
            'VehicleBrand': parsedBrand,
            'Marca': parsedBrand,
            'VehicleModel': parsedModel,
            'Modello': parsedModel,
            'VehiclePlate': vehiclePlate,
            'Targa': vehiclePlate,
            'VehicleColor': parsedColor,
            'Colore': parsedColor,
            'VehicleFuel': parsedFuel,
            'Alimentazione': parsedFuel,
            'VehicleSeats': parsedSeats,
            'Posti': parsedSeats,
            // Category placeholder (resolved from centralina_pro_config so it
            // shows the admin-facing label like "Supercars", not the raw id).
            // Multiple spellings supported: English, French (Vehicule), Italian.
            'VehicleCategory': vehicleCategoryLabel,
            'VehiculeCategory': vehicleCategoryLabel,
            'Categoria': vehicleCategoryLabel,
            'Gruppo': vehicleCategoryLabel,
            'KmConsegna': quadro.km,
            'CarburanteRiconsegna': quadro.carburante,
            'TerritorioConsentito': territorio,
            'KmAtPickup': quadro.km,
            'FuelAtPickup': quadro.carburante,
            'AllowedTerritory': territorio,
            'VehicleFuelLevel': '',
            'LivelloCarburante': '',
            'VehicleKMRange': '',
            'KMRange': '',
            // 28/09/2026: stessa regola della penale Sforo Km (Danni/Penali):
            // src/utils/sforoKmContratto.ts. Prenotazione, poi Centralina Pro.
            'KMOverageFee': tariffaSforo > 0 ? `€${tariffaSforo.toFixed(2)}` : '',
            'SforoPerKM': tariffaSforo > 0 ? `€${tariffaSforo.toFixed(2)}` : '',


            // Rental Specifics — resolve location IDs to addresses
            'PickupLocation': resolveLocation(booking.pickup_location, booking.booking_details),
            'SedeRitiro': resolveLocation(booking.pickup_location, booking.booking_details),
            'DropoffLocation': resolveLocation(booking.dropoff_location, booking.booking_details, 'return'),
            'SedeRiconsegna': resolveLocation(booking.dropoff_location, booking.booking_details, 'return'),
            'PickupDate': formatDateRome(pickupDate),
            'DataInizio': formatDateRome(pickupDate),
            'PickupTime': formatTimeRome(pickupDate),
            'OraInizio': formatTimeRome(pickupDate),
            'DropoffDate': formatDateRome(dropoffDate),
            'DataFine': formatDateRome(dropoffDate),
            'DropoffTime': formatTimeRome(dropoffDate),
            'OraFine': formatTimeRome(dropoffDate),
            'TotalDays': (await computeRentalBillingDays(pickupDate, dropoffDate, supabase)).toString(),
            'Giorni': (await computeRentalBillingDays(pickupDate, dropoffDate, supabase)).toString(),
            'TotalHours': Math.ceil((dropoffDate.getTime() - pickupDate.getTime()) / (1000 * 60 * 60)).toString(),
            'Ore': Math.ceil((dropoffDate.getTime() - pickupDate.getTime()) / (1000 * 60 * 60)).toString(),

            // Insurance and Financial
            'Insurance': insuranceLabel,
            'Assicurazione': insuranceLabel,

            // FRANCHIGIE E ASSICURAZIONI — una casella per garanzia, riempite
            // con la lista della Kasko scelta al booking (Centralina Pro >
            // Assicurazioni, per categoria e per fascia). Campo assente nel
            // PDF = riga saltata senza errore.
            'KaskoNome': insuranceLabel,
            'FranchigiaIncendio': franchigieContratto.incendio.eur,
            'ScopertoIncendio': franchigieContratto.incendio.perc,
            'FranchigiaFurto': franchigieContratto.furto.eur,
            'ScopertoFurto': franchigieContratto.furto.perc,
            'FranchigiaEventiNaturali': franchigieContratto.eventi_naturali.eur,
            'ScopertoEventiNaturali': franchigieContratto.eventi_naturali.perc,
            'FranchigiaEventiSociopolitici': modello2026
                ? socioVandalici(franchigieContratto.eventi_sociopolitici.eur, franchigieContratto.atti_vandalici.eur)
                : franchigieContratto.eventi_sociopolitici.eur,
            'ScopertoEventiSociopolitici': modello2026
                ? socioVandalici(franchigieContratto.eventi_sociopolitici.perc, franchigieContratto.atti_vandalici.perc)
                : franchigieContratto.eventi_sociopolitici.perc,
            'FranchigiaAttiVandalici': franchigieContratto.atti_vandalici.eur,
            'ScopertoAttiVandalici': franchigieContratto.atti_vandalici.perc,
            'FranchigiaKasko': franchigieContratto.kasko.eur,
            'ScopertoKasko': franchigieContratto.kasko.perc,
            'FranchigieLista': franchigieLista,

            // Tabella PENALI E ADDEBITI: UNA sola casella grande nel PDF, con
            // dentro tutte le penali della categoria del mezzo (Centralina Pro
            // > Danni & Penali). Nomi accettati nel modello, uno vale l'altro.
            'PenaliLista': penaliListaTesto,
            'Penali': penaliListaTesto,
            'TabellaPenali': penaliListaTesto,
            'PenaliEAddebiti': penaliListaTesto,
            // Due riquadri affiancati, come la vecchia tabella a due colonne.
            'PenaliColonna1': penaliColonna1,
            'PenaliColonna2': penaliColonna2,
            // Cauzione amount resolution.
            // - cauzione_auto = true means the customer pledged THEIR OWN vehicle
            //   as deposit; the field becomes the targa instead of an amount.
            // - Otherwise, read in this priority:
            //   1. booking_details.deposit / cauzione  (legacy admin-set fields)
            //   2. booking_details.depositAmount       (alternate naming)
            //   3. booking.deposit_amount              (top-level column — what
            //      the website wizard actually writes for wallet/Nexi bookings)
            //   Without the top-level fallback, every website booking that
            //   only carried bookings.deposit_amount = 2000 showed "Cauzione: 0"
            //   on the generated PDF (Massimo Runchina, 21-22 May case).
            'Deposit': booking.booking_details?.cauzione_auto
              ? (booking.booking_details?.cauzione_targa || '')
              : (
                  booking.booking_details?.deposit
                  ?? booking.booking_details?.cauzione
                  ?? booking.booking_details?.depositAmount
                  ?? (booking.deposit_amount != null ? String(booking.deposit_amount) : '0')
                ),
            'Cauzione': booking.booking_details?.cauzione_auto
              ? (booking.booking_details?.cauzione_targa || '')
              : (
                  booking.booking_details?.deposit
                  ?? booking.booking_details?.cauzione
                  ?? booking.booking_details?.depositAmount
                  ?? (booking.deposit_amount != null ? String(booking.deposit_amount) : '0')
                ),
            'TotalKM': kmLimitValue,
            'KMTotaliNoleggio': kmLimitValue,

            // Second Driver Fields (Only if second driver exists)
            'SecondDriverName': (booking.booking_details?.second_driver?.name && booking.booking_details?.second_driver?.surname)
                ? `${booking.booking_details.second_driver.name} ${booking.booking_details.second_driver.surname}`
                : '',
            'SecondoGuidatore': (booking.booking_details?.second_driver?.name && booking.booking_details?.second_driver?.surname)
                ? `${booking.booking_details.second_driver.name} ${booking.booking_details.second_driver.surname}`
                : '',
            'SecondDriverBirthDate': (booking.booking_details?.second_driver?.birth_date && booking.booking_details?.second_driver?.name)
                ? new Date(booking.booking_details.second_driver.birth_date).toLocaleDateString('it-IT')
                : (secondDriverCustomer?.data_nascita ? new Date(secondDriverCustomer.data_nascita).toLocaleDateString('it-IT') : ''),
            'SecondDriverPlaceOfBirth': (booking.booking_details?.second_driver?.birth_place) ? booking.booking_details?.second_driver?.birth_place : (secondDriverCustomer?.luogo_nascita || ''),
            'SecondDriverBirthProvince': (booking.booking_details?.second_driver?.birth_provincia) ? booking.booking_details?.second_driver?.birth_provincia : (booking.booking_details?.second_driver?.birth_province || secondDriverCustomer?.provincia_nascita || ''),
            'SecondDriverStatsCode': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.tax_code || booking.booking_details?.second_driver?.codice_fiscale || secondDriverCustomer?.codice_fiscale || '') : '',
            'SecondDriverTaxCode': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.tax_code || booking.booking_details?.second_driver?.codice_fiscale || secondDriverCustomer?.codice_fiscale || '') : '',
            'SecondDriverCity': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.city || booking.booking_details?.second_driver?.citta || secondDriverCustomer?.citta_residenza || secondDriverCustomer?.citta || '') : '',
            'SecondDriverProvince': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.province || booking.booking_details?.second_driver?.provincia || secondDriverCustomer?.provincia_residenza || secondDriverCustomer?.provincia || '') : '',
            'SecondDriverGender': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.gender || booking.booking_details?.second_driver?.sesso || secondDriverCustomer?.sesso || '') : '',
            'SecondDriverLicenseType': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.license_type || secondDriverCustomer?.tipo_patente || (secondDriverCustomer as any)?.metadata?.patente?.tipo || '') : '',
            'SecondDriverLicenseNumber': (booking.booking_details?.second_driver?.license_number && booking.booking_details?.second_driver?.name)
                ? booking.booking_details.second_driver.license_number
                : (secondDriverCustomer?.numero_patente || ''),
            'SecondDriverLicenseIssuedBy': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.license_issued_by || secondDriverCustomer?.emessa_da || '') : '',
            'SecondDriverLicenseIssueDate': (booking.booking_details?.second_driver?.license_issue_date && booking.booking_details?.second_driver?.name)
                ? new Date(booking.booking_details.second_driver.license_issue_date).toLocaleDateString('it-IT')
                : (secondDriverCustomer?.data_rilascio_patente ? new Date(secondDriverCustomer.data_rilascio_patente).toLocaleDateString('it-IT') : ''),
            'SecondDriverLicenseExpiryDate': (booking.booking_details?.second_driver?.license_expiry && booking.booking_details?.second_driver?.name)
                ? new Date(booking.booking_details.second_driver.license_expiry).toLocaleDateString('it-IT')
                : (booking.booking_details?.second_driver?.license_expiry_date ? new Date(booking.booking_details.second_driver.license_expiry_date).toLocaleDateString('it-IT') : (secondDriverCustomer?.scadenza_patente ? new Date(secondDriverCustomer.scadenza_patente).toLocaleDateString('it-IT') : '')),
            'SecondDriverVAT': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.tax_code || booking.booking_details?.second_driver?.codice_fiscale || secondDriverCustomer?.codice_fiscale || '') : '',
            'SecondDriverSex': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.gender || booking.booking_details?.second_driver?.sesso || secondDriverCustomer?.sesso || '') : '',
            'SecondDriverAddress': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.address || booking.booking_details?.second_driver?.indirizzo || secondDriverCustomer?.indirizzo || '') : '',
            'SecondDriverZipCode': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.zip_code || booking.booking_details?.second_driver?.cap || secondDriverCustomer?.codice_postale || secondDriverCustomer?.cap || '') : '',
            'SecondDriverBirthPlace': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.birth_city || booking.booking_details?.second_driver?.birth_place || secondDriverCustomer?.luogo_nascita || '') : '',
            // 'SecondDriverBirthProvince' handled above
            'SecondDriverPhone': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.phone || secondDriverCustomer?.telefono || '') : '',
            'SecondDriverEmail': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.email || secondDriverCustomer?.email || '') : '',

            // Italian Aliases for Second Driver (Robustness)
            'CodiceFiscaleSecondoGuidatore': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.tax_code || booking.booking_details?.second_driver?.codice_fiscale || '') : '',
            'IndirizzoSecondoGuidatore': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.address || booking.booking_details?.second_driver?.indirizzo || '') : '',
            'CittaSecondoGuidatore': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.city || booking.booking_details?.second_driver?.citta || '') : '',
            'ProvinciaSecondoGuidatore': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.province || booking.booking_details?.second_driver?.provincia || '') : '',
            'CapSecondoGuidatore': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.zip_code || booking.booking_details?.second_driver?.cap || '') : '',
            'DataNascitaSecondoGuidatore': (booking.booking_details?.second_driver?.birth_date && booking.booking_details?.second_driver?.name) ? new Date(booking.booking_details.second_driver.birth_date).toLocaleDateString('it-IT') : '',
            'LuogoNascitaSecondoGuidatore': (booking.booking_details?.second_driver?.birth_place) ? booking.booking_details?.second_driver?.birth_place : '',
            'SessoSecondoGuidatore': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.gender || booking.booking_details?.second_driver?.sesso || '') : '',
            'PatenteSecondoGuidatore': (booking.booking_details?.second_driver?.license_number && booking.booking_details?.second_driver?.name) ? booking.booking_details.second_driver.license_number : '',
            'ScadenzaPatenteSecondoGuidatore': (booking.booking_details?.second_driver?.license_expiry && booking.booking_details?.second_driver?.name) ? new Date(booking.booking_details.second_driver.license_expiry).toLocaleDateString('it-IT') : (booking.booking_details?.second_driver?.license_expiry_date ? new Date(booking.booking_details.second_driver.license_expiry_date).toLocaleDateString('it-IT') : ''),
            'TelefonoSecondoGuidatore': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.phone || '') : '',
            'EmailSecondoGuidatore': (booking.booking_details?.second_driver?.name) ? (booking.booking_details?.second_driver?.email || '') : '',

            // ─── Garanti / Fideiussori Solidali (max 3) ───────────────
            // 2026-05-29: i field name AcroForm devono essere ESATTAMENTE
            // garante_N_<suffix>. I valori sono letti da booking_details.guarantors[]
            // (array di max 3 entry con chiavi assolute, vedi ReservationsTab.tsx).
            // Se l'estensione N non esiste sul booking, il valore e' '' e il PDF
            // resta vuoto in quel campo — niente errore, niente fallback.
            ...(() => {
              const map: Record<string, string> = {}
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const guarantors: any[] = Array.isArray((booking.booking_details as any)?.guarantors)
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                ? (booking.booking_details as any).guarantors
                : []
              const SUFFIXES = [
                'nome_cognome', 'codice_fiscale', 'sesso',
                'indirizzo', 'cap', 'citta', 'provincia',
                'data_nascita', 'citta_nascita', 'provincia_nascita',
                'telefono', 'email',
              ]
              for (let n = 1; n <= 3; n++) {
                const row = guarantors.find(r => Number(r?.index) === n) || {}
                for (const suffix of SUFFIXES) {
                  const k = `garante_${n}_${suffix}`
                  let v = String(row[k] ?? '')
                  // Format data nascita in IT (dd/mm/yyyy) se sembra ISO.
                  if (v && (suffix === 'data_nascita') && /^\d{4}-\d{2}-\d{2}/.test(v)) {
                    try { v = new Date(v).toLocaleDateString('it-IT') } catch { /* lascia raw */ }
                  }
                  map[k] = v
                }
              }
              return map
            })(),

            // Company Data (for business clients) — usiamo isAzienda (azienda + PA)
            // Mappiamo TUTTI i possibili nomi AcroForm del PDF perche' il template
            // template usa label tipo "Regione/Ragione sociale", "Sede legale",
            // "Codice fiscale / partita iva" — i field name possono essere
            // CamelCase, snake_case o con spazi.
            // Company Data — TUTTE le varianti possibili per i campi AcroForm
            // del template PDF. Includiamo:
            //  - CamelCase: RagioneSociale, SedeLegale
            //  - snake_case: ragione_sociale, sede_legale
            //  - Con spazio (label literal): "Regione sociale", "Sede legale"
            //  - Con suffisso Azienda: RagioneSocialeAzienda
            //  - Lowercase: regionesociale
            // EmailAzienda + TelefonoAzienda gia' funzionano nel template,
            // gli altri sono empty → l'AcroForm usa nomi sconosciuti.
            // Coprendo tutte le varianti, qualcuno deve matchare.
            ...buildAziendaFields(customer, booking, isAzienda),
            // 2026-06-20: azienda -> SOLO campi aziendali (citta/provincia/cap),
            // MAI quelli di residenza personale (citta_residenza/...): su record
            // misti persona<->azienda mostravano citta/CAP della persona.
            'CompanyCity': customer?.tipo_cliente === 'azienda' ? (customer.citta || '') : '',
            'CittaAzienda': customer?.tipo_cliente === 'azienda' ? (customer.citta || '') : '',
            'CompanyProvince': customer?.tipo_cliente === 'azienda' ? (customer.provincia || '') : '',
            'ProvinciaAzienda': customer?.tipo_cliente === 'azienda' ? (customer.provincia || '') : '',
            'CompanyZipCode': customer?.tipo_cliente === 'azienda' ? (customer.cap || '') : '',
            'CAPAzienda': customer?.tipo_cliente === 'azienda' ? (customer.cap || '') : '',
            'CompanyPEC': customer?.tipo_cliente === 'azienda' ? (customer.pec || '') : '',
            'PECAzienda': customer?.tipo_cliente === 'azienda' ? (customer.pec || '') : '',
            'CompanySDI': customer?.tipo_cliente === 'azienda' ? (customer.codice_sdi || customer.sdi || '') : '',
            'CodiceSDI': customer?.tipo_cliente === 'azienda' ? (customer.codice_sdi || customer.sdi || '') : '',
            'CompanyRepresentativeName': customer?.tipo_cliente === 'azienda' ? (customer.rappresentante_legale || `${customer?.metadata?.rappresentante?.nome || ''} ${customer?.metadata?.rappresentante?.cognome || ''}`.trim()) : '',
            'RappresentanteLegale': customer?.tipo_cliente === 'azienda' ? (customer.rappresentante_legale || `${customer?.metadata?.rappresentante?.nome || ''} ${customer?.metadata?.rappresentante?.cognome || ''}`.trim()) : '',
            'CompanyRepresentativeID': customer?.metadata?.rappresentante?.documento?.tipo || customer?.metadata?.rappresentante?.tipo_documento || '',
            'TipoDocumentoRappresentante': customer?.metadata?.rappresentante?.documento?.tipo || customer?.metadata?.rappresentante?.tipo_documento || '',
            'CompanyRepresentativeIDNumber': customer?.metadata?.rappresentante?.documento?.numero || customer?.metadata?.rappresentante?.numero_documento || '',
            'NumeroDocumentoRappresentante': customer?.metadata?.rappresentante?.documento?.numero || customer?.metadata?.rappresentante?.numero_documento || '',
            'CompanyRepresentativeIDIssueDate': customer?.metadata?.rappresentante?.documento?.rilascio || customer?.metadata?.rappresentante?.data_rilascio || '',
            'DataRilascioDocumentoRappresentante': customer?.metadata?.rappresentante?.documento?.rilascio || customer?.metadata?.rappresentante?.data_rilascio || '',
            'CompanyRepresentativeIDIssuePlace': customer?.metadata?.rappresentante?.documento?.luogo || customer?.metadata?.rappresentante?.luogo_rilascio || '',
            'LuogoRilascioDocumentoRappresentante': customer?.metadata?.rappresentante?.documento?.luogo || customer?.metadata?.rappresentante?.luogo_rilascio || '',
            'CompanyRepresentativeIDExpiryDate': customer?.metadata?.rappresentante?.documento?.scadenza || customer?.metadata?.rappresentante?.data_scadenza || '',
            'DataScadenzaDocumentoRappresentante': customer?.metadata?.rappresentante?.documento?.scadenza || customer?.metadata?.rappresentante?.data_scadenza || '',
            // Combined fields for single text boxes
            'CompanyRepresentativeDocCombined': `${customer?.metadata?.rappresentante?.documento?.tipo || customer?.metadata?.rappresentante?.tipo_documento || ''} ${customer?.metadata?.rappresentante?.documento?.numero || customer?.metadata?.rappresentante?.numero_documento || ''}`.trim(),
            'DocumentoRappresentante': `${customer?.metadata?.rappresentante?.documento?.tipo || customer?.metadata?.rappresentante?.tipo_documento || ''} ${customer?.metadata?.rappresentante?.documento?.numero || customer?.metadata?.rappresentante?.numero_documento || ''}`.trim(),
            'CompanyRepresentativeIssueCombined': `${customer?.metadata?.rappresentante?.documento?.rilascio || customer?.metadata?.rappresentante?.data_rilascio || ''} ${(customer?.metadata?.rappresentante?.documento?.luogo || customer?.metadata?.rappresentante?.luogo_rilascio) ? '- ' + (customer.metadata.rappresentante.documento?.luogo || customer.metadata.rappresentante.luogo_rilascio) : ''}`.trim(),
            'RilascioDocumentoRappresentante': `${customer?.metadata?.rappresentante?.documento?.rilascio || customer?.metadata?.rappresentante?.data_rilascio || ''} ${(customer?.metadata?.rappresentante?.documento?.luogo || customer?.metadata?.rappresentante?.luogo_rilascio) ? '- ' + (customer.metadata.rappresentante.documento?.luogo || customer.metadata.rappresentante.luogo_rilascio) : ''}`.trim(),

            // Garante / Proprietario Veicolo Cauzione
            'GaranteNomeCognome': (() => {
              const g = booking.booking_details?.garante_veicolo
              if (!g || !booking.booking_details?.cauzione_auto) return ''
              if (g.tipo === 'guidatore') return `${customer?.nome || ''} ${customer?.cognome || ''}`.trim()
              return `${g.nome || ''} ${g.cognome || ''}`.trim()
            })(),
            'GaranteCodiceFiscale': (() => {
              const g = booking.booking_details?.garante_veicolo
              if (!g || !booking.booking_details?.cauzione_auto) return ''
              if (g.tipo === 'guidatore') return customer?.codice_fiscale || ''
              return g.codice_fiscale || ''
            })(),
            'GaranteSesso': (() => {
              const g = booking.booking_details?.garante_veicolo
              if (!g || !booking.booking_details?.cauzione_auto) return ''
              if (g.tipo === 'guidatore') return customer?.sesso || ''
              return g.sesso || ''
            })(),
            'GaranteIndirizzo': (() => {
              const g = booking.booking_details?.garante_veicolo
              if (!g || !booking.booking_details?.cauzione_auto) return ''
              if (g.tipo === 'guidatore') return `${customer?.indirizzo || ''} ${customer?.codice_postale || ''}`.trim()
              return `${g.indirizzo || ''} ${g.cap || ''}`.trim()
            })(),
            'GaranteCitta': (() => {
              const g = booking.booking_details?.garante_veicolo
              if (!g || !booking.booking_details?.cauzione_auto) return ''
              if (g.tipo === 'guidatore') return customer?.citta_residenza || ''
              return g.citta || ''
            })(),
            'GaranteProvincia': (() => {
              const g = booking.booking_details?.garante_veicolo
              if (!g || !booking.booking_details?.cauzione_auto) return ''
              if (g.tipo === 'guidatore') return customer?.provincia_residenza || ''
              return g.provincia || ''
            })(),
            'GaranteDataNascita': (() => {
              const g = booking.booking_details?.garante_veicolo
              if (!g || !booking.booking_details?.cauzione_auto) return ''
              if (g.tipo === 'guidatore') return customer?.data_nascita ? new Date(customer.data_nascita).toLocaleDateString('it-IT') : ''
              return g.birth_date ? new Date(g.birth_date).toLocaleDateString('it-IT') : ''
            })(),
            'GaranteLuogoNascita': (() => {
              const g = booking.booking_details?.garante_veicolo
              if (!g || !booking.booking_details?.cauzione_auto) return ''
              if (g.tipo === 'guidatore') return customer?.luogo_nascita || ''
              return g.birth_place || ''
            })(),
            'GaranteProvinciaNascita': (() => {
              const g = booking.booking_details?.garante_veicolo
              if (!g || !booking.booking_details?.cauzione_auto) return ''
              if (g.tipo === 'guidatore') return customer?.provincia_nascita || ''
              return g.birth_provincia || ''
            })(),
            'GaranteTelefono': (() => {
              const g = booking.booking_details?.garante_veicolo
              if (!g || !booking.booking_details?.cauzione_auto) return ''
              if (g.tipo === 'guidatore') return customer?.telefono || ''
              return g.phone || ''
            })(),
            'GaranteEmail': (() => {
              const g = booking.booking_details?.garante_veicolo
              if (!g || !booking.booking_details?.cauzione_auto) return ''
              if (g.tipo === 'guidatore') return customer?.email || ''
              return g.email || ''
            })(),
            'GaranteCAP': (() => {
              const g = booking.booking_details?.garante_veicolo
              if (!g || !booking.booking_details?.cauzione_auto) return ''
              if (g.tipo === 'guidatore') return customer?.codice_postale || ''
              return g.cap || ''
            })(),
            'CauzioneVeicolo': booking.booking_details?.cauzione_auto ? `${booking.booking_details?.cauzione_veicolo?.brand || ''} ${booking.booking_details?.cauzione_veicolo?.model || ''} (${booking.booking_details?.cauzione_veicolo?.year || ''}) - ${booking.booking_details?.cauzione_targa || ''}` : '',
            'TargaCauzione': booking.booking_details?.cauzione_targa || '',

            // Penalty Clause (Dynamic based on vehicle category)
            'PenaltyClause': insuranceResponsibilityText,

            // Additional Terms/Penalties (Second large text area)
            'AdditionalTerms': additionalTermsText,

            // ─── DATI LOCATORE (DR7) ──────────────────────────────────
            // Sul modello uniforme queste caselle hanno nomi inventati
            // dall'editor PDF (Testo4/Testo5/text_59ujqk) e una di esse e'
            // ripetuta su tre righe: vengono scritte piu' sotto sulle
            // coordinate. Questi nomi "puliti" valgono per il giorno in cui
            // il modello verra' rinominato — allora bastera' il modulo.
            'LocatoreName': locatore.ragione_sociale,
            'LocatoreEmail': locatore.email,
            'LocatoreAddress': locatore.sede_legale,
            'LocatorePhone': locatore.telefono,
            'LocatoreVAT': locatore.piva,
            'LessorVAT': locatore.piva,
            'LessorAddress': locatore.sede_legale,
            // Solo modello 2026: vuoti altrove.
            ...dati2026.testi,
            ...(modello2026 ? { 'Testo2': locatore.email } : {}),
        }

        // Pre-compute the exact set of text field names actually present in
        // the PDF template. pdf-lib's getTextField() THROWS NoSuchFieldError
        // when the name isn't found — it doesn't return null. Looking the
        // name up in this set first lets us skip absent fields silently
        // instead of flooding the logs with stack traces for azienda-only
        // fields (CodiceSDI, RappresentanteLegale, Company*ID…) that don't
        // exist in the standard template.
        const existingFieldNames = new Set<string>()
        try {
            for (const f of form.getFields()) existingFieldNames.add(f.getName())
        } catch (e) {
            console.warn('[generate-contract] Unable to enumerate form fields:', e)
        }
        const skippedAbsentFields: string[] = []

        // "Indirizzo + CAP" e' UNA casella sola per i garanti: se il modello
        // non ha il campo del CAP, il CAP finisce in coda all'indirizzo
        // invece di perdersi. Se un giorno la casella esistera', questa
        // riga non fa niente e il CAP va al suo posto.
        {
            const mappa = dataMap as unknown as Record<string, string>
            for (let n = 1; n <= 3; n++) {
                const kCap = `garante_${n}_cap`
                const kInd = `garante_${n}_indirizzo`
                if (!existingFieldNames.has(kCap) && mappa[kCap] && mappa[kInd]) {
                    mappa[kInd] = `${mappa[kInd]} ${mappa[kCap]}`.trim()
                }
            }
        }

        let filledFields = 0
        for (const [key, value] of Object.entries(dataMap)) {
            if (!existingFieldNames.has(key)) {
                if (value) skippedAbsentFields.push(key)
                continue
            }
            try {
                const field = form.getTextField(key)
                if (field) {
                    // Caselle "elenco" (penali, franchigie): il testo e' gia' su
                    // piu' righe e va lasciato tale, con il corpo ridotto quanto
                    // basta per non uscire dal riquadro.
                    // L'elenco delle penali non passa dalla casella: il modulo
                    // PDF non sa distanziare le righe e le stampa attaccate.
                    // Si svuota qui e si disegna a mano dopo l'appiattimento,
                    // con corpo e interlinea calcolati sul riquadro.
                    if (CASELLE_PENALI.has(key)) {
                        try { field.setText('') } catch { /* non e' un campo di testo */ }
                        continue
                    }
                    if (typeof value === 'string' && (key === 'FranchigieLista' || value.includes('\n'))) {
                        riempiCasellaMultiriga(field, value)
                        filledFields++
                        continue
                    }
                    // 25/09/2026: alcuni valori arrivano come NUMERO (la
                    // cauzione del preventivo convertito e' 2000, non "2000"):
                    // sanitizeForPDF faceva .replace su un numero, andava in
                    // errore e il catch saltava la casella. Cauzione vuota.
                    const sanitizedValue = sanitizeForPDF(value == null ? '' : String(value))
                    field.setFontSize(7)
                    // Alcuni campi tengono il proprio aspetto sul WIDGET e non
                    // sul campo: li' setFontSize non arriva e il testo resta a
                    // 12pt, esce dalla casella e viene tagliato. Era il caso di
                    // "Insurance", il nome della Kasko accanto alla riga della
                    // tabella franchigie.
                    try {
                        for (const w of field.acroField.getWidgets()) {
                            w.dict.set(PDFName.of('DA'), PDFString.of('/Helvetica 7 Tf 0 g'))
                        }
                    } catch { /* il campo tiene gia' l'aspetto sul campo */ }
                    field.setText(sanitizedValue)
                    filledFields++

                    if (sanitizedValue !== value && value) {
                        console.log(`[generate-contract] Sanitized field '${key}': "${value}" -> "${sanitizedValue}"`)
                    }
                }
            } catch (e) {
                // Field exists but isn't a text field (checkbox, radio, etc.) — skip quietly.
                console.warn(`[generate-contract] Could not fill '${key}' (wrong field type?):`, (e as Error).message)
            }
        }

        if (modello2026) {
            spunta(form, dati2026.spunte)
            adattaCorpo(form, await pdfDoc.embedFont(StandardFonts.Helvetica))
        }

        console.log(`[generate-contract] Filled ${filledFields} fields.`)
        if (skippedAbsentFields.length > 0) {
            console.log(`[generate-contract] Skipped ${skippedAbsentFields.length} fields absent from PDF template:`, skippedAbsentFields.join(', '))
        }

        // If no fields were filled, it means field names didn't match or there are no fields.
        if (filledFields === 0) {
            const page = pdfDoc.getPages()[0]
            const { height } = page.getSize()
            const font = await pdfDoc.embedFont(StandardFonts.Helvetica)
            const red = rgb(1, 0, 0)

            const availableFields = form.getFields().map(f => f.getName()).join(', ') || 'None (The PDF has no form fields)'

            page.drawText(sanitizeForPDF(`ERROR: No data filled. Check your PDF form field names.`), { x: 50, y: height - 50, size: 12, font, color: red })
            page.drawText(sanitizeForPDF(`Found fields in PDF: ${availableFields}`), { x: 50, y: height - 70, size: 10, font, color: red })
            page.drawText(sanitizeForPDF(`Expected fields: ${Object.keys(dataMap).join(', ')}`), { x: 50, y: height - 90, size: 8, font, color: red })
        } else {
            // Fix missing page references (P entry) on form field widgets before flattening.
            // The PDF template has merged field/widget dicts where pdf-lib creates new objects
            // that don't match the page's Annots refs. We match by field name (T entry) to find
            // which page each field belongs to, then set the P reference.
            const allPages = pdfDoc.getPages()
            const allFields = form.getFields()

            // Build map: field name -> page ref from each page's Annots
            const fieldNameToPageRef = new Map<string, any>()
            for (const page of allPages) {
                const annotsRaw = page.node.get(PDFName.of('Annots'))
                if (!annotsRaw) continue
                const annots = pdfDoc.context.lookup(annotsRaw)
                if (!(annots instanceof PDFArray)) continue
                for (let i = 0; i < annots.size(); i++) {
                    const annotDict = pdfDoc.context.lookup(annots.get(i))
                    if (annotDict instanceof PDFDict) {
                        const tRaw = annotDict.get(PDFName.of('T'))
                        if (tRaw) {
                            let fieldName = ''
                            if (tRaw instanceof PDFString) fieldName = tRaw.decodeText()
                            else if (tRaw instanceof PDFHexString) fieldName = tRaw.decodeText()
                            else fieldName = tRaw.toString()
                            if (!fieldNameToPageRef.has(fieldName)) {
                                fieldNameToPageRef.set(fieldName, page.ref)
                            }
                        }
                    }
                }
            }

            // Set P on each widget (fallback to page 1 for any unmatched fields)
            //
            // 09/09/2026 — La pagina si cerca PER WIDGET, non per nome del
            // campo: `Testo4` e `Insurance` tengono il nome sul padre e le
            // loro annotazioni non hanno `/T`, quindi per nome non si
            // trovavano e finivano tutte sulla prima pagina. Appiattendo, il
            // loro contenuto veniva disegnato li'.
            const firstPageRef = allPages[0].ref
            for (const field of allFields) {
                for (const widget of field.acroField.getWidgets()) {
                    const daAnnots = paginaDagliAnnots(pdfDoc, widget)
                    const pageRef = (daAnnots !== null ? allPages[daAnnots]?.ref : undefined)
                        || fieldNameToPageRef.get(field.getName())
                        || firstPageRef
                    widget.dict.set(PDFName.of('P'), pageRef)
                }
            }

            // Coordinate delle caselle da scrivere a mano: vanno lette PRIMA
            // di appiattire il modulo, che le fa sparire.
            const rqLocatoreNome = riquadriDelCampo(pdfDoc, form, 'Testo4')
            const rqLocatoreTel = riquadriDelCampo(pdfDoc, form, 'Testo5')
            const rqLocatoreEmail = riquadriDelCampo(pdfDoc, form, 'text_59ujqk')
            const rqLuogoStipula = riquadriDelCampo(pdfDoc, form, 'Testo1')
            // Il modello 2026 ha il logo su ogni pagina, quello prima solo in testa.
            const rqLoghi = riquadriDelCampo(pdfDoc, form, 'Immagine2_af_image').slice(0, modello2026 ? undefined : 1)
            const rqNote = modello2026 ? riquadriDelCampo(pdfDoc, form, 'EconomicNotes')[0] : undefined
            const rqKmTotali = riquadriDelCampo(pdfDoc, form, 'KMTotaliNoleggio')[0]
            const haCaselleConsegna = existingFieldNames.has('KmConsegna') || existingFieldNames.has('KmAtPickup')
            let appiattito = false
            // Riquadri della tabella penali: si leggono PRIMA di appiattire,
            // che li fa sparire. Il testo si disegna dopo, sopra tutto.
            const colonnePenali: { rq: Riquadro; righe: string[] }[] = []
            for (const [nome, testo] of [
                ['PenaliLista', penaliListaTesto],
                ['Penali', penaliListaTesto],
                ['TabellaPenali', penaliListaTesto],
                ['PenaliEAddebiti', penaliListaTesto],
                ['PenaliColonna1', penaliColonna1],
                ['PenaliColonna2', penaliColonna2],
            ] as [string, string][]) {
                if (!testo) continue
                const rq = riquadriDelCampo(pdfDoc, form, nome)[0]
                if (rq) colonnePenali.push({ rq, righe: testo.split('\n').map(r => sanitizeForPDF(r)).filter(Boolean) })
            }
            // `Testo4` esiste solo sul modello uniforme, dove la sezione
            // "DATI LOCATORE" e' vuota. Sul modello vecchio quei dati sono
            // gia' stampati: riscriverli li raddoppierebbe.
            const modelloUniforme = rqLocatoreNome.length > 0

            // 09/09/2026 — Ultima riga della tabella franchigie. Il modello ha
            // la parola "Kasko" stampata e, accanto, la casella `Insurance`
            // col nome dell'opzione scelta: usciva "Kasko   Kasko DR7". La
            // parola non serve — la riga deve portare il nome dell'opzione —
            // ma sta nel disegno del PDF, non in una casella: si copre e il
            // nome si scrive al suo posto, allineato alle altre garanzie.
            // Il modello 2026 ha la riga "Kasko · Formula ......" con la sua casella.
            const rqKaskoNome = modelloUniforme && !modello2026 ? riquadriDelCampo(pdfDoc, form, 'Insurance')[0] : undefined
            if (rqKaskoNome) {
                try { form.getTextField('Insurance').setText('') } catch { /* non e' un campo di testo: si lascia com'e' */ }
            }

            try {
                form.flatten()
                appiattito = true
                // Appiattendo restano nelle pagine i rimandi alle caselle tolte:
                // i lettori severi li segnalano come errori del file.
                for (const pg of allPages) {
                    const annots = pg.node.Annots()
                    for (let i = (annots?.size() || 0) - 1; i >= 0; i--) if (!pdfDoc.context.lookup(annots!.get(i))) annots!.remove(i)
                }
                console.log('[generate-contract] Form flattened successfully — PDF is now read-only')
            } catch (flattenErr: any) {
                console.error('[generate-contract] Flatten failed:', flattenErr.message)
                // Fallback: mark all fields read-only so they can't be edited
                for (const field of allFields) {
                    try { field.enableReadOnly() } catch (_) { }
                }
                console.log('[generate-contract] Fields marked read-only as fallback')
            }

            // ─── Logo e DATI LOCATORE ─────────────────────────────────
            // Dopo l'appiattimento: quel che si disegna qui resta sopra, e
            // nessuna casella vuota puo' coprirlo.
            try {
                const fontLoc = await pdfDoc.embedFont(StandardFonts.Helvetica)
                const pagine = pdfDoc.getPages()
                const scrivi = (r: Riquadro | undefined, testo: string) => {
                    if (!r || !testo) return
                    const pg = pagine[r.pagina]
                    if (!pg) return
                    const size = 7
                    pg.drawText(sanitizeForPDF(testo), {
                        x: r.x + 1,
                        y: r.y + (r.h - size) / 2 + 1,
                        size,
                        font: fontLoc,
                        color: rgb(0, 0, 0),
                    })
                }

                if (modelloUniforme) {
                    // Le tre righe di Testo4, dall'alto: ragione sociale,
                    // sede legale, codice fiscale / partita iva.
                    scrivi(rqLocatoreNome[0], locatore.ragione_sociale)
                    scrivi(rqLocatoreNome[1], locatore.sede_legale)
                    scrivi(rqLocatoreNome[2], locatore.piva)
                    scrivi(rqLocatoreTel[0], locatore.telefono)
                    scrivi(rqLocatoreEmail[0], locatore.email)
                    scrivi(rqLuogoStipula[0], 'Cagliari')
                    console.log('[generate-contract] Dati locatore scritti sul modello uniforme')
                }

                // La parola "Kasko" della tabella franchigie sparisce sotto un
                // rettangolo bianco e al suo posto va il nome dell'opzione. Il
                // rettangolo si ferma prima della casella e prima del bordo
                // della cella: copre la parola, non la riga.
                if (rqKaskoNome) {
                    const pg = pagine[rqKaskoNome.pagina]
                    if (pg) {
                        const size = 7
                        pg.drawRectangle({
                            x: rqKaskoNome.x - 28,
                            y: rqKaskoNome.y,
                            width: 28,
                            height: rqKaskoNome.h,
                            color: rgb(1, 1, 1),
                        })
                        if (insuranceLabel) {
                            pg.drawText(sanitizeForPDF(insuranceLabel), {
                                x: rqKaskoNome.x - 23,
                                y: rqKaskoNome.y + (rqKaskoNome.h - size) / 2 + 1,
                                size,
                                font: fontLoc,
                                color: rgb(0, 0, 0),
                            })
                        }
                        console.log(`[generate-contract] Riga franchigie: "${insuranceLabel}" al posto della parola Kasko`)
                    }
                }

                // La tabella delle penali della categoria.
                if (colonnePenali.length > 0) {
                    try {
                        disegnaTabellaPenali(pagine, colonnePenali, fontLoc)
                    } catch (penDrawErr) {
                        console.warn('[generate-contract] tabella penali non disegnata:', (penDrawErr as Error).message)
                    }
                }

                // Le note della prenotazione, a pagina 2 (a pagina 8 se lunghe).
                const note = rqNote ? noteContratto(booking.booking_details) : ''
                if (rqNote && note) {
                    try {
                        scriviNote(pdfDoc, rqNote, note.split(/\r?\n/).map(sanitizeForPDF).filter(Boolean), fontLoc, await pdfDoc.embedFont(StandardFonts.HelveticaBold))
                    } catch (noteErr) {
                        console.error('[generate-contract] note non scritte:', (noteErr as Error).message)
                    }
                }

                // Il logo: il modello uniforme lascia un riquadro vuoto in
                // testa alla prima pagina. Va messo a ogni contratto, altrimenti
                // esce un documento anonimo.
                if (rqLoghi.length > 0) {
                    try {
                        const risp = await fetch(locatore.logo_url)
                        if (risp.ok) {
                            const logoBytes = new Uint8Array(await risp.arrayBuffer())
                            // 15/12/2026 (direzione): "logo piu' grande". Il PNG e'
                            // un quadrato con tanto vuoto intorno: si adatta al
                            // riquadro la sola scritta, non il quadrato.
                            // Si misura PRIMA di embedPng, che consuma i byte.
                            const contenuto = contenutoPng(logoBytes.slice())
                            const logo = await pdfDoc.embedPng(logoBytes)
                            for (const rqLogo of rqLoghi) {
                                const pg = pdfDoc.getPages()[rqLogo.pagina]
                                if (!pg) continue
                                // Dentro il riquadro, proporzioni intatte, centrato.
                                const pos = posizioneLogo(rqLogo, logo, contenuto)
                                // Il vuoto del PNG esce dal riquadro: si ritaglia,
                                // cosi' un logo con fondo bianco non copre il testo.
                                pg.pushOperators(pushGraphicsState(), rectangle(rqLogo.x, rqLogo.y, rqLogo.w, rqLogo.h), clip(), endPath())
                                pg.drawImage(logo, pos)
                                pg.pushOperators(popGraphicsState())
                            }
                            console.log('[generate-contract] Logo disegnato sul contratto')
                        } else {
                            console.warn('[generate-contract] logo non scaricato:', risp.status)
                        }
                    } catch (logoErr) {
                        // Un contratto senza logo si manda lo stesso: meglio
                        // del contratto che non parte.
                        console.warn('[generate-contract] logo non disegnato:', (logoErr as Error).message)
                    }
                }
            } catch (disegnoErr) {
                console.warn('[generate-contract] logo/locatore non disegnati:', (disegnoErr as Error).message)
            }

            // Ultimo disegno sulla prima pagina: la stringe per far posto alle righe.
            if (modelloUniforme && soloTerra && appiattito && rqKmTotali && !haCaselleConsegna) {
                try {
                    const disegnate = aggiungiRigheConsegna(
                        pdfDoc, rqKmTotali,
                        { km: sanitizeForPDF(quadro.km), carburante: sanitizeForPDF(quadro.carburante), territorio: sanitizeForPDF(territorio) },
                        await pdfDoc.embedFont(StandardFonts.Helvetica),
                        await pdfDoc.embedFont(StandardFonts.HelveticaBold),
                    )
                    if (!disegnate) console.warn('[generate-contract] righe km/carburante/territorio: modello con impaginazione diversa, non disegnate')
                } catch (consegnaErr) {
                    console.error('[generate-contract] righe km/carburante/territorio non disegnate:', (consegnaErr as Error).message)
                }
            }
        }

        // Le firme del modello 2026 non stanno sull'ultima pagina: i posti si
        // scrivono nel PDF e DR7 Trust li legge da li'.
        if (modello2026) {
            const posti = postiFirma({
                sepa: !!pianoRate?.iban,
                sepaCliente: !!pianoRate?.iban && !pianoRate.iban_titolare,
                proprietario: ruoloProprietario(bd2026),
            })
            segnaPostiFirma(pdfDoc, posti)
            // Il timbro non deve mai impedire di fare il contratto.
            try { timbraLocatore(pdfDoc, await pdfDoc.embedPng(caricaAsset('timbro-dr7.png', 'contratto')), posti) }
            catch (timbroErr) { console.error('[generate-contract] timbro DR7 non stampato:', (timbroErr as Error).message) }
        }

        // 6. Save and Upload
        const pdfBytes = await pdfDoc.save()
        // Save to 'filled' folder to keep things organized
        const fileName = percorsoStorage(`filled/contratto_${bookingId}_${Date.now()}${pianoRate?.iban ? `_${randomUUID()}` : ''}.pdf`)

        console.log(`[generate-contract] Uploading filled PDF to storage: ${fileName}`)

        const { error: uploadError } = await supabase.storage
            .from('contracts')
            .upload(fileName, pdfBytes, { contentType: 'application/pdf', upsert: true })

        if (uploadError) {
            const error = `Storage upload failed: ${uploadError.message}`
            console.error(`[generate-contract] ${error}`)
            return { statusCode: 500, body: JSON.stringify({ error }) }
        }

        // 7. Get Public URL
        const { data: { publicUrl } } = supabase.storage
            .from('contracts')
            .getPublicUrl(fileName)

        // 2026-07-13: RICONDUZIONE ESTENSIONE. Se reconduct=true e c'e' gia una
        // firma valida, NON chiediamo nuova firma: ristampiamo la firma sul PDF
        // con le nuove date e lo inviamo via WhatsApp come contratto firmato.
        let reconductHandled = false
        let reconductedSignedUrl: string | null = null

        if (reconduct && !reconductBloccatoDa) {
            try {
                const signedReqs = await firmeApposte(bookingId)

                console.log(`[generate-contract] reconduct ${bookingId}: firme trovate=${signedReqs.length}`)
                if (signedReqs && signedReqs.length > 0) {
                    reconductHandled = true
                    // Riconduce SEMPRE, con TUTTI i firmatari (1°/2° guidatore,
                    // garante): la funzione disegna un sigillo per ciascuno.
                    reconductedSignedUrl = await reconductSignedContract({
                        supabase, booking, signedReqs, newUnsignedPdfBytes: pdfBytes,
                        contractNumber, pickupDate, dropoffDate, customerPhone: customer?.telefono || resolvedPhone || '',
                    })
                    // Se il ricondotto NON è stato prodotto (errore upload/PDF): NON
                    // restiamo muti → torniamo al flusso normale così il chiamante
                    // invia comunque il contratto con richiesta di firma.
                    if (!reconductedSignedUrl) {
                        reconductHandled = false
                        console.warn(`[generate-contract] reconduct ${bookingId}: ricondotto non prodotto — fallback a richiesta firma`)
                    }
                    console.log(`[generate-contract] Reconduct estensione ${bookingId} — firmatari=${signedReqs.length} restamp=${!!reconductedSignedUrl}`)
                } else {
                    console.log(`[generate-contract] reconduct richiesto ma nessuna firma per ${bookingId} — flusso normale`)
                }
            } catch (rcErr: any) { console.error('[generate-contract] reconduct fallito:', rcErr?.message) }
        }

        // 8. Save/Update Contracts Table
        //
        // We intentionally avoid .upsert({onConflict:'booking_id'}): contracts.booking_id
        // has an index but NO unique constraint, so PostgREST rejects the upsert and the
        // code used to log-and-continue, leaving contracts.pdf_url stale. Result: after
        // an admin edited a paid booking, the next signing flow delivered the OLD PDF.
        // Do explicit "update latest-if-exists else insert" so it works regardless of
        // DB constraints, and also clear signed_pdf_url so a regenerated row never
        // serves its previous signed copy.
        const contractFields = {
            contract_number: contractNumber,
            contract_date: new Date().toISOString().split('T')[0],
            customer_name: clientName || resolvedName || '',
            customer_email: customer?.email || resolvedEmail || '',
            customer_phone: customer?.telefono || resolvedPhone || '',
            customer_address: clientAddress,
            customer_tax_code: clientVat,
            customer_license_number: driverLicense,
            vehicle_name: vehicleName,
            rental_start_date: pickupDate.toISOString().split('T')[0],
            rental_end_date: dropoffDate.toISOString().split('T')[0],
            daily_rate: 0, // We rely on total amount mostly
            total_days: await computeRentalBillingDays(pickupDate, dropoffDate, supabase),
            total_amount: booking.price_total / 100,
            status: 'active',
            pdf_url: publicUrl,
            // Riconduzione: NON azzerare la firma. Ristampata → usa quel signed_pdf_url;
            // legacy/multi-firmatario → lascia intatto il firmato originale.
            ...(reconductHandled
                ? (reconductedSignedUrl ? { signed_pdf_url: reconductedSignedUrl } : {})
                : { signed_pdf_url: null }),
            updated_at: new Date().toISOString()
        }

        const { data: existingContracts } = await supabase
            .from('contracts')
            .select('id')
            .eq('booking_id', bookingId)
            .order('created_at', { ascending: false })

        let dbError: any = null
        if (existingContracts && existingContracts.length > 0) {
            const latestId = existingContracts[0].id
            const res = await supabase
                .from('contracts')
                .update(contractFields)
                .eq('id', latestId)
            dbError = res.error
        } else {
            const res = await supabase
                .from('contracts')
                .insert({ booking_id: bookingId, ...contractFields })
            dbError = res.error
        }

        if (dbError) {
            console.error('[generate-contract] Failed to sync with contracts table:', dbError)
            return { statusCode: 500, body: JSON.stringify({ error: 'Failed to persist contract: ' + dbError.message }) }
        }

        // 8a. Mark any previous PENDING signature_requests for this booking as
        // superseded so the customer can't open a stale signing link and sign an
        // outdated PDF. Match by booking_id to cover legacy duplicate contract rows.
        // 2026-05-30 BUG FIX: NON toccare le richieste già 'signed' (né 'completed').
        // Prima includevamo 'signed' nella lista → ogni rigenerazione del contratto
        // (automatica dal callback pagamento dopo estensione/topup, o al salvataggio
        // di una prenotazione) marcava le firme già APPOSTE come 'superseded', e in
        // Contratti il booking tornava "in attesa / 0/N firmato" pur essendo firmato
        // (caso reale: DR71589 Fofana, rigenerato più volte oggi). Ora superseder solo
        // le richieste ancora aperte; le firme valide restano.
        try {
            await supabase
                .from('signature_requests')
                .update({ status: 'superseded', updated_at: new Date().toISOString() })
                .eq('booking_id', bookingId)
                .in('status', ['pending', 'otp_sent', 'otp_verified'])
        } catch (cleanupErr) {
            console.warn('[generate-contract] Failed to supersede old signature_requests:', cleanupErr)
        }

        // 8a-bis. Supersede le firme GIA' APPOSTE che ora sono su una versione
        // OBSOLETA del PDF. Bug (confermato 2026-06-08, casi DR71698 Bartoli /
        // DR71689 Demontis): dopo "modifica prenotazione -> rigenera -> rinvia",
        // generate-contract azzera contracts.signed_pdf_url ma le vecchie
        // signature_requests restavano 'signed' con il loro PDF firmato VECCHIO.
        // Risultato: il booking risultava ancora "firmato" e signature-get /
        // TrusteraTab servivano il contratto firmato con i DATI VECCHI.
        // Confrontiamo l'hash del PDF appena rigenerato con l'original_pdf_hash
        // di ogni firma: se DIVERSO i dati sono cambiati -> la firma e' obsoleta
        // e va superseded (il cliente deve rifirmare la nuova versione). Se
        // UGUALE (rigenerazione senza modifiche dati: es. callback pagamento,
        // caso Fofana 2026-05-30) la firma resta valida. Stessa logica hash gia'
        // usata da signature-init per decidere chi deve rifirmare.
        // Riconduzione: la firma e' stata portata sulle nuove date. NON superseder.
        //
        // 2026-08-25 (direzione): "si c'est a resigner, ca doit etre resigne par
        // TOUS". Con `resign:true` non si guarda piu' l'hash: TUTTE le firme di
        // quel contratto decadono, garante e fideiussori compresi. Serviva
        // perche' una firma con `original_pdf_hash` NULL (righe vecchie, o
        // salvate prima che l'hash venisse memorizzato) non veniva mai
        // superseded — restava 'signed' e signature-init la saltava: il cliente
        // riceveva il nuovo link, il garante niente. Fuori da `resign` la
        // regola resta rigorosamente legata all'hash (regressione Fofana: una
        // rigenerazione senza modifiche NON deve invalidare le firme).
        // Si guarda anche il legame per `contract_id`: una richiesta collegata
        // solo al contratto (e non al booking) altrimenti sfuggiva.
        if (!reconductHandled) try {
            const newPdfHash = createHash('sha256').update(Buffer.from(pdfBytes)).digest('hex')
            const contractIds = (existingContracts || []).map(c => c.id)
            const { data: signedByBooking } = await supabase
                .from('signature_requests')
                .select('id, original_pdf_hash')
                .eq('booking_id', bookingId)
                .eq('status', 'signed')
            const { data: signedByContract } = contractIds.length
                ? await supabase
                    .from('signature_requests')
                    .select('id, original_pdf_hash')
                    .in('contract_id', contractIds)
                    .eq('status', 'signed')
                : { data: [] as { id: string; original_pdf_hash: string | null }[] }
            const perId = new Map<string, { id: string; original_pdf_hash: string | null }>()
            for (const r of [...(signedByBooking || []), ...(signedByContract || [])]) perId.set(r.id, r)
            const signedReqs = Array.from(perId.values())
            // 22/12/2026: firme incomplete alla modifica = rifirmano tutti, anche
            // chi aveva gia' firmato (anche se la sua firma non ha l'hash salvato).
            const obsolete = (resign || firmeIncomplete)
                ? signedReqs
                : signedReqs.filter(r => r.original_pdf_hash && r.original_pdf_hash !== newPdfHash)
            if (obsolete.length > 0) {
                await supabase
                    .from('signature_requests')
                    .update({ status: 'superseded', updated_at: new Date().toISOString() })
                    .in('id', obsolete.map(r => r.id))
                console.log(`[generate-contract] Superseded ${obsolete.length} firma/e (booking ${bookingId}) — ${resign ? 'RIFIRMA richiesta dalla configurazione: decadono tutte' : 'PDF obsoleto'} — richiesta nuova firma`)
            }
        } catch (obsoleteErr) {
            console.warn('[generate-contract] Failed to supersede obsolete signed requests:', obsoleteErr)
        }

        // 8b. Update Booking with contract URL (optional but good for direct access)
        await supabase
            .from('bookings')
            .update({
                contract_url: publicUrl,
                booking_details: {
                    ...booking.booking_details,
                    contract_generated_at: new Date().toISOString()
                }
            })
            .eq('id', bookingId)

        console.log('[generate-contract] Success:', publicUrl)
        return {
            statusCode: 200,
            body: JSON.stringify({ success: true, url: publicUrl, reconducted: reconductHandled, signed: !!reconductedSignedUrl })
        }

    } catch (error: any) {
        console.error('[generate-contract] Unexpected error:', error)
        return { statusCode: 500, body: JSON.stringify({ error: error.message, stack: error.stack }) }
    }
}

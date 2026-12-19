import { useState, useEffect, useRef, useLayoutEffect } from 'react'
import { useStatoTab, statoPronto } from '../../../utils/statoTab'
import { ScheletroPagina } from '../../../components/Scheletro'
import { createPortal } from 'react-dom'
import { supabase } from '../../../supabaseClient'
import LimitationOverrideModal from '../../../components/LimitationOverrideModal'
import { useLimitationOverride } from '../../../hooks/useLimitationOverride'
import NuovaCauzioneModal from './NuovaCauzioneModal'
import CassaCauzioneModal from './CassaCauzioneModal'
import toast from 'react-hot-toast'
import { logger } from '../../../utils/logger'
import { authFetch } from '../../../utils/authFetch'
import DateRangeFilter from '../../../components/DateRangeFilter'
import { maskIban, validateIban } from '../../../utils/ibanValidation'
import { logAdminAction } from '../../../utils/logAdminAction'
import { computeCoords, sameCoords, type Coords } from './GestisciMenu'
import BarraRicerca from '../../../components/admin/BarraRicerca'
import { corrispondeRicerca } from '../../../utils/ricerca'

interface Cauzione {
    id: string
    created_at: string
    updated_at: string
    cliente_id: string
    veicolo_id: string
    riferimento_contratto_id: string | null
    data_restituzione_veicolo: string
    scadenza_cauzione: string
    importo: number
    metodo: 'bonifico' | 'carta' | 'preautorizzazione'
    stato: 'Attiva' | 'In scadenza' | 'Restituita' | 'Sbloccata' | 'Incassata' | 'Bloccata' | 'Danno'
    note: string | null
    data_restituzione: string | null
    data_sblocco: string | null
    data_incasso: string | null
    iban: string | null
    intestatario_conto: string | null
    stato_restituzione?: 'DA_RESTITUIRE' | 'RESTITUITA' | 'TRATTENUTA_PARZIALE' | 'TRATTENUTA_TOTALE' | 'NON_DOVUTA' | null
    is_overdue: boolean
    days_until_deadline: number
    cliente_nome?: string
    cliente_email?: string
    cliente_telefono?: string
    veicolo_modello?: string
    veicolo_targa?: string
    nexi_transaction_id?: string | null
    nexi_order_id?: string | null
    // 27/11/2026: riuso della cauzione dal sito (mig. 20261127_cauzione_riutilizzabile).
    prenotazioni_coperte?: string[] | null
    integra_cauzioni?: string[] | null
    /** "Copre anche: Lamborghini (riconsegna 20/12/2026)" */
    riuso_copre?: string[]
    /** "Integra la cauzione di €2000.00 (Porsche Macan)" */
    riuso_integra?: string[]
    // 19/12/2026: fondo cauzione (mig. 20261219_fondo_cauzione).
    quote_coperte?: Record<string, number> | null
    trattenuta_da?: string | null
    /** Quanto resta a fondo per il noleggio successivo (0 = si restituisce tutto). */
    fondo_trattieni?: number
    /** "Ferrari (ritiro 05/01/2027)" */
    fondo_per?: string
    /** Noleggi aperti coperti da questa cauzione. */
    fondo_prenotazioni?: string[]
}

// 27/11/2026: riuso della cauzione (dal sito). Visibile in tabella, scheda e
// "Da Restituire Oggi": una cauzione che copre un noleggio ancora in corso
// non si restituisce.
const righeRiuso = (c: Cauzione) => (
    <>
        {(c.riuso_copre || []).length > 0 && (
            <div className="text-[10px] font-semibold text-cyan-700 dark:text-cyan-400 truncate" title={`Copre anche: ${(c.riuso_copre || []).join(', ')}. Non restituire prima della riconsegna.`}>
                Copre anche: {(c.riuso_copre || []).join(', ')}
            </div>
        )}
        {(c.riuso_integra || []).length > 0 && (
            <div className="text-[10px] font-semibold text-cyan-700 dark:text-cyan-400 truncate" title={`Integrazione: si somma a ${(c.riuso_integra || []).join(', ')}`}>
                Integra la cauzione di {(c.riuso_integra || []).join(', ')}
            </div>
        )}
        {(c.fondo_trattieni || 0) > 0 && (
            <div className="text-[10px] font-semibold text-amber-700 dark:text-amber-400 truncate"
                title="Fondo cauzione: alla restituzione il sistema tiene questa parte per il noleggio successivo e restituisce il resto.">
                {(c.fondo_trattieni || 0) >= Number(c.importo || 0)
                    ? `Tutta a fondo per ${c.fondo_per || 'il noleggio successivo'}: non restituire`
                    : `Da restituire €${(Number(c.importo || 0) - (c.fondo_trattieni || 0)).toFixed(2)} · €${(c.fondo_trattieni || 0).toFixed(2)} restano a fondo per ${c.fondo_per || 'il noleggio successivo'}`}
            </div>
        )}
        {c.trattenuta_da && (
            <div className="text-[10px] font-semibold text-amber-700 dark:text-amber-400 truncate">
                Parte rimasta a fondo da una cauzione precedente
            </div>
        )}
    </>
)

export default function CauzioniTab() {
    // 2026-08-18 (richiesta direzione): sbloccare una pre-autorizzazione libera
    // una garanzia in denaro, quindi passa dall'OTP direzionale come le altre
    // azioni sensibili. Il codice e' configurabile dalla tab OTP
    // ('cauzione_sblocca_preauth'): se la direzione lo disattiva, l'azione parte
    // diretta — nessun blocco duro, mai.
    const override = useLimitationOverride()
    const pendingSbloccoRef = useRef<Cauzione | null>(null)
    const [cauzioni, setCauzioni] = useStatoTab<Cauzione[]>('cauzioni:righe', [])
    // 2026-08-31: il menu azioni della riga era un <details> 'absolute' dentro
    // la card, che ha overflow-hidden: le ultime voci (BLOCCA, SBLOCCA
    // PRE-AUTH, ELIMINA) restavano TAGLIATE dal bordo. Stessa cura di Fatture
    // e Gestisci: esce in un portal con position:fixed, che nessun antenato
    // puo' ritagliare, e su finestra bassa si allarga a colonne.
    const [openActionsId, setOpenActionsId] = useState<string | null>(null)
    const actionsBtnRef = useRef<HTMLButtonElement | null>(null)
    const actionsMenuRef = useRef<HTMLDivElement | null>(null)
    const actionsBaseRef = useRef<{ w: number; h: number } | null>(null)
    const [actionsCoords, setActionsCoords] = useState<Coords | null>(null)
    const [loading, setLoading] = useState(() => !statoPronto('cauzioni:righe'))
    const [showModal, setShowModal] = useState(false)
    const [selectedCauzione, setSelectedCauzione] = useState<Cauzione | null>(null)
    const [searchTerm, setSearchTerm] = useState('')
    // 2026-06-01: filtro periodo Da/A — created_at della cauzione.
    const [dateRange, setDateRange] = useState<{ from: string; to: string }>({ from: '', to: '' })
    const [filterMetodo, setFilterMetodo] = useState<string>('all')
    // FASE 8: filtri rapidi (In scadenza oggi / Scadute non restituite / IBAN mancante).
    const [quickFilter, setQuickFilter] = useState<'all' | 'oggi' | 'scadute' | 'iban_mancante'>('all')
    const [showStorico, setShowStorico] = useState(false)
    const [cassaCauzione, setCassaCauzione] = useState<Cauzione | null>(null)

    // KPI Stats
    const [stats, setStats] = useState({
        incassate: 0,
        in_cassa: 0,
        bloccate: 0,
        da_incassare: 0,
        scadute: 0,
        a_rischio: 0,
        totale_attive: 0,
        totale_incassate: 0,
        totale_da_incassare: 0,
        totale_in_cassa: 0,
        totale_bloccate: 0,
        totale_attive_amount: 0,
        totale_scadute_amount: 0,
        totale_rischio_amount: 0,
        byMonth: [] as Array<{ key: string; label: string; count: number; amount: number }>,
        topClienti: [] as Array<{ id: string; nome: string; count: number; amount: number }>,
    })

    useEffect(() => {
        fetchCauzioni()
    }, [])

    function recalcActionsCoords() {
        const btn = actionsBtnRef.current
        if (!btn) return
        // scrollHeight: l'altezza vera del contenuto, anche quando il
        // maxHeight lo sta gia' tagliando. Misurata a una colonna e poi
        // tenuta ferma finche' il menu resta aperto.
        if (!actionsBaseRef.current && actionsMenuRef.current) {
            actionsBaseRef.current = {
                w: actionsMenuRef.current.offsetWidth,
                h: actionsMenuRef.current.scrollHeight,
            }
        }
        const base = actionsBaseRef.current
        const next = computeCoords(
            btn.getBoundingClientRect(),
            window.innerWidth,
            window.innerHeight,
            base?.w || 176,
            base?.h || 180,
        )
        setActionsCoords(prev => (prev && sameCoords(prev, next)) ? prev : next)
    }

    // Senza array di dipendenze: il primo giro stima, il secondo misura sul
    // pannello ormai montato. Converge perche' sameCoords non riscrive.
    useLayoutEffect(() => {
        if (openActionsId) recalcActionsCoords()
        else {
            actionsBaseRef.current = null
            setActionsCoords(null)
        }
    })

    useEffect(() => {
        if (!openActionsId) return
        const onReposition = () => recalcActionsCoords()
        // 'true' come terzo arg: cattura anche lo scroll della lista.
        window.addEventListener('scroll', onReposition, true)
        window.addEventListener('resize', onReposition)
        return () => {
            window.removeEventListener('scroll', onReposition, true)
            window.removeEventListener('resize', onReposition)
        }
    }, [openActionsId])

    useEffect(() => {
        calculateStats()
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cauzioni])

    const fetchCauzioni = async () => {
        setLoading(true)
        try {
            // Try FK join first, fall back to separate queries if FKs not set up
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            let data: any[] | null = null

            const { data: joinData, error: joinError } = await supabase
                .from('cauzioni')
                .select(`
          *,
          customers_extended!cliente_id(nome, cognome, denominazione, ragione_sociale, tipo_cliente, email, telefono),
          vehicles!veicolo_id(display_name, plate)
        `)
                .order('scadenza_cauzione', { ascending: true })

            if (!joinError && joinData) {
                data = joinData
            } else {
                // FK join failed — fetch cauzioni plain, then enrich with separate queries
                logger.warn('FK join failed, using fallback:', joinError?.message)
                const { data: plainData, error: plainError } = await supabase
                    .from('cauzioni')
                    .select('*')
                    .order('scadenza_cauzione', { ascending: true })

                if (plainError) throw plainError
                data = plainData || []

                // Batch-fetch customers and vehicles
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const clienteIds = [...new Set(data.map((c: any) => c.cliente_id).filter(Boolean))]
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const veicoloIds = [...new Set(data.map((c: any) => c.veicolo_id).filter(Boolean))]

                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const customersMap: Record<string, any> = {}
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const vehiclesMap: Record<string, any> = {}

                if (clienteIds.length > 0) {
                    const { data: customers } = await supabase
                        .from('customers_extended')
                        .select('id, nome, cognome, denominazione, ragione_sociale, tipo_cliente, email')
                        .in('id', clienteIds)
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    ;(customers || []).forEach((c: any) => { customersMap[c.id] = c })
                }

                if (veicoloIds.length > 0) {
                    const { data: vehicles } = await supabase
                        .from('vehicles')
                        .select('id, display_name, plate')
                        .in('id', veicoloIds)
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    ;(vehicles || []).forEach((v: any) => { vehiclesMap[v.id] = v })
                }

                // Attach to data
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                data = data.map((c: any) => ({
                    ...c,
                    customers_extended: customersMap[c.cliente_id] || null,
                    vehicles: vehiclesMap[c.veicolo_id] || null
                }))
            }

            // Fallback: when veicolo_id was nulled (vehicle deleted) or the join missed,
            // resolve the vehicle from the linked booking — bookings keep vehicle_name /
            // vehicle_plate as denormalized strings even after the vehicle is removed.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const needsBookingLookup: any[] = (data || []).filter((c: any) => {
                const v = c.vehicles
                const hasVehicle = v && (v.display_name || v.plate)
                return !hasVehicle && c.riferimento_contratto_id
            })
            if (needsBookingLookup.length > 0) {
                const bookingIds = [...new Set(needsBookingLookup.map(c => c.riferimento_contratto_id).filter(Boolean))]
                const { data: bookingRows } = await supabase
                    .from('bookings')
                    .select('id, vehicle_name, vehicle_plate, booking_details')
                    .in('id', bookingIds)
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const bookingMap: Record<string, any> = {}
                ;(bookingRows || []).forEach(b => { bookingMap[b.id] = b })
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                data = (data || []).map((c: any) => {
                    if (c.vehicles && (c.vehicles.display_name || c.vehicles.plate)) return c
                    const b = c.riferimento_contratto_id ? bookingMap[c.riferimento_contratto_id] : null
                    if (!b) return c
                    const fallbackName = b.vehicle_name || b.booking_details?.vehicleMakeModel || ''
                    const fallbackPlate = b.vehicle_plate || ''
                    if (!fallbackName && !fallbackPlate) return c
                    return { ...c, vehicles: { display_name: fallbackName, plate: fallbackPlate } }
                })
            }

            const today = new Date()
            today.setHours(0, 0, 0, 0)

            // 27/11/2026: una cauzione versata puo' coprire anche noleggi
            // successivi (area cliente del sito). Qui si legge quali, cosi'
            // nessuno la restituisce prima della riconsegna dell'ultimo.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const idsCoperte = [...new Set((data || []).flatMap((c: any) => (c.prenotazioni_coperte || []) as string[]))]
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const prenCoperte: Record<string, any> = {}
            if (idsCoperte.length > 0) {
                const { data: rowsCoperte } = await supabase
                    .from('bookings')
                    .select('id, vehicle_name, pickup_date, dropoff_date, status, deposit_amount, booking_details')
                    .in('id', idsCoperte)
                ;(rowsCoperte || []).forEach(b => { prenCoperte[b.id] = b })
            }
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const perIdCauzione: Record<string, any> = {}
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            ;(data || []).forEach((c: any) => { perIdCauzione[c.id] = c })
            const dataBreve = (v: string | null | undefined) =>
                v ? new Date(v).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' }) : '—'

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const formattedData = (data || []).map((c: any) => {
                const riusoCopre: string[] = ((c.prenotazioni_coperte || []) as string[]).map(id => {
                    const b = prenCoperte[id]
                    return b ? `${b.vehicle_name || 'Noleggio'} (riconsegna ${dataBreve(b.dropoff_date)})` : 'Noleggio successivo'
                })
                const riusoIntegra: string[] = ((c.integra_cauzioni || []) as string[]).map(id => {
                    const a = perIdCauzione[id]
                    return a ? `€${Number(a.importo).toFixed(2)} (${a.vehicles?.display_name || 'cauzione precedente'})` : 'cauzione precedente'
                })
                // 19/12/2026: fondo cauzione. Per i noleggi ancora aperti coperti
                // da questa cauzione serve la quota piu' alta: quella resta, il
                // resto si restituisce. Stessa regola di dr7_cauzione_da_trattenere.
                const CHIUSE = ['cancelled', 'annullata', 'completed', 'completata', 'rejected', 'rifiutata']
                let fondoTrattieni = 0
                let fondoPer = ''
                const fondoPrenotazioni: string[] = []
                for (const id of ((c.prenotazioni_coperte || []) as string[])) {
                    const b = prenCoperte[id]
                    if (!b || id === c.riferimento_contratto_id) continue
                    if (CHIUSE.includes(String(b.status || '').toLowerCase())) continue
                    const det = (b.booking_details || {}) as Record<string, unknown>
                    const senza = ['no_deposit', 'vehicle_deposit'].includes(String(det.depositOption || ''))
                    const richiesta = senza ? 0 : Number(b.deposit_amount ?? det.deposit ?? 0) || 0
                    const q = Number((c.quote_coperte || {})[id])
                    const quota = Math.min(Number(c.importo || 0), Number.isFinite(q) && q > 0 ? q : richiesta)
                    if (quota <= 0) continue
                    fondoPrenotazioni.push(id)
                    if (quota > fondoTrattieni) {
                        fondoTrattieni = quota
                        fondoPer = `${b.vehicle_name || 'noleggio successivo'} (ritiro ${dataBreve(b.pickup_date)})`
                    }
                }
                const scadenzaDate = new Date(c.scadenza_cauzione)
                scadenzaDate.setHours(0, 0, 0, 0)

                const daysUntilDeadline = Math.floor((scadenzaDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24))
                const isOverdue = daysUntilDeadline < 0 && c.stato !== 'Restituita' && c.stato !== 'Sbloccata' && c.stato !== 'Bloccata'

                let clienteName = 'Cliente Sconosciuto';
                if (c.customers_extended) {
                    if (c.customers_extended.tipo_cliente === 'azienda' && (c.customers_extended.ragione_sociale || c.customers_extended.denominazione)) {
                        clienteName = c.customers_extended.ragione_sociale || c.customers_extended.denominazione;
                    } else if (c.customers_extended.nome || c.customers_extended.cognome) {
                        clienteName = `${c.customers_extended.nome || ''} ${c.customers_extended.cognome || ''}`.trim();
                    }
                }

                return {
                    ...c,
                    is_overdue: isOverdue,
                    days_until_deadline: daysUntilDeadline,
                    cliente_nome: clienteName,
                    cliente_email: c.customers_extended?.email || '',
                    cliente_telefono: c.customers_extended?.telefono || '',
                    veicolo_modello: c.vehicles?.display_name || 'N/A',
                    veicolo_targa: c.vehicles?.plate || 'N/A',
                    riuso_copre: riusoCopre,
                    riuso_integra: riusoIntegra,
                    fondo_trattieni: fondoTrattieni,
                    fondo_per: fondoPer,
                    fondo_prenotazioni: fondoPrenotazioni,
                }
            })

            // 19/12/2026: il calcolo vero della parte da tenere a fondo e' nel
            // database (dr7_cauzione_da_trattenere): conta anche i noleggi gia'
            // riconsegnati ma ancora entro la loro scadenza e somma quelli
            // sovrapposti. Se la funzione non risponde resta la stima sopra.
            const conCopertura = formattedData.filter((c: Cauzione) =>
                (c.prenotazioni_coperte || []).length > 0 && !['Restituita', 'Sbloccata', 'Danno'].includes(c.stato))
            await Promise.all(conCopertura.map(async (c: Cauzione) => {
                const { data: tr, error: trErr } = await supabase.rpc('dr7_cauzione_da_trattenere', { p_cauzione_id: c.id })
                if (trErr) return
                const riga = Array.isArray(tr) ? tr[0] : null
                const b = riga?.booking_id ? prenCoperte[riga.booking_id] : null
                c.fondo_trattieni = riga ? Number(riga.trattieni) || 0 : 0
                c.fondo_per = b ? `${b.vehicle_name || 'noleggio coperto'} (riconsegna ${dataBreve(b.dropoff_date)})` : (c.fondo_per || '')
                c.fondo_prenotazioni = (c.prenotazioni_coperte || []).filter(id => id !== c.riferimento_contratto_id)
            }))

            setCauzioni(formattedData)
        } catch (error: unknown) {
          const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error fetching cauzioni:', error)
            toast.error(`Errore nel caricamento delle cauzioni: ${_errMsg}`)
        } finally {
            setLoading(false)
        }
    }

    const calculateStats = () => {
        const visible = cauzioni.filter(c => c.stato !== 'Restituita' && c.stato !== 'Sbloccata' && c.stato !== 'Bloccata')
        const incassateList = visible.filter(c => c.data_incasso)
        const daIncassareList = visible.filter(c => !c.data_incasso)
        const incassate = incassateList.length
        // "In Cassa" = trattenuta E gia' incassata: i soldi sono davvero entrati.
        // "Bloccata" senza incasso e' un'altra cosa: la cauzione resta ferma
        // (tipicamente il cliente la lascia per un noleggio successivo), nessun
        // incasso e nessun movimento di cassa. Contarla come in cassa gonfiava
        // il totale con denaro mai preso.
        const inCassaList = cauzioni.filter(c => c.stato === 'Bloccata' && !!c.data_incasso)
        const in_cassa = inCassaList.length
        const bloccateList = cauzioni.filter(c => c.stato === 'Bloccata' && !c.data_incasso)
        const bloccate = bloccateList.length
        const da_incassare = daIncassareList.length
        const scaduteList = visible.filter(c => c.is_overdue)
        const scadute = scaduteList.length
        // "A rischio": cauzioni attive (non scadute, non incassate) entro 3 gg.
        const rischioList = daIncassareList.filter(c => !c.is_overdue && c.days_until_deadline <= 3 && c.days_until_deadline >= 0)
        const a_rischio = rischioList.length

        const totale_incassate = incassateList.reduce((sum, c) => sum + Number(c.importo), 0)
        const totale_da_incassare = daIncassareList.reduce((sum, c) => sum + Number(c.importo), 0)
        const totale_in_cassa = inCassaList.reduce((sum, c) => sum + Number(c.importo), 0)
        const totale_bloccate = bloccateList.reduce((sum, c) => sum + Number(c.importo), 0)
        // Le bloccate restano denaro del cliente fermo presso DR7: contano fra
        // le attive, altrimenti sparirebbero da ogni totale.
        const totale_attive = visible.length + in_cassa + bloccate
        const totale_attive_amount = visible.reduce((s, c) => s + Number(c.importo), 0) + totale_in_cassa + totale_bloccate
        const totale_scadute_amount = scaduteList.reduce((s, c) => s + Number(c.importo), 0)
        const totale_rischio_amount = rischioList.reduce((s, c) => s + Number(c.importo), 0)

        // Andamento ultimi 6 mesi: count + somma importi per mese di created_at.
        const now = new Date()
        const monthKeys: string[] = []
        const byMonthMap = new Map<string, { count: number; amount: number }>()
        for (let i = 5; i >= 0; i--) {
            const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
            monthKeys.push(key)
            byMonthMap.set(key, { count: 0, amount: 0 })
        }
        cauzioni.forEach(c => {
            const d = new Date(c.created_at)
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
            const b = byMonthMap.get(key)
            if (!b) return
            b.count++
            b.amount += Number(c.importo) || 0
        })
        const byMonth = monthKeys.map(key => {
            const [y, m] = key.split('-').map(Number)
            const dd = new Date(y, m - 1, 1)
            return {
                key,
                label: dd.toLocaleDateString('it-IT', { month: 'short', year: '2-digit' }),
                count: byMonthMap.get(key)!.count,
                amount: byMonthMap.get(key)!.amount,
            }
        })

        // Top clienti per cauzioni ATTIVE (non chiuse).
        const clienteMap = new Map<string, { id: string; nome: string; count: number; amount: number }>()
        const activeForRanking = [...visible, ...inCassaList, ...bloccateList]
        activeForRanking.forEach(c => {
            const id = c.cliente_id || 'unknown'
            const nome = c.cliente_nome || 'N/A'
            const cur = clienteMap.get(id) || { id, nome, count: 0, amount: 0 }
            cur.count++
            cur.amount += Number(c.importo) || 0
            clienteMap.set(id, cur)
        })
        const topClienti = Array.from(clienteMap.values()).sort((a, b) => b.amount - a.amount).slice(0, 4)

        setStats({
            incassate, in_cassa, bloccate, da_incassare, scadute, a_rischio,
            totale_attive,
            totale_incassate, totale_da_incassare, totale_in_cassa, totale_bloccate,
            totale_attive_amount, totale_scadute_amount, totale_rischio_amount,
            byMonth, topClienti,
        })
    }

    // --- Section Filters ---
    const visibleCauzioni = cauzioni.filter(c => c.stato !== 'Restituita' && c.stato !== 'Sbloccata' && c.stato !== 'Bloccata' && c.stato !== 'Danno')

    // 2026-06-01: helper periodo Da/A su created_at (UTC → YYYY-MM-DD Rome).
    const passesDateRange = (c: Cauzione): boolean => {
        if (!dateRange.from && !dateRange.to) return true
        if (!c.created_at) return true
        const romeDay = new Date(c.created_at).toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
        if (dateRange.from && romeDay < dateRange.from) return false
        if (dateRange.to && romeDay > dateRange.to) return false
        return true
    }
    // FASE 8: una cauzione da restituire senza IBAN valido.
    const isTerminaleRestituzione = (c: Cauzione) =>
        c.stato_restituzione === 'RESTITUITA' || c.stato_restituzione === 'TRATTENUTA_TOTALE' || c.stato_restituzione === 'NON_DOVUTA' ||
        c.stato === 'Restituita' || c.stato === 'Sbloccata'
    const isIbanMancante = (c: Cauzione) =>
        !isTerminaleRestituzione(c) && c.metodo !== 'preautorizzazione' && !validateIban(c.iban || '').valid
    const matchesQuickFilter = (c: Cauzione) => {
        if (quickFilter === 'all') return true
        if (quickFilter === 'oggi') return c.days_until_deadline === 0 && !isTerminaleRestituzione(c)
        if (quickFilter === 'scadute') return c.is_overdue && !isTerminaleRestituzione(c)
        if (quickFilter === 'iban_mancante') return isIbanMancante(c)
        return true
    }
    const oggiCount = cauzioni.filter(c => c.days_until_deadline === 0 && !isTerminaleRestituzione(c)).length
    const scaduteCount = cauzioni.filter(c => c.is_overdue && !isTerminaleRestituzione(c)).length
    const ibanMancanteCount = cauzioni.filter(isIbanMancante).length

    const applySearch = (list: Cauzione[]) => list.filter(c => {
        if (!passesDateRange(c)) return false
        // 02/10/2026: regola unica utils/ricerca (nome in qualunque ordine,
        // telefono per cifre con/senza +39, targa senza spazi).
        const matchesSearch = corrispondeRicerca(searchTerm, [
            c.cliente_nome, c.cliente_email, c.cliente_telefono,
            c.veicolo_modello, c.veicolo_targa,
            c.intestatario_conto,
        ])
        const matchesMetodo = filterMetodo === 'all' || c.metodo === filterMetodo
        return matchesSearch && matchesMetodo && matchesQuickFilter(c)
    })

    // Sort for INCASSATE: scadute first, then in scadenza, then attive. Within each group, nearest deadline first.
    const sortByUrgency = (list: Cauzione[]) => {
        return [...list].sort((a, b) => {
            const priorityA = a.is_overdue ? 0 : a.stato === 'In scadenza' ? 1 : 2
            const priorityB = b.is_overdue ? 0 : b.stato === 'In scadenza' ? 1 : 2
            if (priorityA !== priorityB) return priorityA - priorityB
            return a.days_until_deadline - b.days_until_deadline
        })
    }

    const incassate = sortByUrgency(applySearch(
        visibleCauzioni.filter(c => c.data_incasso)
    ))
    const daIncassare = applySearch(
        visibleCauzioni.filter(c => !c.data_incasso)
    ).sort((a, b) => a.days_until_deadline - b.days_until_deadline)

    // Storico: processed cauzioni (Restituita, Sbloccata, Bloccata, Danno)
    const storicoCauzioni = applySearch(
        cauzioni.filter(c => c.stato === 'Restituita' || c.stato === 'Sbloccata' || c.stato === 'Bloccata' || c.stato === 'Danno')
    ).sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())

    // --- Handlers ---

    /**
     * Fire-and-forget: notifica al sistema Messaggi di Sistema Pro che e'
     * accaduto un evento cauzione (collected, refunded, ecc.). Il backend
     * (trigger-system-event netlify function) carica l'entita', costruisce
     * il synthetic booking col cliente reale e dispatcha ai template Pro
     * con quel trigger_event configurato. Non blocca il flusso UI.
     */
    const fireCauzioneEvent = async (cauzioneId: string, event: string): Promise<number> => {
        try {
            const res = await fetch('/.netlify/functions/trigger-system-event', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ event, entityType: 'cauzione', entityId: cauzioneId }),
            })
            // 2026-08-27: il chiamante deve poter sapere se un template e'
            // partito davvero, per non mandare due volte lo stesso messaggio
            // quando lo stesso template e' collegato anche per evento.
            const j = await res.json().catch(() => ({}))
            return Number(j?.sent || 0)
        } catch (e) {
            console.warn(`[CauzioniTab] ${event} trigger failed (non-blocking):`, e)
            return 0
        }
    }

    /**
     * 2026-08-27: messaggio "cauzione incassata" instradato per EVENTO
     * (`cauzione_incassata` nella lista eventi di Messaggi di Sistema Pro),
     * cosi' UN SOLO template puo' coprire sia il tasto INCASSA sia la
     * pre-autorizzazione completata dal link (`cauzione_preauth_completed`).
     * Se nessun template dichiara l'evento, il resolver salta l'invio: niente
     * testo hardcoded e nessun messaggio a sorpresa.
     */
    const sendCauzioneIncassataMessage = async (cauzione: Cauzione) => {
        const phone = (cauzione.cliente_telefono || '').trim()
        if (!phone) { console.warn('[CauzioniTab] Cauzione incassata: nessun telefono cliente'); return }
        try {
            const customerName = cauzione.cliente_nome || 'Cliente'
            const amountStr = Number(cauzione.importo).toFixed(2)
            await fetch('/.netlify/functions/send-whatsapp-notification', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    customPhone: phone,
                    templateKey: 'cauzione_incassata',
                    booking: { service_type: 'rental' },
                    templateVars: {
                        '{nome}': customerName.split(' ')[0] || 'Cliente',
                        '{nome cliente}': customerName,
                        '{nome_cliente}': customerName,
                        '{cliente}': customerName,
                        '{customer_name}': customerName,
                        '{amount}': amountStr,
                        '{importo}': amountStr,
                        '{total}': amountStr,
                        '{vehicle_name}': cauzione.veicolo_modello || '',
                        '{targa}': cauzione.veicolo_targa || '',
                        '{data}': new Date().toLocaleDateString('it-IT'),
                    },
                }),
            })
        } catch (e) {
            console.warn('[CauzioniTab] sendCauzioneIncassataMessage fallito (non-blocking):', e)
        }
    }

    // Quando la cauzione viene INCASSATA, chiedi al cliente l'IBAN per il
    // rimborso. 25/09/2026: l'invio e' sul server (richiesta-iban-cauzione),
    // lo stesso usato dal link Nexi e dal recupero nel cron: parte una volta
    // sola per cauzione, qualunque strada la incassi. Non bloccante.
    const sendIbanRequest = async (cauzione: Cauzione) => {
        try {
            const res = await fetch('/.netlify/functions/richiesta-iban-cauzione', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cauzioneId: cauzione.id }),
            })
            const j = await res.json().catch(() => ({}))
            if (j?.esito === 'inviata') toast.success('Richiesta IBAN inviata al cliente')
            else if (j?.esito === 'template_mancante') toast.error('Template "Richiesta IBAN" mancante o disattivato in Messaggi di Sistema Pro')
            else if (j?.esito === 'senza_telefono') toast.error('Richiesta IBAN non inviata: il cliente non ha un telefono')
            else if (j?.esito === 'errore') toast.error('Richiesta IBAN non partita: il sistema riprova da solo')
        } catch (e) {
            console.warn('[CauzioniTab] sendIbanRequest fallito (non-blocking):', e)
        }
    }

    // 19/12/2026 (direzione): fondo cauzione. Prima di restituire, la parte
    // che serve a un noleggio successivo del cliente resta a fondo (diventa
    // una cauzione a parte) e si restituisce solo il resto.
    // ok=false: l'operatore ha annullato. nuovaId: la parte rimasta a fondo
    // (da riunire se la restituzione fallisce). ricalcola: noleggi rimasti
    // senza cauzione perche' si e' scelto di restituire tutto.
    const trattieniFondoPrimaDiRestituire = async (cauzione: Cauzione, preauth: boolean): Promise<{ ok: boolean; nuovaId?: string | null; ricalcola?: string[] }> => {
        const trattieni = Number(cauzione.fondo_trattieni || 0)
        if (!(trattieni > 0)) return { ok: true }
        const importo = Number(cauzione.importo || 0)
        const per = cauzione.fondo_per || 'il noleggio successivo'
        if (trattieni >= importo) {
            const tutto = confirm(
                `Tutta la cauzione di EUR ${importo.toFixed(2)} serve per ${per}.\n\n` +
                'Restituirla comunque per intero? Quel noleggio restera\' senza cauzione e ne verra\' creata una nuova da incassare.'
            )
            return tutto ? { ok: true, ricalcola: cauzione.fondo_prenotazioni || [] } : { ok: false }
        }
        const daRestituire = Math.round((importo - trattieni) * 100) / 100
        const conferma = confirm(
            `Fondo cauzione: restituire EUR ${daRestituire.toFixed(2)}.\n` +
            `EUR ${trattieni.toFixed(2)} restano a fondo per ${per}.` +
            (preauth ? '\n\nSulla carta si sblocca solo la parte da restituire. Se Nexi non accetta lo sblocco parziale, non cambia niente.' : '')
        )
        if (!conferma) return { ok: false }
        const { data: nuovaId, error } = await supabase.rpc('dr7_cauzione_trattieni_a_fondo', { p_cauzione_id: cauzione.id })
        if (error) {
            toast.error(`Fondo cauzione: ${error.message}`)
            return { ok: false }
        }
        return { ok: true, nuovaId: (nuovaId as string | null) || null }
    }
    const annullaTrattenuta = async (cauzione: Cauzione, nuovaId?: string | null) => {
        if (!nuovaId) return
        const { error } = await supabase.rpc('dr7_cauzione_annulla_trattenuta', { p_cauzione_id: cauzione.id, p_nuova_id: nuovaId })
        if (error) toast.error(`Fondo cauzione non riunito: ${error.message}. Controlla le cauzioni del cliente.`)
    }
    const ricalcolaNoleggiScoperti = async (ids?: string[]) => {
        for (const id of ids || []) {
            const { error } = await supabase.rpc('dr7_cauzione_ricalcola_prenotazione', { p_booking_id: id })
            if (error) console.warn('[fondo cauzione] ricalcolo prenotazione', id, error.message)
        }
        if ((ids || []).length) toast('Il noleggio successivo ha ora una sua cauzione da incassare', { duration: 6000 })
    }

    const handleMarkRestituita = async (cauzione: Cauzione) => {
        const fondo = await trattieniFondoPrimaDiRestituire(cauzione, false)
        if (!fondo.ok) return
        const note = prompt('Note opzionali per la restituzione:')
        if (note === null) {
            await annullaTrattenuta(cauzione, fondo.nuovaId)
            fetchCauzioni()
            return
        }

        try {
            const { error } = await supabase.rpc('mark_cauzione_restituita', {
                cauzione_id: cauzione.id,
                return_note: note || null
            })

            if (error) throw error

            toast.success(fondo.nuovaId
                ? `Restituiti EUR ${(Number(cauzione.importo || 0) - Number(cauzione.fondo_trattieni || 0)).toFixed(2)}: il resto rimane a fondo`
                : 'Cauzione marcata come Restituita')
            fireCauzioneEvent(cauzione.id, 'on_cauzione_refunded')
            await ricalcolaNoleggiScoperti(fondo.ricalcola)
            fetchCauzioni()
        } catch (error: unknown) {
          const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error marking restituita:', error)
            toast.error(`Errore: ${_errMsg}`)
            await annullaTrattenuta(cauzione, fondo.nuovaId)
            fetchCauzioni()
        }
    }

    // @ts-ignore
    const handleAddebitaMIT = async (cauzione: Cauzione) => {
        try {
            // Find customer's contractId from customers_extended or nexi_transactions
            let contractId = ''

            if (cauzione.cliente_id) {
                const { data: cust } = await supabase
                    .from('customers_extended')
                    .select('metadata')
                    .eq('id', cauzione.cliente_id)
                    .maybeSingle()
                contractId = cust?.metadata?.nexi_contract_id || ''
            }

            // Fallback 1: check nexi_transactions for this customer's booking
            if (!contractId && cauzione.riferimento_contratto_id) {
                const { data: txn } = await supabase
                    .from('nexi_transactions')
                    .select('contract_id')
                    .eq('booking_id', cauzione.riferimento_contratto_id)
                    .eq('status', 'completed')
                    .not('contract_id', 'is', null)
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle()
                contractId = txn?.contract_id || ''
            }

            // Fallback 2: check nexi_transactions by customer email
            if (!contractId && cauzione.cliente_email) {
                const { data: txn } = await supabase
                    .from('nexi_transactions')
                    .select('contract_id')
                    .eq('customer_email', cauzione.cliente_email)
                    .eq('status', 'completed')
                    .not('contract_id', 'is', null)
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle()
                contractId = txn?.contract_id || ''
            }

            // Fallback 3: check by customer email case-insensitive
            if (!contractId && cauzione.cliente_email) {
                const { data: txn } = await supabase
                    .from('nexi_transactions')
                    .select('contract_id')
                    .ilike('customer_email', cauzione.cliente_email)
                    .eq('status', 'completed')
                    .not('contract_id', 'is', null)
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle()
                contractId = txn?.contract_id || ''
            }

            if (!contractId) {
                toast.error('Nessuna carta tokenizzata trovata per questo cliente. Usa "INVIA LINK" invece.')
                return
            }

            if (!confirm(`Bloccare €${Number(cauzione.importo).toFixed(2)} sulla carta salvata di ${cauzione.cliente_nome}? (Pre-autorizzazione)`)) return

            toast.loading('Pre-autorizzazione in corso...', { id: 'mit' })

            const mitPayload = {
                contractId,
                amount: Number(cauzione.importo),
                description: `Cauzione ${cauzione.veicolo_modello || ''} - ${cauzione.cliente_nome || ''}`,
                bookingId: cauzione.riferimento_contratto_id || null,
                customerName: cauzione.cliente_nome || '',
                captureType: 'EXPLICIT'
            }

            const res = await authFetch('/.netlify/functions/nexi-charge-mit', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(mitPayload)
            })
            const result = await res.json()
            toast.dismiss('mit')

            if (!res.ok) {
                if (JSON.stringify(result).toLowerCase().includes('implicit')) {
                    // Contract doesn't support pre-auth — tell admin to use pay link instead
                    toast.error('La carta di questo cliente non supporta la pre-autorizzazione. Usa "INVIA LINK" per creare un pagamento con blocco.')
                } else {
                    toast.error('Pre-autorizzazione fallita: ' + (result.error || 'Errore'))
                }
                return
            }

            toast.success(`€${Number(cauzione.importo).toFixed(2)} bloccato sulla carta!`)
            await supabase.from('cauzioni').update({
                stato: 'Attiva',
                nexi_transaction_id: result.operationId || result.orderId,
                nexi_order_id: result.orderId,
                note: `Pre-auth MIT — €${Number(cauzione.importo).toFixed(2)} bloccati sulla carta — ${new Date().toLocaleDateString('it-IT')}`,
                updated_at: new Date().toISOString()
            }).eq('id', cauzione.id)
            fetchCauzioni()
        } catch (error: unknown) {
          const _errMsg = error instanceof Error ? error.message : String(error)
            toast.dismiss('mit')
            toast.error(_errMsg || 'Errore')
        }
    }

    const handleSendPayLink = async (cauzione: Cauzione) => {
        try {
            toast.loading('Generazione link pre-autorizzazione...', { id: 'paylink' })

            // Use nexi-create-preauth for cauzioni — holds the money without charging
            const response = await authFetch('/.netlify/functions/nexi-create-preauth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    cauzioneId: cauzione.id,
                    amount: cauzione.importo,
                    customerEmail: cauzione.cliente_email || '',
                    customerName: cauzione.cliente_nome || 'Cliente',
                    description: `Cauzione ${cauzione.veicolo_modello || ''} - ${cauzione.cliente_nome || ''}`,
                    expirationHours: 1
                })
            })
            const result = await response.json()
            toast.dismiss('paylink')

            if (!response.ok) throw new Error(result.error || 'Errore generazione link')

            if (result.paymentUrl) {
                // Send via WhatsApp first (priority)
                const phone = cauzione.cliente_telefono
                if (phone) {
                    const contractRef = (cauzione.riferimento_contratto_id || '').substring(0, 8).toUpperCase() || 'N/A'
                    const sendRes = await fetch('/.netlify/functions/send-whatsapp-notification', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            customPhone: phone,
                            // BUG FIX 2026-05-13: era 'pro_richiesta_cauzione' hardcoded.
                            // Adesso legacy event key — il resolver sceglie il template
                            // via handled_events (custom > canonical).
                            templateKey: 'deposit_request_customer',
                            booking: { service_type: 'rental' },
                            templateVars: (() => {
                                const customerName = cauzione.cliente_nome || 'Cliente'
                                const amountStr = Number(cauzione.importo).toFixed(2)
                                return {
                                    '{customer_name}': customerName,
                                    '{nome}': customerName.split(' ')[0] || 'Cliente',
                                    '{amount}': amountStr,
                                    '{total}': amountStr,
                                    '{importo}': amountStr,
                                    '{link}': result.paymentUrl,
                                    '{payment_link}': result.paymentUrl,
                                    '{contract_ref}': contractRef,
                                    '{contratto}': contractRef,
                                    '{booking_ref}': contractRef,
                                    '{booking_id}': contractRef,
                                }
                            })(),
                            skipHeader: false,
                        })
                    })
                    const sendJson = await sendRes.json().catch(() => ({}))
                    if (sendJson?.skipped && sendJson?.reason === 'pro_template_unavailable') {
                        toast.error('Template mancante in Messaggi di Sistema Pro')
                    } else {
                        toast.success('Link cauzione inviato via WhatsApp al cliente!')
                    }
                } else {
                    // No phone — copy to clipboard as fallback
                    try {
                        await navigator.clipboard.writeText(result.paymentUrl)
                        toast.success('Link copiato! Nessun telefono trovato per inviare WhatsApp.')
                    } catch {
                        prompt('Nessun telefono trovato. Copia il link:', result.paymentUrl)
                    }
                }

                fetchCauzioni()
            }
        } catch (error: unknown) {
          const _errMsg = error instanceof Error ? error.message : String(error)
            toast.dismiss('paylink')
            toast.error(_errMsg || 'Errore')
        }
    }

    // 2026-07-18: "LINK INCASSO" — a differenza di LINK PRE-AUTH (blocco/hold via
    // nexi-create-preauth), questo genera un link che ADDEBITA davvero la cauzione
    // (nexi-pay-by-link, captureType IMPLICIT). Passa cauzioneId + paymentPurpose
    // 'cauzione' così il callback (nexi-payment-callback) marca la cauzione come
    // Incassata automaticamente al pagamento. Stesso messaggio WhatsApp del link
    // pre-auth (deposit_request_customer), come richiesto.
    const handleSendIncassoLink = async (cauzione: Cauzione) => {
        try {
            toast.loading('Generazione link incasso...', { id: 'incassolink' })

            const response = await authFetch('/.netlify/functions/nexi-pay-by-link', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    cauzioneId: cauzione.id,
                    amount: cauzione.importo,
                    customerEmail: cauzione.cliente_email || '',
                    customerName: cauzione.cliente_nome || 'Cliente',
                    description: `Cauzione ${cauzione.veicolo_modello || ''} - ${cauzione.cliente_nome || ''}`,
                    paymentPurpose: 'cauzione',
                    expirationHours: 1,
                })
            })
            const result = await response.json()
            toast.dismiss('incassolink')

            if (!response.ok) throw new Error(result.error || 'Errore generazione link')

            if (result.paymentUrl) {
                const phone = cauzione.cliente_telefono
                if (phone) {
                    const contractRef = (cauzione.riferimento_contratto_id || '').substring(0, 8).toUpperCase() || 'N/A'
                    const sendRes = await fetch('/.netlify/functions/send-whatsapp-notification', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            customPhone: phone,
                            // Stesso template del link pre-auth (richiesto): il resolver
                            // sceglie il Pro template via handled_events.
                            templateKey: 'deposit_request_customer',
                            booking: { service_type: 'rental' },
                            templateVars: (() => {
                                const customerName = cauzione.cliente_nome || 'Cliente'
                                const amountStr = Number(cauzione.importo).toFixed(2)
                                return {
                                    '{customer_name}': customerName,
                                    '{nome}': customerName.split(' ')[0] || 'Cliente',
                                    '{amount}': amountStr,
                                    '{total}': amountStr,
                                    '{importo}': amountStr,
                                    '{link}': result.paymentUrl,
                                    '{payment_link}': result.paymentUrl,
                                    '{contract_ref}': contractRef,
                                    '{contratto}': contractRef,
                                    '{booking_ref}': contractRef,
                                    '{booking_id}': contractRef,
                                }
                            })(),
                            skipHeader: false,
                        })
                    })
                    const sendJson = await sendRes.json().catch(() => ({}))
                    if (sendJson?.skipped && sendJson?.reason === 'pro_template_unavailable') {
                        toast.error('Template mancante in Messaggi di Sistema Pro')
                    } else {
                        toast.success('Link incasso inviato via WhatsApp al cliente!')
                    }
                } else {
                    try {
                        await navigator.clipboard.writeText(result.paymentUrl)
                        toast.success('Link incasso copiato! Nessun telefono trovato per inviare WhatsApp.')
                    } catch {
                        prompt('Nessun telefono trovato. Copia il link incasso:', result.paymentUrl)
                    }
                }
                fetchCauzioni()
            }
        } catch (error: unknown) {
            const _errMsg = error instanceof Error ? error.message : String(error)
            toast.dismiss('incassolink')
            toast.error(_errMsg || 'Errore')
        }
    }

    // @ts-ignore
    const handleCreatePreauth = async (cauzione: Cauzione) => {
        try {
            const response = await authFetch('/.netlify/functions/nexi-create-preauth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    cauzioneId: cauzione.id,
                    amount: cauzione.importo,
                    customerEmail: cauzione.cliente_email,
                    customerName: cauzione.cliente_nome,
                    description: `Cauzione ${cauzione.veicolo_modello} - ${cauzione.cliente_nome}`,
                    expirationHours: 1
                })
            })

            const result = await response.json()

            if (!response.ok) {
                throw new Error(result.error || 'Errore creazione preautorizzazione')
            }

            if (result.paymentUrl) {
                // Copy to clipboard
                try {
                    await navigator.clipboard.writeText(result.paymentUrl)
                } catch { /* ignore */ }

                // Send via WhatsApp with full branded message
                const phone = cauzione.cliente_telefono
                if (phone) {
                    const contractRef = (cauzione.riferimento_contratto_id || '').substring(0, 8).toUpperCase() || 'N/A'
                    const sendRes = await fetch('/.netlify/functions/send-whatsapp-notification', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            customPhone: phone,
                            // BUG FIX 2026-05-13: era 'pro_richiesta_cauzione' hardcoded.
                            templateKey: 'deposit_request_customer',
                            booking: { service_type: 'rental' },
                            templateVars: (() => {
                                const customerName = cauzione.cliente_nome || 'Cliente'
                                const amountStr = Number(cauzione.importo).toFixed(2)
                                return {
                                    '{customer_name}': customerName,
                                    '{nome}': customerName.split(' ')[0] || 'Cliente',
                                    '{amount}': amountStr,
                                    '{total}': amountStr,
                                    '{importo}': amountStr,
                                    '{link}': result.paymentUrl,
                                    '{payment_link}': result.paymentUrl,
                                    '{contract_ref}': contractRef,
                                    '{contratto}': contractRef,
                                    '{booking_ref}': contractRef,
                                    '{booking_id}': contractRef,
                                }
                            })(),
                            skipHeader: false,
                        })
                    })
                    const sendJson = await sendRes.json().catch(() => ({}))
                    if (sendJson?.skipped && sendJson?.reason === 'pro_template_unavailable') {
                        toast.error('Template mancante in Messaggi di Sistema Pro')
                    } else {
                        toast.success('Link cauzione inviato via WhatsApp!')
                    }
                } else {
                    toast.success('Link cauzione creato e copiato!')
                }
            }

            fetchCauzioni()
        } catch (error: unknown) {
          const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error creating preauth:', error)
            toast.error(`Errore: ${_errMsg}`)
        }
    }

    // 2026-08-18 (richiesta direzione): fino a oggi questa funzione esisteva ma
    // NESSUN bottone la chiamava (era tenuta viva da un @ts-ignore). Sbloccare
    // una pre-autorizzazione si poteva fare solo dalla tab Nexi, cercando
    // l'operazione a mano. Ora c'e' il bottone "SBLOCCA" sulla riga della
    // cauzione.
    const handleMarkSbloccataPreauth = async (cauzione: Cauzione, opts?: { skipConfirm?: boolean }) => {
        // Sbloccare libera i fondi sulla carta del cliente: la garanzia sparisce
        // e non si "ri-blocca" — serve una nuova pre-autorizzazione. Quindi si
        // conferma prima.
        const importoFmt = Number(cauzione.importo || 0).toFixed(2)
        if (!opts?.skipConfirm && !confirm(
            `Sbloccare la pre-autorizzazione di EUR ${importoFmt} di ${cauzione.cliente_nome || 'questo cliente'}?\n\n` +
            'I fondi tornano subito disponibili sulla carta e la garanzia non c\'e\' piu\'. ' +
            'Per riaverla serve una NUOVA pre-autorizzazione.'
        )) return

        // OTP direzionale. Se il codice e' disattivato in Gestione OTP,
        // requestOverride approva da solo e si prosegue al prossimo giro.
        if (!override.hasOverride('cauzione_sblocca_preauth')) {
            pendingSbloccoRef.current = cauzione
            override.requestOverride(
                'cauzione_sblocca_preauth',
                `Sblocco della pre-autorizzazione di EUR ${importoFmt} intestata a ${cauzione.cliente_nome || 'cliente'}: i fondi tornano disponibili sulla carta e la garanzia decade.`,
                `cauzione_sblocco_${cauzione.id}`,
            )
            return
        }

        // 19/12/2026: fondo cauzione (la parte che serve al noleggio successivo resta).
        const fondo = await trattieniFondoPrimaDiRestituire(cauzione, true)
        if (!fondo.ok) return

        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const nexiTransactionId = (cauzione as any).nexi_transaction_id

            if (nexiTransactionId) {
                const response = await authFetch('/.netlify/functions/nexi-void-preauth', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        cauzioneId: cauzione.id,
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        operationId: (cauzione as any).nexi_operation_id || nexiTransactionId,
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        orderId: (cauzione as any).nexi_order_id,
                        // 19/12/2026: fondo cauzione, si sblocca solo la parte da restituire.
                        parziale: fondo.nuovaId
                            ? { sblocca: Math.round((Number(cauzione.importo || 0) - Number(cauzione.fondo_trattieni || 0)) * 100) / 100, totale: Number(cauzione.importo || 0) }
                            : undefined,
                    })
                })

                const result = await response.json()

                if (!response.ok) {
                    throw new Error(result.error || 'Errore Nexi')
                }

                toast.success(result.message || 'Preautorizzazione sbloccata con successo')
            } else {
                const { error } = await supabase.rpc('mark_cauzione_sbloccata', {
                    cauzione_id: cauzione.id,
                    release_note: 'Preautorizzazione sbloccata manualmente'
                })

                if (error) throw error
                toast.success('Cauzione marcata come sbloccata')
            }

            await ricalcolaNoleggiScoperti(fondo.ricalcola)
            fetchCauzioni()
        } catch (error: unknown) {
          const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error marking sbloccata:', error)
            toast.error(`Errore: ${_errMsg}`)
            await annullaTrattenuta(cauzione, fondo.nuovaId)
            fetchCauzioni()
        }
    }

    // Ripresa dopo l'approvazione OTP: si riparte da dove si era interrotto,
    // senza richiedere di nuovo la conferma gia' data.
    useEffect(() => {
        const pending = pendingSbloccoRef.current
        if (pending && override.overrideCodes.has('cauzione_sblocca_preauth')) {
            pendingSbloccoRef.current = null
            handleMarkSbloccataPreauth(pending, { skipConfirm: true })
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [override.overrideCodes])

    // Capture full preauth amount
    // @ts-ignore
    const handleIncassaFull = async (cauzione: Cauzione) => {
        const amount = Number(cauzione.importo)
        try {
            toast.loading(`Incasso €${amount.toFixed(2)} in corso...`, { id: 'capture' })
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const nexiTransactionId = (cauzione as any).nexi_transaction_id
            if (nexiTransactionId) {
                const response = await fetch('/.netlify/functions/nexi-capture-preauth', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        cauzioneId: cauzione.id,
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        operationId: (cauzione as any).nexi_operation_id || nexiTransactionId,
                        amount: amount,
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        orderId: (cauzione as any).nexi_order_id
                    })
                })
                const result = await response.json()
                toast.dismiss('capture')
                if (!response.ok) throw new Error(result.error || 'Errore Nexi')
                toast.success(`Incassato €${amount.toFixed(2)} con successo!`)
            } else {
                toast.dismiss('capture')
                // No Nexi transaction — mark manually
                await supabase.from('cauzioni').update({
                    stato: 'Incassata',
                    data_incasso: new Date().toISOString(),
                    note: `Incassato €${amount.toFixed(2)} manualmente`,
                    updated_at: new Date().toISOString()
                }).eq('id', cauzione.id)
                toast.success(`Incassato €${amount.toFixed(2)} (manuale)`)
            }
            fireCauzioneEvent(cauzione.id, 'on_cauzione_collected')
            fetchCauzioni()
        } catch (error: unknown) {
            toast.dismiss('capture')
            const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error capturing:', error)
            toast.error(`Errore: ${_errMsg}`)
        }
    }

    // Capture partial preauth amount (with prompt)
    // @ts-ignore
    const handleIncassa = async (cauzione: Cauzione) => {
        const importo = prompt(`Importo da incassare (max €${cauzione.importo}):`, String(cauzione.importo))
        if (importo === null) return

        const amount = parseFloat(importo)
        if (isNaN(amount) || amount <= 0 || amount > cauzione.importo) {
            toast.error('Importo non valido')
            return
        }

        // 19/12/2026: fondo cauzione (la parte che serve al noleggio successivo resta).
        const fondo = await trattieniFondoPrimaDiRestituire(cauzione, true)
        if (!fondo.ok) return

        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const nexiTransactionId = (cauzione as any).nexi_transaction_id

            if (nexiTransactionId) {
                const response = await authFetch('/.netlify/functions/nexi-capture-preauth', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        cauzioneId: cauzione.id,
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        operationId: (cauzione as any).nexi_operation_id || nexiTransactionId,
                        amount: amount,
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        orderId: (cauzione as any).nexi_order_id
                    })
                })

                const result = await response.json()

                if (!response.ok) {
                    throw new Error(result.error || 'Errore Nexi')
                }

                toast.success(result.message || `Incassato €${amount.toFixed(2)} con successo`)
            } else {
                const { error } = await supabase
                    .from('cauzioni')
                    .update({
                        stato: 'Incassata',
                        data_incasso: new Date().toISOString(),
                        note: `Incassato €${amount.toFixed(2)} manualmente`,
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', cauzione.id)

                if (error) throw error
                toast.success(`Incassato €${amount.toFixed(2)} (registrato manualmente)`)
            }

            // Distingui partial vs full capture: se l'admin incassa MENO
            // dell'importo totale della cauzione, fire on_cauzione_partial_capture
            // (cosi' template diversi possono partire). Sempre fire anche
            // on_cauzione_collected per retro-compatibilita'.
            const isPartial = amount > 0 && amount < cauzione.importo
            if (isPartial) {
                fireCauzioneEvent(cauzione.id, 'on_cauzione_partial_capture')
            }
            fireCauzioneEvent(cauzione.id, 'on_cauzione_collected')
            fetchCauzioni()
        } catch (error: unknown) {
          const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error capturing payment:', error)
            toast.error(`Errore: ${_errMsg}`)
        }
    }

    const handleSegnaIncassata = async (cauzione: Cauzione) => {
        try {
            const { error } = await supabase
                .from('cauzioni')
                .update({
                    data_incasso: new Date().toISOString(),
                    updated_at: new Date().toISOString()
                })
                .eq('id', cauzione.id)

            if (error) throw error
            toast.success('Cauzione segnata come incassata')
            // Il messaggio al cliente parte una volta sola: se un template e'
            // gia' partito col trigger "Cauzione incassata", non si rimanda
            // per evento.
            fireCauzioneEvent(cauzione.id, 'on_cauzione_collected').then(sent => {
                if (!sent) sendCauzioneIncassataMessage(cauzione)
            })
            sendIbanRequest(cauzione) // chiedi l'IBAN per il rimborso alla riconsegna
            fetchCauzioni()
        } catch (error: unknown) {
          const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error marking incassata:', error)
            toast.error(`Errore: ${_errMsg}`)
        }
    }

    const handleSegnaDaIncassare = async (cauzione: Cauzione) => {
        try {
            const { error } = await supabase
                .from('cauzioni')
                .update({
                    data_incasso: null,
                    updated_at: new Date().toISOString()
                })
                .eq('id', cauzione.id)

            if (error) throw error
            toast.success('Cauzione riportata a Da incassare')
            fetchCauzioni()
        } catch (error: unknown) {
          const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error marking da incassare:', error)
            toast.error(`Errore: ${_errMsg}`)
        }
    }

    const handleCassa = (cauzione: Cauzione) => {
        setCassaCauzione(cauzione)
    }

    /**
     * BLOCCA: la cauzione resta ferma presso DR7 senza essere incassata e senza
     * movimento di cassa. Caso reale: il cliente lascia la cauzione per un
     * noleggio successivo invece di farsela restituire. Lo stato 'Bloccata' e'
     * terminale per la scadenza (trigger auto_update_cauzione_status), quindi
     * sparisce da "Da Restituire Oggi", dal promemoria staff e dai messaggi di
     * scadenza al cliente — che e' esattamente lo scopo.
     * NB: `data_incasso` NON viene toccato. E' quello a distinguere una cauzione
     * bloccata (soldi mai presi) da una messa in cassa (incassata davvero).
     */
    const handleBlocca = async (cauzione: Cauzione) => {
        const importoFmt = Number(cauzione.importo).toLocaleString('it-IT', { minimumFractionDigits: 2 })
        const conferma = confirm(
            `Bloccare la cauzione di EUR ${importoFmt} di ${cauzione.cliente_nome || 'questo cliente'}?\n\n` +
            'La cauzione resta trattenuta: NON viene incassata e NON entra in cassa.\n' +
            'Sparisce dai promemoria "da restituire" finche\' non la sblocchi.'
        )
        if (!conferma) return

        const motivo = (prompt('Motivo del blocco (facoltativo)', 'Cauzione mantenuta per un noleggio successivo') || '').trim()
        try {
            const { error } = await supabase
                .from('cauzioni')
                .update({
                    stato: 'Bloccata',
                    note: motivo ? `Cauzione bloccata: ${motivo}` : 'Cauzione bloccata: trattenuta senza incasso',
                    updated_at: new Date().toISOString(),
                })
                .eq('id', cauzione.id)
            if (error) throw error
            logAdminAction('blocca_cauzione', 'cauzione', cauzione.id, {
                customer: cauzione.cliente_nome,
                importo: Number(cauzione.importo).toFixed(2),
                motivo: motivo || undefined,
            })
            toast.success('Cauzione bloccata: nessun incasso, nessun promemoria')
            fetchCauzioni()
        } catch (error: unknown) {
            const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error blocking cauzione:', error)
            toast.error(`Errore: ${_errMsg}`)
        }
    }

    /** Annulla il blocco: la cauzione torna in gioco e il termine riparte. */
    const handleSbloccaBlocco = async (cauzione: Cauzione) => {
        if (!confirm(`Togliere il blocco alla cauzione di ${cauzione.cliente_nome || 'questo cliente'}?\n\nTorna fra le cauzioni da gestire e riprende i promemoria di restituzione.`)) return
        try {
            const { error } = await supabase
                .from('cauzioni')
                .update({
                    stato: 'Attiva',
                    note: 'Blocco rimosso',
                    updated_at: new Date().toISOString(),
                })
                .eq('id', cauzione.id)
            if (error) throw error
            logAdminAction('sblocca_cauzione', 'cauzione', cauzione.id, {
                customer: cauzione.cliente_nome,
                importo: Number(cauzione.importo).toFixed(2),
            })
            toast.success('Blocco rimosso')
            fetchCauzioni()
        } catch (error: unknown) {
            const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error unblocking cauzione:', error)
            toast.error(`Errore: ${_errMsg}`)
        }
    }

    const handleRevertStato = async (cauzione: Cauzione, newStato: string) => {
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const updateData: any = {
                stato: newStato,
                updated_at: new Date().toISOString()
            }
            // Clear date fields when reverting
            if (newStato === 'Attiva' || newStato === 'In scadenza') {
                updateData.data_restituzione = null
                updateData.data_sblocco = null
                updateData.data_incasso = null
                updateData.note = `Ripristinata da ${cauzione.stato}`
            }

            const { error } = await supabase
                .from('cauzioni')
                .update(updateData)
                .eq('id', cauzione.id)

            if (error) throw error
            toast.success(`Cauzione ripristinata a "${newStato}"`)
            fetchCauzioni()
        } catch (error: unknown) {
          const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error reverting cauzione:', error)
            toast.error(`Errore: ${_errMsg}`)
        }
    }

    const handleEdit = (cauzione: Cauzione) => {
        setSelectedCauzione(cauzione)
        setShowModal(true)
    }

    const handleCloseModal = () => {
        setShowModal(false)
        setSelectedCauzione(null)
    }

    const handleSaveSuccess = () => {
        handleCloseModal()
        fetchCauzioni()
    }

    const getStatoBadgeClass = (cauzione: Cauzione) => {
        if (cauzione.stato === 'Bloccata') return 'bg-orange-600 text-white'
        if (cauzione.stato === 'Incassata') return 'bg-purple-600 text-white'
        // 2026-07-18: pre-autorizzazione completata = fondi BLOCCATI (data_incasso
        // resta null). Va mostrata "Pre-autorizzata" PRIMA di "Da incassare".
        if (cauzione.nexi_transaction_id && cauzione.metodo === 'preautorizzazione') return 'bg-blue-600 text-white' // Pre-autorizzata
        if (!cauzione.data_incasso) return 'bg-yellow-600 text-black' // Da incassare
        if (cauzione.is_overdue) return 'bg-red-600 text-white'
        if (cauzione.stato === 'In scadenza') return 'bg-yellow-600 text-black'
        return 'bg-green-600 text-white' // Attiva
    }

    const getStatoLabel = (cauzione: Cauzione) => {
        if (cauzione.stato === 'Bloccata') return 'Bloccata'
        if (cauzione.stato === 'Incassata') return 'Incassata'
        // Pre-autorizzata quando la pre-auth e' completata (metodo preautorizzazione
        // + nexi_transaction_id). Deve vincere su "Da incassare": i fondi sono
        // bloccati, non incassati, quindi data_incasso e' ancora null.
        if (cauzione.nexi_transaction_id && cauzione.metodo === 'preautorizzazione') return 'Pre-autorizzata'
        if (!cauzione.data_incasso) return 'Da incassare'
        if (cauzione.is_overdue) return 'Scaduta'
        if (cauzione.stato === 'In scadenza') return 'In scadenza'
        return 'Attiva'
    }

    const getStoricoStatoBadge = (stato: string) => {
        switch (stato) {
            case 'Restituita': return 'bg-green-600 text-white'
            case 'Sbloccata': return 'bg-blue-600 text-white'
            case 'Bloccata': return 'bg-orange-600 text-white'
            case 'Danno': return 'bg-red-600 text-white'
            default: return 'bg-gray-600 text-white'
        }
    }

    // --- Shared table row renderer ---
    // Mobile-friendly card alternative: same data as the table row, stacked
    // vertically for phones (<sm). Action buttons are min-h-[44px] for touch.
    // FASE 8: colore riga per stato scadenza — nero scaduta non gestita · rosso
    // oggi · giallo entro 3gg · verde restituita/non dovuta.
    const scadenzaBorder = (c: Cauzione): string => {
        if (isTerminaleRestituzione(c)) return 'border-l-4 border-l-emerald-500'
        if (c.is_overdue) return 'border-l-4 border-l-zinc-900 dark:border-l-white'
        if (c.days_until_deadline === 0) return 'border-l-4 border-l-red-500'
        if (c.days_until_deadline > 0 && c.days_until_deadline <= 3) return 'border-l-4 border-l-yellow-500'
        return ''
    }
    const renderCard = (cauzione: Cauzione, actions: React.ReactNode) => (
        <div
            key={`card-${cauzione.id}`}
            className={`border border-theme-border rounded-2xl bg-theme-bg-secondary p-3 ${scadenzaBorder(cauzione)}`}
        >
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="text-sm font-semibold text-theme-text-primary truncate">{cauzione.cliente_nome}</div>
                    <div className="text-xs text-theme-text-secondary truncate">{cauzione.veicolo_modello} · {cauzione.veicolo_targa}</div>
                    {righeRiuso(cauzione)}
                </div>
                <span className={`shrink-0 px-2.5 py-1 rounded-full text-[10px] font-semibold uppercase ${getStatoBadgeClass(cauzione)}`}>
                    {getStatoLabel(cauzione)}
                </span>
            </div>
            <div className="grid grid-cols-2 gap-2 mt-2 text-[11px]">
                <div>
                    <div className="text-theme-text-muted uppercase tracking-wider">Restituzione</div>
                    <div className="text-theme-text-primary">{new Date(cauzione.data_restituzione_veicolo + 'T00:00:00').toLocaleDateString('it-IT')}</div>
                </div>
                <div>
                    <div className="text-theme-text-muted uppercase tracking-wider">Scadenza</div>
                    <div className="text-theme-text-primary">
                        {new Date(cauzione.scadenza_cauzione + 'T00:00:00').toLocaleDateString('it-IT')}
                        {cauzione.days_until_deadline !== null && (
                            <span className="ml-1 text-[10px] text-theme-text-secondary">
                                ({cauzione.days_until_deadline > 0
                                    ? `${cauzione.days_until_deadline}g`
                                    : cauzione.days_until_deadline === 0
                                        ? 'oggi'
                                        : `${Math.abs(cauzione.days_until_deadline)}g fa`})
                            </span>
                        )}
                    </div>
                </div>
                <div>
                    <div className="text-theme-text-muted uppercase tracking-wider">Importo</div>
                    <div className="text-theme-text-primary font-semibold">€{Number(cauzione.importo).toFixed(2)}</div>
                </div>
                <div>
                    <div className="text-theme-text-muted uppercase tracking-wider">Metodo</div>
                    <div className="text-theme-text-primary capitalize">{cauzione.metodo}</div>
                </div>
                {cauzione.metodo === 'bonifico' && (
                    <div className="col-span-2">
                        <div className="text-theme-text-muted uppercase tracking-wider">IBAN restituzione</div>
                        <div className="text-theme-text-primary font-mono truncate">{cauzione.iban ? maskIban(cauzione.iban) : '—'}</div>
                    </div>
                )}
            </div>
            {/* FASE 8: badge "Manca IBAN" per cauzioni da restituire senza IBAN valido a ridosso della scadenza. */}
            {isIbanMancante(cauzione) && cauzione.days_until_deadline <= 7 && (
                <div className="mt-2 text-[11px] px-2 py-1 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-500">
                    Manca l'IBAN per la restituzione — inseriscilo prima della scadenza del {new Date(cauzione.scadenza_cauzione + 'T00:00:00').toLocaleDateString('it-IT')}
                </div>
            )}
            <div className="flex gap-2 flex-wrap mt-3 [&_button]:flex-1 [&_button]:min-h-[40px]">
                {actions}
            </div>
        </div>
    )

    // (legacy renderRow + tableHeader removed — replaced by the inline rich
    // grid rows in the Cauzioni Attive section below)

    if (loading) {
        return (
            <ScheletroPagina card={4} righe={8} colonne={6} />
        )
    }

    return (
        <div className="p-6 space-y-4 lg:space-y-6">
            {/* Hero Header */}
            <div className="relative overflow-hidden bg-gradient-to-br from-theme-bg-secondary via-theme-bg-secondary to-theme-bg-tertiary rounded-2xl border border-theme-border p-5 lg:p-6">
                <div className="absolute -top-12 -right-12 w-56 h-56 bg-dr7-gold/10 rounded-full blur-3xl pointer-events-none"/>
                <div className="absolute -bottom-12 -left-12 w-56 h-56 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none"/>
                <div className="relative flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div className="flex items-start gap-3">
                        <div className="w-11 h-11 rounded-xl bg-dr7-gold/10 border border-dr7-gold/30 grid place-items-center flex-shrink-0">
                            <svg className="w-5 h-5 text-dr7-gold" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
                            </svg>
                        </div>
                        <div>
                            <h2 className="text-xl lg:text-2xl font-bold text-theme-text-primary leading-tight">Cauzioni Amministrazione</h2>
                            <p className="text-xs lg:text-sm text-theme-text-muted mt-0.5">Gestisci tutte le cauzioni, i pagamenti e lo stato</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        <NumeriAmministrazione />
                        <button
                            onClick={() => setShowStorico(true)}
                            className="px-3 py-2 rounded-full bg-theme-bg-tertiary border border-theme-border hover:bg-theme-bg-hover text-theme-text-secondary text-xs font-medium flex items-center gap-1.5 transition-colors"
                            title="Storico"
                        >
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3"/><path strokeLinecap="round" strokeLinejoin="round" d="M3.05 11a9 9 0 1 1 .5 4m-.5-4v4h4"/></svg>
                            Storico
                        </button>
                        <button
                            onClick={() => setShowModal(true)}
                            className="px-4 py-2 bg-dr7-gold text-white font-semibold rounded-full hover:bg-[#0A8FA3] transition-colors text-sm shadow-lg shadow-dr7-gold/20"
                        >
                            + Nuova Cauzione
                        </button>
                    </div>
                </div>
            </div>

            {/* 6 KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-7 gap-3">
                <CauzioneKpi label="Cauzioni Incassate" count={stats.incassate} amount={stats.totale_incassate} ring="#10B981"/>
                <CauzioneKpi label="Da Incassare" count={stats.da_incassare} amount={stats.totale_da_incassare} ring="#F59E0B"/>
                <CauzioneKpi label="In Cassa" count={stats.in_cassa} amount={stats.totale_in_cassa} ring="#EF4444"/>
                <CauzioneKpi label="Bloccate" count={stats.bloccate} amount={stats.totale_bloccate} ring="#F97316"/>
                <CauzioneKpi label="Totale Attive" count={stats.totale_attive} amount={stats.totale_attive_amount} ring="#A855F7"/>
                <CauzioneKpi label="Scadute" count={stats.scadute} amount={stats.totale_scadute_amount} ring="#DC2626" urgent={stats.scadute > 0}/>
                <CauzioneKpi label="A Rischio" count={stats.a_rischio} amount={stats.totale_rischio_amount} ring="#EAB308" urgent={stats.a_rischio > 0}/>
            </div>

            {/* === Filtri rapidi (FASE 8) === */}
            <div className="flex flex-wrap items-center gap-2">
                {([
                    { k: 'all' as const, l: 'Tutte', n: null, cls: 'text-theme-text-secondary' },
                    { k: 'oggi' as const, l: 'In scadenza oggi', n: oggiCount, cls: 'text-red-400' },
                    { k: 'scadute' as const, l: 'Scadute non restituite', n: scaduteCount, cls: 'text-zinc-300' },
                    { k: 'iban_mancante' as const, l: 'IBAN mancante', n: ibanMancanteCount, cls: 'text-amber-400' },
                ]).map(f => (
                    <button
                        key={f.k}
                        onClick={() => setQuickFilter(f.k)}
                        className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${quickFilter === f.k ? 'bg-dr7-gold/15 border-dr7-gold/50 text-dr7-gold' : `bg-theme-bg-tertiary border-theme-border ${f.cls}`}`}
                    >
                        {f.l}{f.n != null ? ` (${f.n})` : ''}
                    </button>
                ))}
            </div>

            {/* === DA RESTITUIRE OGGI — riepilogo bonifici manuali (Valerio/Ilenia) === */}
            <DaRestituireOggi cauzioni={cauzioni} onRestituita={handleMarkRestituita} />

            {/* 2-column layout: main (8) + right sidebar (4) */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-8 space-y-4">

            {/* Filters */}
            <div className="bg-theme-bg-tertiary border border-theme-border rounded-3xl p-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <BarraRicerca
                        variante="compatta"
                        value={searchTerm}
                        onChange={setSearchTerm}
                        placeholder="Cerca cliente, telefono, email, targa..."
                    />
                    <select
                        value={filterMetodo}
                        onChange={(e) => setFilterMetodo(e.target.value)}
                        className="px-4 py-2 bg-theme-bg-primary border border-theme-border rounded-full text-theme-text-primary focus:outline-none focus:border-dr7-gold transition-colors"
                    >
                        <option value="all">Tutti i metodi</option>
                        <option value="bonifico">Bonifico</option>
                        <option value="carta">Carta</option>
                    </select>
                </div>
                {/* 2026-06-01: filtro periodo Da/A su created_at */}
                <div className="mt-3">
                    <DateRangeFilter value={dateRange} onChange={setDateRange} />
                </div>
            </div>

            {/* === Cauzioni Attive — unified table with status badge column === */}
            {(() => {
                const allActive = applySearch(
                    cauzioni.filter(c => c.stato !== 'Restituita' && c.stato !== 'Sbloccata' && c.stato !== 'Danno')
                ).sort((a, b) => {
                    const priorityA = a.is_overdue ? 0 : a.stato === 'In scadenza' ? 1 : 2
                    const priorityB = b.is_overdue ? 0 : b.stato === 'In scadenza' ? 1 : 2
                    if (priorityA !== priorityB) return priorityA - priorityB
                    return a.days_until_deadline - b.days_until_deadline
                })

                // State-aware actions: only show what makes sense for each cauzione.
                const rowActions = (c: Cauzione) => {
                    const isIncassata = !!c.data_incasso
                    // In cassa = bloccata E incassata. Una cauzione bloccata
                    // senza incasso e' solo trattenuta: i soldi non sono entrati.
                    const isBloccata = c.stato === 'Bloccata'
                    const isInCassa = isBloccata && isIncassata
                    const isTrattenuta = isBloccata && !isIncassata
                    return (
                        <>
                            <button onClick={() => handleEdit(c)} className="px-3 py-1.5 bg-blue-600 text-white text-[11px] rounded-full hover:bg-blue-700 transition-colors">Modifica</button>
                            {!isIncassata && (
                                <button onClick={() => handleSegnaIncassata(c)} className="px-3 py-1.5 bg-dr7-gold text-white text-[11px] rounded-full hover:bg-[#0A8FA3] transition-colors font-semibold">INCASSA</button>
                            )}
                            {!isIncassata && (
                                <button onClick={() => handleSendPayLink(c)} className="px-3 py-1.5 bg-blue-500 text-white text-[11px] rounded-full hover:bg-blue-600 transition-colors font-semibold" title="Link che BLOCCA la cauzione sulla carta (pre-autorizzazione, non addebita)">LINK PRE-AUTH</button>
                            )}
                            {!isIncassata && (
                                <button onClick={() => handleSendIncassoLink(c)} className="px-3 py-1.5 bg-dr7-gold text-white text-[11px] rounded-full hover:bg-dr7-gold/80 transition-colors font-semibold" title="Link che ADDEBITA la cauzione (incasso reale, i soldi vengono presi)">LINK INCASSO</button>
                            )}
                            {isIncassata && !isInCassa && (
                                <button onClick={() => handleSegnaDaIncassare(c)} className="px-3 py-1.5 bg-amber-600 text-white text-[11px] rounded-full hover:bg-amber-700 transition-colors">DA INCASSARE</button>
                            )}
                            {isIncassata && !isInCassa && (
                                <button onClick={() => handleCassa(c)} className="px-3 py-1.5 bg-red-600 text-white text-[11px] rounded-full hover:bg-red-700 transition-colors">CASSA</button>
                            )}
                            {/* Sblocco pre-autorizzazione: compare solo se la
                                cauzione e' davvero bloccata su una carta (c'e'
                                l'operazione Nexi) e non e' gia' stata incassata —
                                su un incasso non c'e' piu' niente da rilasciare. */}
                            {!isIncassata && !!c.nexi_transaction_id && (
                                <button
                                    onClick={() => handleMarkSbloccataPreauth(c)}
                                    title="Rilascia la pre-autorizzazione: i fondi tornano disponibili sulla carta del cliente. Non addebita nulla."
                                    className="px-3 py-1.5 bg-indigo-600 text-white text-[11px] rounded-full hover:bg-indigo-700 transition-colors font-semibold"
                                >
                                    SBLOCCA PRE-AUTH
                                </button>
                            )}
                            {/* BLOCCA: la tengo ferma senza incassarla e senza
                                cassa (es. il cliente la lascia per il noleggio
                                successivo). Toglie i promemoria di restituzione. */}
                            {/* Solo se NON e' gia' incassata: su una cauzione
                                incassata il bottone giusto e' CASSA, che registra
                                l'importo davvero entrato. */}
                            {!isBloccata && !isIncassata && (
                                <button
                                    onClick={() => handleBlocca(c)}
                                    title="Trattieni la cauzione senza incassarla: niente cassa, niente promemoria di restituzione."
                                    className="px-3 py-1.5 bg-orange-600 text-white text-[11px] rounded-full hover:bg-orange-700 transition-colors font-semibold"
                                >
                                    BLOCCA
                                </button>
                            )}
                            {isTrattenuta && (
                                <button
                                    onClick={() => handleSbloccaBlocco(c)}
                                    title="Togli il blocco: la cauzione torna da gestire e riprende i promemoria."
                                    className="px-3 py-1.5 bg-slate-600 text-white text-[11px] rounded-full hover:bg-slate-700 transition-colors"
                                >
                                    TOGLI BLOCCO
                                </button>
                            )}
                            <button onClick={() => handleMarkRestituita(c)} className="px-3 py-1.5 bg-green-600 text-white text-[11px] rounded-full hover:bg-green-700 transition-colors">RESTITUITA</button>
                        </>
                    )
                }

                return (
                    <div>
                        <div className="flex items-center justify-between mb-3">
                            <h3 className="text-base font-bold text-theme-text-primary flex items-center gap-2">
                                Cauzioni Attive
                                <span className="text-xs font-normal text-theme-text-muted">({allActive.length})</span>
                            </h3>
                        </div>
                        {allActive.length === 0 ? (
                            <div className="border border-theme-border rounded-2xl px-4 py-6 text-center text-theme-text-secondary">
                                Nessuna cauzione attiva
                            </div>
                        ) : (
                            <>
                                {/* Mobile cards */}
                                <div className="sm:hidden space-y-3">
                                    {allActive.map(c => renderCard(c, rowActions(c)))}
                                </div>
                                {/* Desktop table — rich rows with avatar, icons, rischio dot */}
                                <div className="hidden sm:block border border-theme-border rounded-2xl overflow-hidden bg-theme-bg-secondary/40">
                                    {/* Header */}
                                    <div className="grid grid-cols-[2fr_1.8fr_1.1fr_1.1fr_1fr_1.2fr_0.9fr_60px] gap-2 px-4 py-3 border-b border-theme-border text-[10px] font-bold uppercase tracking-[0.14em] text-theme-text-muted">
                                        <span>Cliente</span>
                                        <span>Veicolo</span>
                                        <span className="text-right">Importo</span>
                                        <span>Metodo</span>
                                        <span>Stato</span>
                                        <span>Scadenza</span>
                                        <span>Rischio</span>
                                        <span className="text-right">Azioni</span>
                                    </div>
                                    {/* Rows */}
                                    <div className="divide-y divide-theme-border/40">
                                        {allActive.map(c => {
                                            const name = c.cliente_nome || '—'
                                            const initials = name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0] || '').join('').toUpperCase() || '?'
                                            let hash = 0
                                            for (let i = 0; i < (c.id || '').length; i++) hash = (hash * 31 + c.id.charCodeAt(i)) | 0
                                            const palettes = [
                                                'bg-rose-500/20 text-rose-300 ring-rose-500/40',
                                                'bg-amber-500/20 text-amber-300 ring-amber-500/40',
                                                'bg-blue-500/20 text-blue-300 ring-blue-500/40',
                                                'bg-emerald-500/20 text-emerald-300 ring-emerald-500/40',
                                                'bg-purple-500/20 text-purple-300 ring-purple-500/40',
                                                'bg-cyan-500/20 text-cyan-300 ring-cyan-500/40',
                                            ]
                                            const avatarCls = palettes[Math.abs(hash) % palettes.length]

                                            // Rischio: ALTO if overdue or <=3gg; MEDIO 4-10gg; BASSO >10gg
                                            const days = c.days_until_deadline
                                            const isHigh = c.is_overdue || days <= 3
                                            const isMed = !isHigh && days <= 10
                                            const rischio = isHigh
                                                ? { label: 'ALTO', dot: 'bg-rose-500', text: 'text-rose-400' }
                                                : isMed
                                                    ? { label: 'MEDIO', dot: 'bg-amber-500', text: 'text-amber-400' }
                                                    : { label: 'BASSO', dot: 'bg-emerald-500', text: 'text-emerald-400' }

                                            const metodoIcon = c.metodo === 'carta'
                                                ? <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M3 10h18M3 7h18a1 1 0 011 1v9a1 1 0 01-1 1H3a1 1 0 01-1-1V8a1 1 0 011-1z"/>
                                                : c.metodo === 'preautorizzazione'
                                                    ? <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/>
                                                    : <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M3 21h18M3 10h18M5 6l7-3 7 3M4 10v11m16-11v11M8 14v3m4-3v3m4-3v3"/>

                                            return (
                                                <div key={c.id} className={`grid grid-cols-[2fr_1.8fr_1.1fr_1.1fr_1fr_1.2fr_0.9fr_60px] gap-2 px-4 py-3 items-center hover:bg-theme-bg-tertiary/30 transition-colors ${c.is_overdue ? 'border-l-2 border-l-rose-500' : ''}`}>
                                                    {/* Cliente */}
                                                    <div className="flex items-center gap-2.5 min-w-0">
                                                        <div className={`grid w-9 h-9 place-items-center rounded-full ring-1 text-[10px] font-bold shrink-0 ${avatarCls}`}>{initials}</div>
                                                        <div className="min-w-0">
                                                            <div className="text-[12px] font-semibold text-theme-text-primary truncate">{name}</div>
                                                            {c.cliente_email && <div className="text-[10px] text-theme-text-muted truncate">{c.cliente_email}</div>}
                                                            {c.cliente_telefono && <div className="text-[10px] font-mono text-theme-text-muted truncate">Tel: {c.cliente_telefono}</div>}
                                                        </div>
                                                    </div>
                                                    {/* Veicolo */}
                                                    <div className="flex items-center gap-2 min-w-0">
                                                        <svg className="w-3.5 h-3.5 text-cyan-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M3 13l1-3a4 4 0 014-3h8a4 4 0 014 3l1 3v5a1 1 0 01-1 1h-2a1 1 0 01-1-1v-1H7v1a1 1 0 01-1 1H4a1 1 0 01-1-1v-5z"/></svg>
                                                        <div className="min-w-0">
                                                            <div className="text-[12px] font-semibold text-theme-text-primary truncate">{c.veicolo_modello || '—'}</div>
                                                            {c.veicolo_targa && <div className="text-[10px] font-mono text-theme-text-muted truncate">Targa {c.veicolo_targa}</div>}
                                                            {righeRiuso(c)}
                                                        </div>
                                                    </div>
                                                    {/* Importo */}
                                                    <div className="text-right">
                                                        <div className="text-[13px] font-bold text-theme-text-primary tabular-nums">€ {Number(c.importo).toFixed(2)}</div>
                                                    </div>
                                                    {/* Metodo */}
                                                    <div className="flex items-center gap-1.5 min-w-0">
                                                        <svg className="w-3.5 h-3.5 text-theme-text-muted shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">{metodoIcon}</svg>
                                                        <span className="text-[11px] text-theme-text-secondary capitalize truncate">{c.metodo}</span>
                                                    </div>
                                                    {/* Stato */}
                                                    <div>
                                                        <span className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider ${getStatoBadgeClass(c)}`}>
                                                            {getStatoLabel(c)}
                                                        </span>
                                                    </div>
                                                    {/* Scadenza */}
                                                    <div className="min-w-0">
                                                        <div className="text-[11px] text-theme-text-primary tabular-nums">
                                                            {new Date(c.scadenza_cauzione + 'T00:00:00').toLocaleDateString('it-IT')}
                                                        </div>
                                                        {days !== null && (
                                                            <div className="text-[10px] text-theme-text-muted">
                                                                {days > 0 ? `${days} giorni` : days === 0 ? 'Oggi' : `${Math.abs(days)} gg fa`}
                                                            </div>
                                                        )}
                                                    </div>
                                                    {/* Rischio */}
                                                    <div className="flex items-center gap-1.5">
                                                        <span className={`relative flex h-2 w-2`}>
                                                            <span className={`absolute inline-flex h-full w-full rounded-full ${rischio.dot} opacity-50 ${isHigh ? 'animate-ping' : ''}`}/>
                                                            <span className={`relative inline-flex rounded-full h-2 w-2 ${rischio.dot}`}/>
                                                        </span>
                                                        <span className={`text-[10px] font-bold ${rischio.text}`}>{rischio.label}</span>
                                                    </div>
                                                    {/* Azioni — open expanded buttons in hover popover via summary/details */}
                                                    <div className="relative justify-self-end" onClick={(e) => e.stopPropagation()}>
                                                        <button
                                                            type="button"
                                                            ref={openActionsId === c.id ? actionsBtnRef : undefined}
                                                            onClick={() => setOpenActionsId(openActionsId === c.id ? null : c.id)}
                                                            aria-label="Azioni"
                                                            className="list-none cursor-pointer grid w-7 h-7 place-items-center rounded-md text-theme-text-muted hover:text-cyan-300 hover:bg-cyan-500/10 transition-colors"
                                                        >
                                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 5v.01M12 12v.01M12 19v.01"/></svg>
                                                        </button>
                                                        {openActionsId === c.id && createPortal(
                                                            <>
                                                                <div className="fixed inset-0" style={{ zIndex: 9998 }} onClick={() => setOpenActionsId(null)} />
                                                                <div
                                                                    ref={actionsMenuRef}
                                                                    style={{
                                                                        position: 'fixed',
                                                                        top: actionsCoords?.top ?? -9999,
                                                                        right: actionsCoords?.right ?? 0,
                                                                        maxHeight: actionsCoords?.maxHeight,
                                                                        maxWidth: actionsCoords?.maxWidth,
                                                                        // Finestra troppo bassa per tutte le voci in
                                                                        // fila: si allarga invece di farsi scorrere.
                                                                        width: (actionsCoords?.columns ?? 1) > 1 ? actionsCoords?.width : undefined,
                                                                        columnCount: (actionsCoords?.columns ?? 1) > 1 ? actionsCoords?.columns : undefined,
                                                                        columnGap: 0,
                                                                        columnRule: (actionsCoords?.columns ?? 1) > 1 ? '1px solid rgba(128,128,128,0.25)' : undefined,
                                                                        overflowY: 'auto',
                                                                        zIndex: 9999,
                                                                    }}
                                                                    className="w-44 rounded-lg bg-theme-bg-secondary ring-1 ring-theme-border shadow-xl py-1"
                                                                >
                                                                    <div className="flex flex-col gap-0 [&>button]:text-left [&>button]:px-3 [&>button]:py-2 [&>button]:text-[12px] [&>button]:font-semibold [&>button]:transition-colors">
                                                                        {rowActions(c)}
                                                                    </div>
                                                                </div>
                                                            </>,
                                                            document.body
                                                        )}
                                                    </div>
                                                </div>
                                            )
                                        })}
                                    </div>
                                    {/* Pagination footer */}
                                    <div className="flex items-center justify-between px-4 py-2.5 border-t border-theme-border text-[11px] text-theme-text-muted">
                                        <span>Mostra <strong className="text-theme-text-primary font-mono">{allActive.length}</strong> risultati</span>
                                        <span className="font-mono">1 — {allActive.length} di {allActive.length}</span>
                                    </div>
                                </div>
                            </>
                        )}
                    </div>
                )
            })()}

            {/* Hidden legacy lists referenced by linter — avoid TS6133 by using them */}
            <div className="hidden" aria-hidden="true" data-len={`${incassate.length}-${daIncassare.length}`}/>

            {/* === STORICO SLIDE-OVER PANEL === */}
            {showStorico && (
                <div className="fixed inset-0 z-50 flex justify-end">
                    <div className="absolute inset-0 bg-black/50" onClick={() => setShowStorico(false)} />
                    <div className="relative w-full max-w-3xl bg-theme-bg-primary shadow-xl overflow-y-auto animate-slide-in-right">
                        <div className="sticky top-0 bg-theme-bg-primary border-b border-theme-border p-4 flex justify-between items-center z-10">
                            <h3 className="text-xl font-bold text-theme-text-primary">Storico Cauzioni ({storicoCauzioni.length})</h3>
                            <button
                                onClick={() => setShowStorico(false)}
                                className="p-2 hover:bg-theme-bg-hover rounded-full transition-colors"
                            >
                                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 text-theme-text-secondary" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                </svg>
                            </button>
                        </div>
                        <div className="p-4 space-y-3">
                            {storicoCauzioni.length === 0 ? (
                                <p className="text-center text-theme-text-secondary py-8">Nessuna cauzione nello storico</p>
                            ) : (
                                storicoCauzioni.map((cauzione) => (
                                    <div key={cauzione.id} className="bg-theme-bg-tertiary border border-theme-border rounded-2xl p-4">
                                        <div className="flex justify-between items-start mb-2">
                                            <div>
                                                <div className="font-semibold text-theme-text-primary">{cauzione.cliente_nome}</div>
                                                <div className="text-sm text-theme-text-secondary">{cauzione.veicolo_modello} — {cauzione.veicolo_targa}</div>
                                                {righeRiuso(cauzione)}
                                            </div>
                                            <span className={`px-3 py-1 rounded-full text-xs font-semibold ${getStoricoStatoBadge(cauzione.stato)}`}>
                                                {cauzione.stato}
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-3 gap-2 text-sm mb-3">
                                            <div>
                                                <span className="text-theme-text-secondary">Importo: </span>
                                                <span className="font-semibold text-theme-text-primary">€{Number(cauzione.importo).toFixed(2)}</span>
                                            </div>
                                            <div>
                                                <span className="text-theme-text-secondary">Metodo: </span>
                                                <span className="text-theme-text-primary capitalize">{cauzione.metodo}</span>
                                            </div>
                                            <div>
                                                <span className="text-theme-text-secondary">Data: </span>
                                                <span className="text-theme-text-primary">{new Date(cauzione.updated_at).toLocaleDateString('it-IT')}</span>
                                            </div>
                                        </div>
                                        {cauzione.note && (
                                            <div className="text-sm text-theme-text-secondary mb-3">
                                                <span className="font-medium">Note:</span> {cauzione.note}
                                            </div>
                                        )}
                                        <div className="flex gap-2 flex-wrap">
                                            <button
                                                onClick={() => { setShowStorico(false); handleEdit(cauzione) }}
                                                className="px-3 py-2 bg-blue-600 text-white text-xs rounded-full hover:bg-blue-700 transition-colors"
                                            >
                                                Modifica
                                            </button>
                                            <button
                                                onClick={() => handleRevertStato(cauzione, 'Attiva')}
                                                className="px-3 py-2 bg-green-600 text-white text-xs rounded-full hover:bg-green-700 transition-colors"
                                            >
                                                RIPRISTINA
                                            </button>
                                            {cauzione.stato === 'Danno' && (
                                                <button
                                                    onClick={() => handleRevertStato(cauzione, 'Incassata')}
                                                    className="px-3 py-2 bg-dr7-gold text-white text-xs rounded-full hover:bg-[#0A8FA3] transition-colors font-semibold"
                                                >
                                                    INCASSATA
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Bottom row: Andamento 6 mesi + Top Clienti + Analisi donut */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {/* Andamento ultimi 6 mesi */}
                <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-4">
                    <div className="flex items-center justify-between mb-3">
                        <h3 className="text-sm font-bold text-theme-text-primary uppercase tracking-wider">Andamento cauzioni</h3>
                        <span className="text-[10px] text-theme-text-muted">ultimi 6 mesi</span>
                    </div>
                    <CauzioniMonthlyBars data={stats.byMonth}/>
                </div>

                {/* Top Clienti */}
                <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-4">
                    <div className="flex items-center justify-between mb-3">
                        <h3 className="text-sm font-bold text-theme-text-primary uppercase tracking-wider">Top clienti</h3>
                        <span className="text-[10px] text-theme-text-muted">cauzioni attive</span>
                    </div>
                    {stats.topClienti.length === 0 ? (
                        <div className="text-xs text-theme-text-muted py-8 text-center">Nessun cliente con cauzioni attive</div>
                    ) : (
                        <div className="space-y-2.5">
                            {stats.topClienti.map((c, i) => {
                                const palette = ['bg-rose-500/20 text-rose-300 border-rose-500/40', 'bg-amber-500/20 text-amber-300 border-amber-500/40', 'bg-blue-500/20 text-blue-300 border-blue-500/40', 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40']
                                const initials = c.nome.split(/\s+/).map(s => s[0] || '').join('').slice(0, 2).toUpperCase() || '?'
                                return (
                                    <div key={c.id} className="flex items-center gap-2.5">
                                        <div className={`w-8 h-8 rounded-full grid place-items-center text-[11px] font-bold border flex-shrink-0 ${palette[i % palette.length]}`}>{initials}</div>
                                        <div className="flex-1 min-w-0">
                                            <div className="text-xs text-theme-text-primary font-semibold truncate">{c.nome}</div>
                                            <div className="text-[10px] text-theme-text-muted">{c.count} {c.count === 1 ? 'cauzione' : 'cauzioni'}</div>
                                        </div>
                                        <div className="text-xs font-bold text-dr7-gold tabular-nums whitespace-nowrap">€{c.amount.toLocaleString('it-IT', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</div>
                                    </div>
                                )
                            })}
                        </div>
                    )}
                </div>

                {/* Analisi: donut percentuale incassato vs da incassare */}
                <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-4">
                    <h3 className="text-sm font-bold text-theme-text-primary uppercase tracking-wider mb-3">Analisi cauzioni</h3>
                    <CauzioniAnalysisDonut
                        incassate={stats.totale_incassate}
                        daIncassare={stats.totale_da_incassare}
                        inCassa={stats.totale_in_cassa}
                    />
                </div>
            </div>
            </div>{/* end main col */}

            {/* Right sidebar */}
            <aside className="xl:col-span-4 space-y-4">
                <RiepilogoDonut stats={stats} />
                <ScadenzeProssime cauzioni={cauzioni} />
                <CauzioniARischio cauzioni={cauzioni} onCassa={handleCassa} />
                <AzioniRapide
                    onNuova={() => setShowModal(true)}
                    onStorico={() => setShowStorico(true)}
                />
                <ReportVeloci />
            </aside>

            </div>{/* end 8/4 grid */}

            {/* Modal */}
            {showModal && (
                <NuovaCauzioneModal
                    cauzione={selectedCauzione}
                    onClose={handleCloseModal}
                    onSave={handleSaveSuccess}
                />
            )}

            {/* Cassa Modal */}
            {cassaCauzione && (
                <CassaCauzioneModal
                    cauzione={cassaCauzione}
                    onClose={() => setCassaCauzione(null)}
                    onSuccess={() => { setCassaCauzione(null); fetchCauzioni() }}
                />
            )}

            {/* OTP direzionale (sblocco pre-autorizzazione). Stesso modale e
                stessa function del resto del gestionale — nessun popup inventato. */}
            <LimitationOverrideModal
                isOpen={override.limitationState.isOpen}
                limitationCode={override.limitationState.limitationCode}
                limitationMessage={override.limitationState.limitationMessage}
                actionContext={override.limitationState.actionContext}
                draftSessionId={override.draftSessionId}
                flowType={override.flowType}
                onClose={override.closeLimitation}
                onCancel={() => {
                    // Annullo: niente sblocco, e il gate si ri-arma al prossimo click.
                    pendingSbloccoRef.current = null
                    override.cancelLimitation()
                }}
                onOverrideApproved={override.handleOverrideApproved}
            />
        </div>
    )
}

// ── Sub-components ──────────────────────────────────────────────────────────

/**
 * DA RESTITUIRE OGGI — riepilogo per i bonifici manuali di restituzione cauzione.
 * Mostra a Valerio/Ilenia tutte le cauzioni bonifico la cui scadenza e' OGGI (o
 * gia' passata) e non ancora restituite/incassate, con importo, intestatario e
 * IBAN gia' pronti + pulsanti copia, cosi' possono fare il bonifico rapidamente.
 * Il sistema NON esegue bonifici automatici: solo riepilogo dati.
 */
/**
 * NUMERI AMMINISTRAZIONE — 23/11/2026 (direzione): i numeri e le email dello
 * staff per le cauzioni si impostano in UN SOLO posto, Centralina Pro >
 * Cauzioni > Avviso di scadenza (cauzioni_config.avviso_whatsapp/avviso_email).
 * Qui c'era una seconda lista (notifications.cauzioni_staff_phones) usata dal
 * promemoria giornaliero: si cambiavano i numeri in Centralina e il promemoria
 * continuava ad arrivare ai vecchi, solo su WhatsApp. Resta il test di invio.
 */
function NumeriAmministrazione() {
    const [sending, setSending] = useState(false)

    async function inviaOra() {
        setSending(true)
        try {
            const res = await fetch('/.netlify/functions/trigger-cauzioni-reminder', { method: 'POST' })
            const d = await res.json().catch(() => ({}))
            setSending(false)
            if (d.ok) toast.success(d.message || 'Promemoria inviato')
            else toast(d.message || d.error || 'Niente da inviare', { icon: 'ℹ️', duration: 6000 })
        } catch {
            setSending(false)
            toast.error('Errore durante l\'invio')
        }
    }

    return (
        <button
            onClick={inviaOra}
            disabled={sending}
            title="Invia ora il promemoria giornaliero delle cauzioni da restituire. Numeri ed email: Centralina Pro > Cauzioni > Avviso di scadenza."
            className="px-3 py-2 rounded-full bg-theme-bg-tertiary border border-theme-border hover:bg-theme-bg-hover text-theme-text-secondary text-xs font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50"
        >
            {sending ? 'Invio...' : 'Invia promemoria ora'}
        </button>
    )
}

function DaRestituireOggi({ cauzioni, onRestituita }: {
    cauzioni: Cauzione[]
    onRestituita: (c: Cauzione) => void
}) {
    const daRestituire = cauzioni.filter(c =>
        c.metodo === 'bonifico'
        && !c.data_incasso
        && c.stato !== 'Restituita' && c.stato !== 'Sbloccata'
        && c.stato !== 'Bloccata' && c.stato !== 'Danno' && c.stato !== 'Incassata'
        && c.days_until_deadline <= 0
    ).sort((a, b) => a.days_until_deadline - b.days_until_deadline)

    if (daRestituire.length === 0) return null

    const copy = (value: string | null | undefined, label: string) => {
        if (!value) { toast.error(`${label} non inserito`); return }
        navigator.clipboard.writeText(value)
            .then(() => toast.success(`${label} copiato`))
            .catch(() => toast.error('Copia non riuscita'))
    }

    const totale = daRestituire.reduce((s, c) => s + Number(c.importo || 0), 0)

    return (
        <div className="rounded-2xl border-2 border-amber-500/50 bg-amber-500/5 p-5">
            <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
                <div className="flex items-center gap-2.5">
                    <span className="relative flex h-2.5 w-2.5">
                        <span className="absolute inline-flex h-full w-full rounded-full bg-amber-500 opacity-60 animate-ping"/>
                        <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-500"/>
                    </span>
                    <h3 className="text-base font-bold text-theme-text-primary">Da Restituire Oggi</h3>
                    <span className="text-xs font-semibold text-amber-500">({daRestituire.length} bonific{daRestituire.length === 1 ? 'o' : 'i'})</span>
                </div>
                <div className="text-sm text-theme-text-secondary">
                    Totale da rimborsare: <span className="font-bold text-theme-text-primary tabular-nums">€ {totale.toFixed(2)}</span>
                </div>
            </div>
            <p className="text-xs text-theme-text-muted mb-4">
                Effettua i bonifici manualmente usando i dati qui sotto. Copia IBAN e intestatario, poi segna "Restituita".
            </p>
            <div className="space-y-3">
                {daRestituire.map(c => {
                    const dueLabel = c.days_until_deadline === 0 ? 'Scade oggi' : `Scaduta da ${Math.abs(c.days_until_deadline)} gg`
                    const hasIban = !!(c.iban && c.iban.trim())
                    return (
                        <div key={c.id} className="rounded-xl border border-theme-border bg-theme-bg-secondary p-4">
                            <div className="flex items-start justify-between gap-3 flex-wrap">
                                <div className="min-w-0">
                                    <div className="text-sm font-bold text-theme-text-primary">{c.cliente_nome}</div>
                                    <div className="text-xs text-theme-text-secondary">{c.veicolo_modello} · {c.veicolo_targa}</div>
                                    {righeRiuso(c)}
                                    <span className={`inline-block mt-1 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${c.days_until_deadline === 0 ? 'bg-amber-500 text-black' : 'bg-red-600 text-white'}`}>
                                        {dueLabel}
                                    </span>
                                </div>
                                <div className="text-right">
                                    <div className="text-[10px] uppercase tracking-wider text-theme-text-muted">Importo</div>
                                    <div className="text-xl font-bold text-theme-text-primary tabular-nums">€ {Number(c.importo).toFixed(2)}</div>
                                </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
                                <div className="rounded-lg bg-theme-bg-tertiary border border-theme-border p-3">
                                    <div className="text-[10px] uppercase tracking-wider text-theme-text-muted mb-1">Intestatario Conto</div>
                                    <div className="flex items-center justify-between gap-2">
                                        <span className={`text-sm truncate ${c.intestatario_conto ? 'text-theme-text-primary font-semibold' : 'text-red-400 italic'}`}>
                                            {c.intestatario_conto || 'Non inserito'}
                                        </span>
                                        <button
                                            onClick={() => copy(c.intestatario_conto, 'Intestatario')}
                                            className="shrink-0 px-2.5 py-1 bg-theme-bg-hover text-theme-text-secondary text-[11px] rounded-full hover:bg-dr7-gold hover:text-white transition-colors"
                                        >Copia</button>
                                    </div>
                                </div>
                                <div className="rounded-lg bg-theme-bg-tertiary border border-theme-border p-3">
                                    <div className="text-[10px] uppercase tracking-wider text-theme-text-muted mb-1">IBAN</div>
                                    <div className="flex items-center justify-between gap-2">
                                        <span className={`text-sm font-mono truncate ${hasIban ? 'text-theme-text-primary font-semibold' : 'text-red-400 italic'}`}>
                                            {c.iban || 'Non inserito'}
                                        </span>
                                        <button
                                            onClick={() => copy(c.iban, 'IBAN')}
                                            className="shrink-0 px-2.5 py-1 bg-theme-bg-hover text-theme-text-secondary text-[11px] rounded-full hover:bg-dr7-gold hover:text-white transition-colors"
                                        >Copia</button>
                                    </div>
                                </div>
                            </div>

                            <div className="flex justify-end mt-3">
                                <button
                                    onClick={() => onRestituita(c)}
                                    className="px-4 py-2 bg-green-600 text-white text-xs font-semibold rounded-full hover:bg-green-700 transition-colors"
                                >Segna Restituita</button>
                            </div>
                        </div>
                    )
                })}
            </div>
        </div>
    )
}

function CauzioneKpi({ label, count, amount, ring, urgent }: {
    label: string
    count: number
    amount: number
    ring: string
    urgent?: boolean
}) {
    return (
        <div className="relative overflow-hidden rounded-2xl border bg-theme-bg-secondary p-4" style={{ borderColor: `${ring}33` }}>
            <div className="absolute -top-6 -right-6 w-24 h-24 rounded-full blur-2xl pointer-events-none" style={{ background: `${ring}22` }}/>
            <div className="relative">
                <div className="text-[10px] uppercase tracking-wider font-semibold" style={{ color: `${ring}cc` }}>{label}</div>
                <div className={`text-2xl lg:text-3xl font-bold mt-2 tabular-nums ${urgent ? 'animate-pulse' : ''}`} style={{ color: ring }}>{count}</div>
                <div className="text-[11px] text-theme-text-muted mt-1 tabular-nums">€{amount.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
            </div>
        </div>
    )
}

function CauzioniMonthlyBars({ data }: { data: Array<{ key: string; label: string; count: number; amount: number }> }) {
    const maxCount = Math.max(...data.map(m => m.count), 1)
    const totalCount = data.reduce((s, m) => s + m.count, 0)
    const totalAmount = data.reduce((s, m) => s + m.amount, 0)
    if (totalCount === 0) {
        return <div className="text-xs text-theme-text-muted py-12 text-center">Nessuna cauzione negli ultimi 6 mesi</div>
    }
    return (
        <div>
            <div className="flex items-end gap-2 h-32 px-1">
                {data.map(m => {
                    const h = m.count > 0 ? Math.max(8, Math.round((m.count / maxCount) * 100)) : 0
                    return (
                        <div key={m.key} className="flex-1 flex flex-col items-center gap-1 min-w-0" title={`${m.label}: ${m.count} cauzioni · €${m.amount.toLocaleString('it-IT', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`}>
                            <div className="w-full flex flex-col justify-end h-full">
                                {m.count > 0 && (
                                    <div className="w-full rounded-t bg-gradient-to-t from-dr7-gold/40 via-dr7-gold/70 to-dr7-gold transition-all duration-300" style={{ height: `${h}%` }}/>
                                )}
                            </div>
                            <div className="text-[10px] text-theme-text-muted truncate w-full text-center">{m.label}</div>
                            <div className="text-[11px] font-bold text-theme-text-primary tabular-nums">{m.count > 0 ? m.count : ''}</div>
                        </div>
                    )
                })}
            </div>
            <div className="mt-3 pt-3 border-t border-theme-border flex items-center justify-between text-[11px]">
                <span className="text-theme-text-muted">Totale 6 mesi</span>
                <span className="text-theme-text-primary font-bold tabular-nums">{totalCount} · €{totalAmount.toLocaleString('it-IT', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</span>
            </div>
        </div>
    )
}

function CauzioniAnalysisDonut({ incassate, daIncassare, inCassa }: { incassate: number; daIncassare: number; inCassa: number }) {
    const total = incassate + daIncassare + inCassa
    if (total === 0) {
        return <div className="text-xs text-theme-text-muted py-8 text-center">Nessuna cauzione da analizzare</div>
    }
    const pctIncassate = Math.round((incassate / total) * 100)
    const slices = [
        { label: 'Incassate', value: incassate, pct: Math.round((incassate / total) * 100), color: '#10B981' },
        { label: 'Da incassare', value: daIncassare, pct: Math.round((daIncassare / total) * 100), color: '#F59E0B' },
        { label: 'In cassa', value: inCassa, pct: Math.round((inCassa / total) * 100), color: '#EF4444' },
    ].filter(s => s.value > 0)
    const r = 15.91549
    let offset = 0
    return (
        <div className="flex items-center gap-3">
            <div className="relative w-28 h-28 shrink-0">
                <svg className="w-28 h-28 -rotate-90" viewBox="0 0 36 36">
                    <circle cx="18" cy="18" r={r} fill="none" stroke="currentColor" strokeWidth="4" className="text-theme-bg-tertiary"/>
                    {slices.map((s, i) => {
                        const dash = `${s.pct}, 100`
                        const el = <circle key={i} cx="18" cy="18" r={r} fill="none" strokeWidth="4" stroke={s.color} strokeDasharray={dash} strokeDashoffset={-offset}/>
                        offset += s.pct
                        return el
                    })}
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                    <div className="text-2xl font-bold text-emerald-400 tabular-nums">{pctIncassate}%</div>
                    <div className="text-[9px] text-theme-text-muted">incassate</div>
                </div>
            </div>
            <div className="flex-1 space-y-1.5 min-w-0">
                {slices.map(s => (
                    <div key={s.label} className="flex items-center gap-2 text-[11px]">
                        <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: s.color }}/>
                        <span className="text-theme-text-secondary flex-1 truncate">{s.label}</span>
                        <span className="text-theme-text-primary font-bold tabular-nums">€{s.value.toLocaleString('it-IT', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</span>
                    </div>
                ))}
            </div>
        </div>
    )
}

/* ---------- Right sidebar components ---------- */

function fmtMoney(n: number): string {
    return `€${n.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

// Big donut + breakdown delle cauzioni attive per stato.
function RiepilogoDonut({ stats }: { stats: {
    incassate: number; da_incassare: number; in_cassa: number; bloccate: number; scadute: number;
    totale_incassate: number; totale_da_incassare: number; totale_in_cassa: number; totale_bloccate: number;
    totale_attive_amount: number; totale_scadute_amount: number;
} }) {
    const total = stats.totale_attive_amount + stats.totale_incassate + stats.totale_in_cassa + stats.totale_scadute_amount
    const segments = [
        { label: 'Incassate',    value: stats.totale_incassate,     color: '#10B981' },
        { label: 'Da incassare', value: stats.totale_da_incassare,  color: '#F59E0B' },
        { label: 'In cassa',     value: stats.totale_in_cassa,      color: '#3B82F6' },
        { label: 'Bloccate',     value: stats.totale_bloccate,      color: '#F97316' },
        { label: 'Scadute',      value: stats.totale_scadute_amount, color: '#EF4444' },
    ]
    const sum = segments.reduce((a, b) => a + b.value, 0) || 1
    // Build SVG donut
    const r = 56
    const c = 2 * Math.PI * r
    let offset = 0
    return (
        <section className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-4">
            <div className="flex items-center justify-between mb-3">
                <h3 className="text-[10px] font-bold uppercase tracking-wider text-theme-text-muted">Riepilogo Cauzioni</h3>
            </div>
            <div className="flex items-center gap-4">
                <div className="relative w-32 h-32 shrink-0">
                    <svg viewBox="0 0 140 140" className="w-full h-full -rotate-90">
                        <circle cx="70" cy="70" r={r} fill="none" stroke="currentColor" className="text-theme-bg-tertiary" strokeWidth={14}/>
                        {segments.map(s => {
                            const len = (s.value / sum) * c
                            const seg = (
                                <circle key={s.label} cx="70" cy="70" r={r} fill="none" stroke={s.color} strokeWidth={14}
                                    strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-offset} strokeLinecap="butt"/>
                            )
                            offset += len
                            return seg
                        })}
                    </svg>
                    <div className="absolute inset-0 grid place-items-center text-center">
                        <div>
                            <p className="text-base font-bold text-theme-text-primary tabular-nums leading-none">{fmtMoney(total)}</p>
                            <p className="text-[9px] uppercase tracking-wider text-theme-text-muted mt-0.5">totale</p>
                        </div>
                    </div>
                </div>
                <ul className="flex-1 space-y-1.5 min-w-0">
                    {segments.map(s => {
                        const pct = sum > 0 ? Math.round((s.value / sum) * 100) : 0
                        return (
                            <li key={s.label} className="flex items-center gap-2 text-[11px]">
                                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: s.color }}/>
                                <span className="text-theme-text-secondary flex-1 truncate">{s.label}</span>
                                <span className="text-theme-text-primary font-semibold tabular-nums">{fmtMoney(s.value)}</span>
                                <span className="text-theme-text-muted tabular-nums w-9 text-right">{pct}%</span>
                            </li>
                        )
                    })}
                </ul>
            </div>
        </section>
    )
}

// Cauzioni Attive in scadenza nei prossimi 30 giorni.
function ScadenzeProssime({ cauzioni }: { cauzioni: Cauzione[] }) {
    const upcoming = cauzioni
        .filter(c => c.stato === 'Attiva' && typeof c.days_until_deadline === 'number' && c.days_until_deadline >= 0 && c.days_until_deadline <= 30)
        .sort((a, b) => a.days_until_deadline - b.days_until_deadline)
        .slice(0, 5)
    return (
        <section className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-4">
            <div className="flex items-center justify-between mb-2">
                <h3 className="text-[10px] font-bold uppercase tracking-wider text-theme-text-muted">Scadenze prossime</h3>
                <span className="text-[10px] text-theme-text-muted">{upcoming.length}</span>
            </div>
            {upcoming.length === 0 ? (
                <p className="text-[11px] text-theme-text-muted italic">Nessuna scadenza nei prossimi 30 giorni.</p>
            ) : (
                <ul className="space-y-2">
                    {upcoming.map(c => {
                        const urgent = c.days_until_deadline <= 3
                        return (
                            <li key={c.id} className="flex items-center gap-2">
                                <div className="flex-1 min-w-0">
                                    <p className="text-xs text-theme-text-primary truncate">{c.cliente_nome || 'Cliente'}</p>
                                    <p className="text-[10px] text-theme-text-muted truncate">{c.veicolo_modello || ''}{c.veicolo_targa ? ` · ${c.veicolo_targa}` : ''}</p>
                                </div>
                                <div className="text-right">
                                    <p className="text-xs text-theme-text-primary font-semibold tabular-nums">{fmtMoney(c.importo)}</p>
                                    <p className={'text-[10px] tabular-nums ' + (urgent ? 'text-red-400 font-semibold' : 'text-theme-text-muted')}>
                                        {c.days_until_deadline} {c.days_until_deadline === 1 ? 'giorno' : 'giorni'}
                                    </p>
                                </div>
                            </li>
                        )
                    })}
                </ul>
            )}
        </section>
    )
}

// Cauzioni scadute o in stato "danno" / "bloccata".
function CauzioniARischio({ cauzioni, onCassa }: { cauzioni: Cauzione[]; onCassa: (c: Cauzione) => void }) {
    const rischio = cauzioni
        .filter(c => c.is_overdue || (c.stato === 'Bloccata' && !!c.data_incasso) || c.stato === 'Danno')
        .sort((a, b) => (b.importo || 0) - (a.importo || 0))
        .slice(0, 4)
    return (
        <section className="rounded-2xl border border-red-500/20 bg-theme-bg-secondary p-4">
            <div className="flex items-center justify-between mb-2">
                <h3 className="text-[10px] font-bold uppercase tracking-wider text-red-400">Cauzioni a rischio</h3>
                <span className="text-[10px] text-theme-text-muted">{rischio.length}</span>
            </div>
            {rischio.length === 0 ? (
                <p className="text-[11px] text-theme-text-muted italic">Nessuna cauzione a rischio.</p>
            ) : (
                <ul className="space-y-2">
                    {rischio.map(c => (
                        <li key={c.id} className="flex items-center gap-2">
                            <div className="flex-1 min-w-0">
                                <p className="text-xs text-theme-text-primary truncate">{c.cliente_nome || 'Cliente'}</p>
                                <p className="text-[10px] text-red-400 truncate">{c.stato}{c.is_overdue ? ' · scaduta' : ''}</p>
                            </div>
                            <span className="text-xs text-red-400 font-semibold tabular-nums">{fmtMoney(c.importo)}</span>
                            <button
                                type="button"
                                onClick={() => onCassa(c)}
                                className="px-2 py-1 rounded-full bg-red-500/10 border border-red-500/40 text-red-400 text-[10px] font-semibold hover:bg-red-500/20"
                            >
                                Incassa
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    )
}

function AzioniRapide({ onNuova, onStorico }: { onNuova: () => void; onStorico: () => void }) {
    const items = [
        { label: 'Nuova', icon: 'M12 5v14M5 12h14', onClick: onNuova },
        { label: 'Storico', icon: 'M12 8v4l3 3', onClick: onStorico },
        { label: 'Esporta CSV', icon: 'M12 5v12m0 0l-4-4m4 4l4-4', onClick: () => {
            // CSV download trigger handled inline — placeholder; fallback to no-op if not wired.
            window.alert('Esporta CSV disponibile dalla sezione Storico.')
        } },
        { label: 'Report', icon: 'M3 7h18M3 12h18M3 17h12', onClick: () => window.alert('Apri sezione Report (in arrivo).') },
        { label: 'Filtri', icon: 'M4 6h16M6 12h12M10 18h4', onClick: () => {
            const el = document.querySelector<HTMLInputElement>('input[placeholder="Cerca cliente, telefono, email, targa..."]')
            el?.focus()
        } },
        { label: 'Stampa', icon: 'M6 9V2h12v7M6 18h12v4H6zM6 14h12', onClick: () => window.print() },
    ]
    return (
        <section className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-4">
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-theme-text-muted mb-2">Azioni rapide</h3>
            <div className="grid grid-cols-3 gap-2">
                {items.map(it => (
                    <button
                        key={it.label}
                        type="button"
                        onClick={it.onClick}
                        className="flex flex-col items-center justify-center gap-1 px-2 py-2.5 rounded-lg border border-theme-border bg-theme-bg-primary hover:bg-theme-bg-hover transition-colors"
                    >
                        <svg className="w-4 h-4 text-theme-text-secondary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
                            <path strokeLinecap="round" strokeLinejoin="round" d={it.icon}/>
                        </svg>
                        <span className="text-[10px] text-theme-text-secondary text-center leading-tight">{it.label}</span>
                    </button>
                ))}
            </div>
        </section>
    )
}

function ReportVeloci() {
    const reports = [
        { label: 'Cauzioni per cliente', filter: 'cliente' },
        { label: 'Cauzioni per veicolo', filter: 'veicolo' },
        { label: 'Cauzioni scadute', filter: 'scadute' },
        { label: 'Cauzioni incassate', filter: 'incassate' },
        { label: 'Andamento mensile', filter: 'andamento' },
    ]
    return (
        <section className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-4">
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-theme-text-muted mb-2">Report veloci</h3>
            <ul className="space-y-1.5">
                {reports.map(r => (
                    <li key={r.filter}>
                        <button
                            type="button"
                            onClick={() => window.alert(`Report "${r.label}" — in arrivo nella prossima iterazione.`)}
                            className="flex items-center justify-between w-full px-2 py-1.5 rounded text-xs text-theme-text-secondary hover:bg-theme-bg-hover hover:text-theme-text-primary transition-colors"
                        >
                            <span>{r.label}</span>
                            <svg className="w-3 h-3 text-theme-text-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7"/>
                            </svg>
                        </button>
                    </li>
                ))}
            </ul>
        </section>
    )
}

import { useState, useEffect } from 'react'
import { ScheletroTesto } from '../../../components/Scheletro'
import { supabase } from '../../../supabaseClient'
import toast from 'react-hot-toast'
import { validateIban, formatIbanGroups, maskIban } from '../../../utils/ibanValidation'
import { useAdminRole } from '../../../hooks/useAdminRole'
import EuropeanDateInput from '../../../components/EuropeanDateInput'
import MoneyInput from '../../../components/MoneyInput'
import { fetchAllRows } from '../../../utils/fetchAllRows'
import { corrispondeRicerca } from '../../../utils/ricerca'

interface NuovaCauzioneModalProps {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    cauzione?: any | null
    onClose: () => void
    onSave: () => void
}

interface Customer {
    id: string
    nome: string | null
    cognome: string | null
    denominazione: string | null
    ragione_sociale?: string | null
    tipo_cliente: string
    email: string | null
    telefono?: string | null
    iban: string | null
    iban_intestatario: string | null
}

interface Vehicle {
    id: string
    display_name: string
    plate: string | null
}

export default function NuovaCauzioneModal({ cauzione, onClose, onSave }: NuovaCauzioneModalProps) {
    const { role, hasRole } = useAdminRole()
    // FASE 9: l'IBAN in chiaro e' visibile/modificabile solo a Ilenia, Valerio,
    // Amministrazione (direzione) e Admin/dev. Gli altri vedono solo la maschera
    // in sola lettura.
    const canViewIban = role === 'superadmin' || hasRole('direzione') || hasRole('developer') || hasRole('payment-manager')
    const [loading, setLoading] = useState(false)
    const [customers, setCustomers] = useState<Customer[]>([])
    const [ricercaCliente, setRicercaCliente] = useState('')
    const [vehicles, setVehicles] = useState<Vehicle[]>([])
    const [loadingData, setLoadingData] = useState(true)

    const [formData, setFormData] = useState({
        cliente_id: cauzione?.cliente_id || '',
        veicolo_id: cauzione?.veicolo_id || '',
        data_restituzione_veicolo: cauzione?.data_restituzione_veicolo || '',
        importo: cauzione?.importo || '',
        metodo: cauzione?.metodo || 'bonifico',
        note: cauzione?.note || '',
        // Dati per il rimborso manuale (bonifico) — mostrati a Valerio/Ilenia
        // nella schermata "Da Restituire Oggi" alla scadenza.
        intestatario_conto: cauzione?.intestatario_conto || '',
        iban: cauzione?.iban || '',
        bic_swift: cauzione?.bic_swift || '',
        banca: cauzione?.banca || ''
    })

    // Validazione IBAN live (FASE 2): esito mostrato sotto il campo, blocca il salvataggio.
    // 18/12/2026: elenco filtrato dalla ricerca; il cliente gia' scelto resta sempre in elenco.
    const clientiTrovati = ricercaCliente.trim()
        ? customers.filter(c => corrispondeRicerca(ricercaCliente, [c.nome, c.cognome, c.denominazione, c.ragione_sociale, c.email, c.telefono]))
        : customers
    const clientiMostrati = (() => {
        const elenco = clientiTrovati
        const scelto = customers.find(c => c.id === formData.cliente_id)
        return scelto && !elenco.some(c => c.id === scelto.id) ? [scelto, ...elenco] : elenco
    })()

    const ibanCheck = validateIban(formData.iban || '')
    const ibanFilled = (formData.iban || '').trim().length > 0

    useEffect(() => {
        loadCustomersAndVehicles()
    }, [])

    const loadCustomersAndVehicles = async () => {
        setLoadingData(true)
        try {
            // Load customers
            // 18/12/2026 (direzione): "cerca il cliente, Runchina non risulta".
            // Una sola richiesta si fermava alle prime 1000 righe (limite
            // PostgREST): i cognomi dopo la R non c'erano. Ora si leggono tutti.
            const { data: customersData, error: customersError } = await fetchAllRows<Customer>((from, to) => supabase
                .from('customers_extended')
                .select('id, nome, cognome, denominazione, ragione_sociale, tipo_cliente, email, telefono, iban, iban_intestatario')
                .order('cognome', { ascending: true })
                .order('id', { ascending: true })
                .range(from, to) as unknown as PromiseLike<{ data: Customer[] | null; error: unknown }>)

            if (customersError) throw customersError

            // Load vehicles
            const { data: vehiclesData, error: vehiclesError } = await supabase
                .from('vehicles')
                .select('id, display_name, plate')
                .order('display_name', { ascending: true })

            if (vehiclesError) throw vehiclesError

            setCustomers(customersData || [])
            setVehicles(vehiclesData || [])
        } catch (error: unknown) {
          const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error loading data:', error)
            toast.error(`Errore nel caricamento dei dati: ${_errMsg}`)
        } finally {
            setLoadingData(false)
        }
    }

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault()

        // Validation
        if (!formData.cliente_id || !formData.veicolo_id || !formData.data_restituzione_veicolo || !formData.importo) {
            toast.error('Compila tutti i campi obbligatori')
            return
        }

        if (Number(formData.importo) <= 0) {
            toast.error('L\'importo deve essere maggiore di zero')
            return
        }

        // FASE 2: se l'IBAN e' valorizzato deve essere valido; se estero serve il BIC.
        if (formData.metodo === 'bonifico' && ibanFilled) {
            if (!ibanCheck.valid) {
                toast.error(ibanCheck.error || 'IBAN non valido — controlla i caratteri')
                return
            }
            if (ibanCheck.needsBic && !formData.bic_swift.trim()) {
                toast.error('IBAN estero: il BIC/SWIFT è obbligatorio')
                return
            }
        }

        setLoading(true)
        try {
            const normalizedIban = ibanFilled ? ibanCheck.normalized : null
            const dataToSave = {
                cliente_id: formData.cliente_id,
                veicolo_id: formData.veicolo_id,
                data_restituzione_veicolo: formData.data_restituzione_veicolo,
                importo: Number(formData.importo),
                metodo: formData.metodo,
                note: formData.note || null,
                intestatario_conto: formData.intestatario_conto?.trim() || null,
                iban: normalizedIban,
                bic_swift: formData.bic_swift?.trim().toUpperCase() || null,
                banca: formData.banca?.trim() || null
            }

            if (cauzione) {
                // Update existing
                const { error } = await supabase
                    .from('cauzioni')
                    .update(dataToSave)
                    .eq('id', cauzione.id)

                if (error) throw error
                toast.success('Cauzione aggiornata con successo')
            } else {
                // Create new
                const { data: inserted, error } = await supabase
                    .from('cauzioni')
                    .insert([dataToSave])
                    .select('id')
                    .single()

                if (error) throw error
                toast.success('Cauzione creata con successo')

                // Inline trigger: Messaggi di Sistema Pro on_cauzione_created
                if (inserted?.id) {
                    try {
                        await fetch('/.netlify/functions/trigger-system-event', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                event: 'on_cauzione_created',
                                entityType: 'cauzione',
                                entityId: inserted.id,
                            }),
                        })
                    } catch (e) {
                        console.warn('[NuovaCauzioneModal] on_cauzione_created trigger failed (non-blocking):', e)
                    }
                }
            }

            // FASE 1: salva l'IBAN in anagrafica cliente per precompilare la prossima volta.
            if (normalizedIban && formData.cliente_id) {
                await supabase.from('customers_extended')
                    .update({ iban: normalizedIban, iban_intestatario: formData.intestatario_conto?.trim() || null })
                    .eq('id', formData.cliente_id)
                    .then(() => {}, () => {})
            }
            // FASE 9: audit IBAN se e' cambiato (valori mascherati).
            if (cauzione && normalizedIban && normalizedIban !== (cauzione.iban || null)) {
                const mask = (v: string | null) => { const n = (v || '').replace(/\s+/g, '').toUpperCase(); return n ? `${n.slice(0, 2)}••••${n.slice(-4)}` : '' }
                let utente = 'admin'
                try { const { data } = await supabase.auth.getUser(); utente = data.user?.email || 'admin' } catch { /* noop */ }
                await supabase.from('cauzioni_iban_audit').insert({
                    cauzione_id: cauzione.id, campo: 'iban',
                    valore_prima: mask(cauzione.iban), valore_dopo: mask(normalizedIban), utente,
                }).then(() => {}, () => {})
            }

            onSave()
        } catch (error: unknown) {
          const _errMsg = error instanceof Error ? error.message : String(error)
            console.error('Error saving cauzione:', error)
            toast.error(`Errore nel salvataggio: ${_errMsg}`)
        } finally {
            setLoading(false)
        }
    }

    return (
        <div className="fixed inset-0 bg-theme-overlay flex items-center justify-center z-50 p-4">
            <div className="bg-theme-bg-secondary rounded-3xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
                {/* Header */}
                <div className="p-6 border-b border-theme-border flex justify-between items-center">
                    <h2 className="text-2xl font-bold text-theme-text-primary">
                        {cauzione ? 'Modifica Cauzione' : 'Nuova Cauzione'}
                    </h2>
                    <button
                        onClick={onClose}
                        disabled={loading}
                        className="text-theme-text-muted hover:text-theme-text-primary text-3xl leading-none disabled:opacity-50"
                    >
                        ×
                    </button>
                </div>

                {/* Form */}
                <form onSubmit={handleSubmit} className="p-6 space-y-4">
                    {loadingData ? (
                        <ScheletroTesto righe={6} />
                    ) : (
                        <>
                            {/* Cliente */}
                            <div>
                                <label className="block text-sm font-semibold text-theme-text-primary mb-2">
                                    Cliente *
                                </label>
                                {/* 18/12/2026: si cerca scrivendo (nome in qualunque ordine, email, telefono), poi si sceglie. */}
                                <input
                                    type="text"
                                    value={ricercaCliente}
                                    onChange={(e) => setRicercaCliente(e.target.value)}
                                    placeholder="Cerca per nome, cognome, email o telefono..."
                                    className="w-full mb-2 px-4 py-3 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary placeholder:text-theme-text-muted focus:outline-none focus:border-dr7-gold transition-colors"
                                />
                                {ricercaCliente.trim() && (
                                    <p className="text-xs text-theme-text-muted mb-2">
                                        {clientiTrovati.length === 0
                                            ? 'Nessun cliente trovato'
                                            : `${clientiTrovati.length} ${clientiTrovati.length === 1 ? 'cliente trovato' : 'clienti trovati'}: sceglilo qui sotto`}
                                    </p>
                                )}
                                <select
                                    value={formData.cliente_id}
                                    onChange={(e) => {
                                        const id = e.target.value
                                        const cust = customers.find(c => c.id === id)
                                        // Precompila intestatario + IBAN dall'anagrafica (solo se ancora vuoti).
                                        const nomeCliente = cust ? (cust.tipo_cliente === 'azienda' ? (cust.denominazione || '') : `${cust.nome || ''} ${cust.cognome || ''}`.trim()) : ''
                                        setFormData(f => ({
                                            ...f,
                                            cliente_id: id,
                                            intestatario_conto: f.intestatario_conto || cust?.iban_intestatario || nomeCliente,
                                            iban: f.iban || (cust?.iban ? formatIbanGroups(cust.iban) : '')
                                        }))
                                    }}
                                    required
                                    className="w-full px-4 py-3 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-dr7-gold transition-colors"
                                >
                                    <option value="">Seleziona cliente...</option>
                                    {clientiMostrati.map((customer) => {
                                        const displayName = customer.tipo_cliente === 'azienda'
                                            ? (customer.denominazione || customer.ragione_sociale)
                                            : `${customer.cognome || ''} ${customer.nome || ''}`.trim();
                                        return (
                                            <option key={customer.id} value={customer.id}>
                                                {displayName || 'N/A'} - {customer.email || 'N/A'}
                                            </option>
                                        );
                                    })}
                                </select>
                            </div>

                            {/* Veicolo */}
                            <div>
                                <label className="block text-sm font-semibold text-theme-text-primary mb-2">
                                    Veicolo *
                                </label>
                                <select
                                    value={formData.veicolo_id}
                                    onChange={(e) => setFormData({ ...formData, veicolo_id: e.target.value })}
                                    required
                                    className="w-full px-4 py-3 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-dr7-gold transition-colors"
                                >
                                    <option value="">Seleziona veicolo...</option>
                                    {vehicles.map((vehicle) => (
                                        <option key={vehicle.id} value={vehicle.id}>
                                            {vehicle.display_name} - {vehicle.plate || 'N/A'}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            {/* Data Restituzione Veicolo */}
                            <div>
                                <label className="block text-sm font-semibold text-theme-text-primary mb-2">
                                    Data Restituzione Veicolo *
                                </label>
                                <EuropeanDateInput
                                  value={formData.data_restituzione_veicolo}
                                  onChange={(__v: string) => setFormData({ ...formData, data_restituzione_veicolo: __v })}
                                  required
                                  className="w-full px-4 py-3 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-dr7-gold transition-colors"
                                />
                                <p className="text-xs text-theme-text-muted mt-1">
                                    La scadenza cauzione sarà calcolata automaticamente (14 giorni lavorativi dopo questa data)
                                </p>
                            </div>

                            {/* Importo */}
                            <div>
                                <label className="block text-sm font-semibold text-theme-text-primary mb-2">
                                    Importo (€) *
                                </label>
                                <MoneyInput
                                  min="0.01"
                                  value={formData.importo}
                                  onChange={(__v: string) => setFormData({ ...formData, importo: __v })}
                                  required
                                  placeholder="0.00"
                                  className="w-full px-4 py-3 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-dr7-gold transition-colors"
                                />
                            </div>

                            {/* Metodo */}
                            <div>
                                <label className="block text-sm font-semibold text-theme-text-primary mb-2">
                                    Metodo *
                                </label>
                                <select
                                    value={formData.metodo}
                                    onChange={(e) => setFormData({ ...formData, metodo: e.target.value })}
                                    required
                                    className="w-full px-4 py-3 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-dr7-gold transition-colors"
                                >
                                    <option value="bonifico">Bonifico</option>
                                    <option value="carta">Carta</option>
                                    <option value="preautorizzazione">Preautorizzazione</option>
                                </select>
                            </div>

                            {/* Dati rimborso (bonifico) — IBAN + intestatario per la restituzione */}
                            {formData.metodo === 'bonifico' && (
                                <div className="rounded-xl border border-dr7-gold/30 bg-dr7-gold/5 p-4 space-y-4">
                                    <div className="flex items-center gap-2">
                                        <svg className="w-4 h-4 text-dr7-gold" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M3 10h18M3 7h18a1 1 0 011 1v9a1 1 0 01-1 1H3a1 1 0 01-1-1V8a1 1 0 011-1z"/></svg>
                                        <span className="text-xs font-semibold text-theme-text-secondary uppercase tracking-wider">Dati per il rimborso (bonifico)</span>
                                    </div>
                                    <div>
                                        <label className="block text-sm font-semibold text-theme-text-primary mb-2">
                                            Intestatario Conto
                                        </label>
                                        <input
                                            type="text"
                                            value={formData.intestatario_conto}
                                            onChange={(e) => setFormData({ ...formData, intestatario_conto: e.target.value })}
                                            placeholder="Nome e cognome dell'intestatario del conto"
                                            className="w-full px-4 py-3 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-dr7-gold transition-colors"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-semibold text-theme-text-primary mb-2">
                                            IBAN
                                        </label>
                                        <input
                                            type="text"
                                            value={canViewIban ? formData.iban : (formData.iban ? maskIban(formData.iban) : '')}
                                            onChange={(e) => setFormData({ ...formData, iban: e.target.value })}
                                            onBlur={() => { if (canViewIban && ibanFilled && ibanCheck.valid) setFormData(f => ({ ...f, iban: formatIbanGroups(f.iban) })) }}
                                            readOnly={!canViewIban}
                                            disabled={!canViewIban}
                                            placeholder="IT00 X000 0000 0000 0000 0000 000"
                                            className={`w-full px-4 py-3 bg-theme-bg-tertiary border rounded-lg text-theme-text-primary font-mono focus:outline-none transition-colors disabled:opacity-70 disabled:cursor-not-allowed ${!ibanFilled ? 'border-theme-border focus:border-dr7-gold' : ibanCheck.valid ? 'border-emerald-500/60 focus:border-emerald-500' : 'border-red-500/60 focus:border-red-500'}`}
                                        />
                                        {!canViewIban && (
                                            <p className="text-xs text-theme-text-muted mt-1">IBAN visibile in chiaro solo a Amministrazione (Ilenia/Valerio).</p>
                                        )}
                                        {canViewIban && ibanFilled && (
                                            ibanCheck.valid ? (
                                                <p className="text-xs text-emerald-500 mt-1 flex items-center gap-1">
                                                    ✓ IBAN valido{ibanCheck.warning ? ` — ${ibanCheck.warning}` : ''}{ibanCheck.country ? ` (${ibanCheck.country})` : ''}
                                                </p>
                                            ) : (
                                                <p className="text-xs text-red-500 mt-1">✗ {ibanCheck.error}</p>
                                            )
                                        )}
                                        <p className="text-xs text-theme-text-muted mt-1">
                                            Verranno mostrati nella schermata "Da Restituire Oggi" alla scadenza della cauzione.
                                        </p>
                                    </div>
                                    {/* BIC/SWIFT — obbligatorio per IBAN esteri */}
                                    {ibanFilled && ibanCheck.needsBic && (
                                        <div>
                                            <label className="block text-sm font-semibold text-theme-text-primary mb-2">
                                                BIC / SWIFT <span className="text-red-500">*</span>
                                            </label>
                                            <input
                                                type="text"
                                                value={formData.bic_swift}
                                                onChange={(e) => setFormData({ ...formData, bic_swift: e.target.value.toUpperCase() })}
                                                placeholder="Obbligatorio per bonifici esteri"
                                                className="w-full px-4 py-3 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary font-mono focus:outline-none focus:border-dr7-gold transition-colors"
                                            />
                                        </div>
                                    )}
                                    {/* Banca */}
                                    <div>
                                        <label className="block text-sm font-semibold text-theme-text-primary mb-2">
                                            Banca
                                        </label>
                                        <input
                                            type="text"
                                            value={formData.banca}
                                            onChange={(e) => setFormData({ ...formData, banca: e.target.value })}
                                            placeholder="Nome istituto (facoltativo)"
                                            className="w-full px-4 py-3 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-dr7-gold transition-colors"
                                        />
                                    </div>
                                </div>
                            )}

                            {/* Note */}
                            <div>
                                <label className="block text-sm font-semibold text-theme-text-primary mb-2">
                                    Note
                                </label>
                                <textarea
                                    value={formData.note}
                                    onChange={(e) => setFormData({ ...formData, note: e.target.value })}
                                    rows={3}
                                    placeholder="Note opzionali..."
                                    className="w-full px-4 py-3 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-dr7-gold transition-colors resize-none"
                                />
                            </div>
                        </>
                    )}
                </form>

                {/* Footer */}
                <div className="p-6 border-t border-theme-border flex gap-3 justify-end">
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={loading}
                        className="px-6 py-2 bg-theme-bg-hover text-theme-text-primary rounded-full hover:bg-theme-bg-tertiary transition-colors disabled:opacity-50"
                    >
                        Annulla
                    </button>
                    <button
                        type="submit"
                        onClick={handleSubmit}
                        disabled={loading || loadingData}
                        className="px-6 py-2 bg-dr7-gold text-white font-semibold rounded-full hover:bg-[#0A8FA3] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {loading ? 'Salvataggio...' : 'Salva'}
                    </button>
                </div>
            </div>
        </div>
    )
}

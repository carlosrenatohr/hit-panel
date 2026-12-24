import { Anchor, Check, CheckCircle2, Copy, ExternalLink, FileText, Package, Plane, Radar, RefreshCw, StickyNote, Tag, Trash2, X } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import InvoiceForm from './billing/InvoiceForm'
import InvoiceDetail from './billing/InvoiceDetail'
import ChargeSummary from './billing/ChargeSummary'
import { billingApi } from '../lib/billing'
import {
  cleanName,
  daysAgo,
  fmtDate,
  fmtDateTime,
  fmtMoney,
  isHazmat,
  officeFlag,
  PIPELINE_STAGES,
  PIPELINE_STEP,
  providerLabel,
  STATUS_LABEL,
  STATUS_ORDER,
  statusLabel,
} from '../lib/format'
import { addNote, addTag, deletePackage, getPackageDetail, setManualStatus, setPackageClient, setPackageService, deleteTag, setPackageWeight } from '../lib/insforge'
import { bumpData } from '../lib/dataVersion'
import { refreshCooldownUntil, refreshPackage } from '../lib/refresh'
import { configApi } from '../lib/config'
import type { PackageDetail, ShipmentStatus, SessionUser } from '../lib/types'
import { Button, ConfirmDialog, DaysBadge, HazmatBadge, IconButton, inputCls, Spinner, StatusPill } from './ui'
import ClientSearch from './ui/ClientSearch'

const INVOICE_STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Borrador',
  ISSUED: 'Emitida',
  PARTIAL: 'Parcial',
  PAID: 'Pagada',
  VOID: 'Anulada',
}

export default function ShipmentDetail({
  guia,
  user,
  onClose,
  onDeleted,
  onChanged,
}: {
  guia: string
  user: SessionUser
  onClose: () => void
  /** Called after a successful soft delete so the parent list can refresh. */
  onDeleted?: () => void
  /** Called after any data mutation (refresh, status change) so the parent can refresh. */
  onChanged?: () => void
}) {
  const [d, setD] = useState<PackageDetail | null>(null)
  // Active invoice link from the Worker: RLS is default-deny on `invoices`, so the
  // PostgREST embed on the package is always null and the invoice button vanished.
  const [invoiceLink, setInvoiceLink] = useState<{ invoiceId: string; status: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [photoOpen, setPhotoOpen] = useState(false)
  const [photoUrl, setPhotoUrl] = useState<string | null>(null)
  const photoUrlRef = useRef<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [cooldownUntil, setCooldownUntil] = useState(() => refreshCooldownUntil(guia))
  const [now, setNow] = useState(() => Date.now())

  const [newStatus, setNewStatus] = useState('')
  const [statusNote, setStatusNote] = useState('')
  const [tagLabel, setTagLabel] = useState('')
  const [tagValue, setTagValue] = useState('')
  const [noteBody, setNoteBody] = useState('')
  const [weightInput, setWeightInput] = useState('')
  const [showInvoice, setShowInvoice] = useState(false)
  const [viewInvoiceId, setViewInvoiceId] = useState<string | null>(null)
  // Agencies with is_scrapable = false work manual-only: no re-scrape affordance.
  // Fail closed: mientras /api/config/info no responda, el scraping se asume
  // APAGADO — ni el bloque de Cargotrack ni las etiquetas scrapeadas se muestran.
  const [scrapable, setScrapable] = useState(false)
  const [currency, setCurrency] = useState<'USD' | 'NIO'>('USD')
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [invoiceInfo, setInvoiceInfo] = useState<{ fiscalYear: number; invoiceNumber: number; status: string } | null>(null)
  /** Flexible pricing: the package's current tariff + charge (same resolver as creation). */
  const [flexible, setFlexible] = useState(false)
  const [pricing, setPricing] = useState<{
    pricingKind: 'weight' | 'fixed'
    cardName: string
    customerCharge: number
    customerRate?: number
    quantity: number
    currency: 'USD' | 'NIO'
    providerCost?: number
    grossProfit?: number
  } | null>(null)
  const [pricingLoading, setPricingLoading] = useState(false)

  useEffect(() => {
    let alive = true
    configApi
      .info()
      .then((info) => {
        if (!alive) return
        setScrapable(info.isScrapable)
        setCurrency(info.currency)
      })
      .catch(() => {})
    configApi
      .features?.()
      .then((f) => alive && setFlexible(!!f.flexiblePricing))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  // Current tariff for this package: the Worker resolves it with the same order
  // as creation (explicit card → client assignment → org default), so the detail
  // shows the card and charge the invoice will use. Costs stay finance-only.
  useEffect(() => {
    if (!d || !flexible) {
      setPricing(null)
      return
    }
    const isFixed = d.pkg.pricing_kind === 'fixed'
    const weight = d.pkg.effective_weight_lb
    if (!isFixed && !(weight != null && weight > 0)) {
      setPricing(null)
      return
    }
    let alive = true
    setPricingLoading(true)
    void (async () => {
      try {
        const p = await billingApi.pricingPreview({
          serviceType: (d.pkg.effective_service_type ?? d.pkg.service_type) === 'maritimo' ? 'maritimo' : 'aereo',
          pricingKind: isFixed ? 'fixed' : 'weight',
          clientId: d.pkg.client_id ?? null,
          rateCardId: isFixed ? d.pkg.rate_card_id ?? null : null,
          weightLb: isFixed ? null : weight,
        })
        if (!alive) return
        setPricing({
          pricingKind: p.pricingKind,
          cardName: p.cardName,
          customerCharge: p.customerCharge,
          customerRate: p.customerRate,
          quantity: p.quantity,
          currency: p.currency,
          providerCost: p.providerCost,
          grossProfit: p.grossProfit,
        })
      } catch {
        if (alive) setPricing(null)
      } finally {
        if (alive) setPricingLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [d, flexible])

  const weightLb = Number(weightInput.replace(',', '.'))
  const weightValid = weightInput.trim() !== '' && Number.isFinite(weightLb) && weightLb > 0
  const canWrite = user.role === 'admin' || user.role === 'staff'
  const canBill = user.role === 'admin' || user.role === 'billing'
  const canRefresh = user.role === 'admin' && scrapable
  const isAdmin = user.role === 'admin'

  const linkedInvoiceId =
    invoiceLink?.invoiceId ?? d?.pkg.invoice_packages?.find((ip) => ip.active)?.invoice_id ?? null

  useEffect(() => {
    const pkgId = d?.pkg.id
    if (!pkgId) {
      setInvoiceLink(null)
      return
    }
    let alive = true
    billingApi
      .invoiceLinks([pkgId])
      .then(({ links }) => {
        if (!alive) return
        const link = links[0]
        setInvoiceLink(link ? { invoiceId: link.invoiceId, status: link.status } : null)
      })
      .catch(() => alive && setInvoiceLink(null))
    return () => {
      alive = false
    }
  }, [d?.pkg.id])

  async function handleInvoiceClick() {
    if (!linkedInvoiceId) {
      setShowInvoice(true)
      return
    }
    try {
      const inv = await billingApi.getInvoice(linkedInvoiceId)
      if (inv.status === 'DRAFT' && !inv.closedAt) {
        setShowInvoice(true)
      } else {
        setViewInvoiceId(linkedInvoiceId)
      }
    } catch {
      setViewInvoiceId(linkedInvoiceId)
    }
  }

  async function load() {
    setLoading(true)
    try {
      const det = await getPackageDetail(guia, user.role === 'admin' ? undefined : user.agency)
      setD(det)
      if (!det) setErr('No se encontró el paquete.')
      // Provider photos are proxied through the worker (blob URL) because the
      // panel CSP blocks *.cargotrack.net in img-src.
      const url = det?.pkg.photo_ref ? await configApi.proxyPhotoUrl(det.pkg.photo_ref) : null
      if (photoUrlRef.current) {
        URL.revokeObjectURL(photoUrlRef.current)
        photoUrlRef.current = null
      }
      if (url) photoUrlRef.current = url
      setPhotoUrl(url)
    } catch {
      setErr('Error al cargar el detalle.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    return () => {
      if (photoUrlRef.current) {
        URL.revokeObjectURL(photoUrlRef.current)
        photoUrlRef.current = null
      }
    }
  }, [guia])

  // El input se re-siembra con el valor del servidor tras cada carga del detalle.
  useEffect(() => {
    // Se siembra con el peso EFECTIVO (override del staff si existe) — editar de
    // nuevo fijará el override actualizado.
    setWeightInput(d?.pkg.effective_weight_lb != null ? String(d.pkg.effective_weight_lb) : '')
  }, [d?.pkg.effective_weight_lb, guia])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (photoOpen) setPhotoOpen(false)
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, photoOpen])

  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setErr(null)
    try {
      await fn()
      await load()
      onChanged?.()
    } catch (e) {
      setErr((e as Error)?.message ?? 'La acción falló.')
    } finally {
      setBusy(false)
    }
  }

  // Countdown while a guia is on the server-side refresh cooldown (5 min).
  useEffect(() => {
    if (cooldownUntil <= Date.now()) return
    const t = setInterval(() => {
      setNow(Date.now())
      if (Date.now() >= cooldownUntil) {
        setCooldownUntil(0)
        clearInterval(t)
      }
    }, 1000)
    return () => clearInterval(t)
  }, [cooldownUntil])

  const cooldownLeft = Math.max(0, Math.ceil((cooldownUntil - now) / 1000))
  const cooldownLabel = cooldownLeft > 60 ? `${Math.ceil(cooldownLeft / 60)} min` : `${cooldownLeft} s`

  async function runRefresh() {
    if (busy || refreshing || cooldownLeft > 0) return
    setRefreshing(true)
    setErr(null)
    try {
      const out = await refreshPackage(guia)
      if (!out.ok) {
        setErr(out.message ?? 'No se pudo actualizar el paquete.')
      } else {
        await load()
        onChanged?.()
      }
      setCooldownUntil(refreshCooldownUntil(guia))
      setNow(Date.now())
    } catch {
      setErr('No se pudo actualizar el paquete.')
    } finally {
      setRefreshing(false)
    }
  }

  function copyTracking(tracking: string) {
    navigator.clipboard?.writeText(tracking)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  /** Opens the delete confirmation, resolving the linked invoice info when present. */
  function openDelete() {
    setInvoiceInfo(null)
    if (linkedInvoiceId && canBill) {
      billingApi
        .getInvoice(linkedInvoiceId)
        .then((inv) => setInvoiceInfo({ fiscalYear: inv.fiscalYear, invoiceNumber: inv.invoiceNumber, status: inv.status }))
        .catch(() => setInvoiceInfo(null))
    }
    setDeleteOpen(true)
  }

  async function confirmDelete() {
    if (!d) return
    setDeleteBusy(true)
    setErr(null)
    try {
      await deletePackage(d.pkg.almacen_id)
      setDeleteOpen(false)
      onDeleted?.()
      onClose()
    } catch (e) {
      setErr((e as Error)?.message ?? 'No se pudo eliminar el paquete.')
    } finally {
      setDeleteBusy(false)
    }
  }

  const step = d ? PIPELINE_STEP[d.pkg.effective_status as ShipmentStatus] : 0
  const providerBase = d?.pkg.providers?.base_url?.replace(/\/$/, '')
  const providerCode = d?.pkg.providers?.code
  // #1 Provider detail: same engine host + the agent warehouse detail page (by guia).
  const providerUrl = providerBase ? `${providerBase}/appl2.0/agent/whs_detail.asp?id=${guia}` : null
  // #2 Public tracking: same Cargotrack host + m/track.asp — it accepts the tracking
  // number as a GET query (?track=…&action2=process verified to return the result
  // page) so no client-side form simulation is needed. Only shown with a number.
  const trackUrl = providerBase && d?.pkg.tracking_number
    ? `${providerBase}/m/track.asp?track=${encodeURIComponent(d.pkg.tracking_number)}`
    : null
  // #3 Third-party parcel aggregator (always available; last, contrasting color).
  const parcelUrl = d?.pkg.tracking_number
    ? `https://parcelsapp.com/en/tracking/${encodeURIComponent(d.pkg.tracking_number)}`
    : null
  // Short provider label for the buttons ("Global Connection" → "GC") — the label
  // the client asked the first button to show.
  const shortProviderLabel = providerCode === 'global_connection' ? 'GC' : providerLabel(providerCode)

  // Rate override display: name is resolved from the config module (staff is pinned
  // to their own agency server-side); viewer never sees billing data at all.
  const [overrideName, setOverrideName] = useState<string | null>(null)
  useEffect(() => {
    const overrideId = d?.pkg.rate_override_id
    if (!overrideId) {
      setOverrideName(null)
      return
    }
    let alive = true
    configApi
      .listRates()
      .then(({ tables }) => {
        if (!alive) return
        setOverrideName(tables.find((t) => t.id === overrideId)?.name ?? null)
      })
      .catch(() => {
        if (alive) setOverrideName(null)
      })
    return () => {
      alive = false
    }
  }, [d?.pkg.rate_override_id])

  return (
    <div
      class="fixed inset-0 z-50 flex justify-end bg-black/40"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Detalle del envío ${guia}`}
    >
      <div
        class="scroll-thin h-full w-full max-w-2xl overflow-y-auto bg-neutral-bg shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div class="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-gray-100 bg-white px-5 py-4">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="text-xs font-medium uppercase tracking-wide text-gray-400">Guía</span>
              <span class="text-xl font-bold tracking-tight text-secondary">{guia}</span>
            </div>
            {d?.pkg.tracking_number && (
              <button
                onClick={() => copyTracking(d.pkg.tracking_number as string)}
                class="mt-0.5 flex items-center gap-1 truncate font-mono text-xs text-gray-400 hover:text-gray-600"
                title="Copiar número de tracking"
              >
                {copied ? <Check class="h-3 w-3 text-green-600" /> : <Copy class="h-3 w-3" />}
                {d.pkg.tracking_number}
              </button>
            )}
            {d?.pkg.rate_override_id && user.role !== 'viewer' && (
              <span class="mt-1 inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 ring-1 ring-inset ring-amber-200">
                <Tag class="h-3 w-3" aria-hidden="true" />
                Tarifa especial{overrideName ? `: ${overrideName}` : ''}
              </span>
            )}
          </div>
          {d && <StatusPill s={d.pkg.effective_status as ShipmentStatus} class="shrink-0" />}
          {canBill && d && (() => {
            const invoiceable = d.pkg.effective_status === 'en_destino' || d.pkg.effective_status === 'entregado'
            const hasInvoice = !!linkedInvoiceId
            const enabled = hasInvoice || invoiceable
            const statusLabels: Record<string, string> = { en_almacen: 'En bodega Miami', parcial: 'Parcial', en_transito: 'En tránsito', en_destino: 'En destino', entregado: 'Entregado', excepcion: 'Excepción', desconocido: 'Desconocido' }
            const tooltip = hasInvoice
              ? 'Ver o editar la factura de este paquete'
              : invoiceable
                ? 'Generar factura para este paquete'
                : `No se puede facturar. Estado actual: ${statusLabels[d.pkg.effective_status] ?? d.pkg.effective_status}. Solo "En destino" o "Entregado".`
            return (
              <button
                type="button"
                onClick={enabled ? handleInvoiceClick : undefined}
                title={tooltip}
                disabled={!enabled}
                class={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${enabled ? 'border-primary/40 bg-primary/5 text-primary hover:bg-primary/15' : 'border-gray-200 bg-gray-50 text-gray-400 cursor-not-allowed'}`}
              >
                <FileText class="h-4 w-4" aria-hidden="true" />
                {hasInvoice ? 'Ver factura' : 'Factura'}
              </button>
            )
          })()}
          <IconButton label="Cerrar" onClick={onClose}>
            <X class="h-4 w-4" aria-hidden="true" />
          </IconButton>
        </div>

        {showInvoice && d && (
          <InvoiceForm
            invoiceId={linkedInvoiceId ?? undefined}
            prefill={linkedInvoiceId ? undefined : {
              // The assigned client is the pricing authority: pass its id so the
              // Worker applies its default rate, and show the canonical name
              // (referencia_name is free text and may not match the client row).
              clientId: d.pkg.client_id ?? undefined,
              clientName: d.pkg.billing_clients?.name?.trim()
                || (cleanName(d.pkg.referencia_name) === '—' ? '' : cleanName(d.pkg.referencia_name)),
              lines: [
                {
                  freightType: (d.pkg.effective_service_type ?? d.pkg.service_type) === 'maritimo' ? 'MAR' : 'AIR',
                  tier: d.pkg.pricing_kind === 'fixed' ? 'FIXED' : 'REGULAR',
                  quantityLbs: d.pkg.pricing_kind === 'fixed' ? 1 : d.pkg.effective_weight_lb ?? 0,
                  guia: d.pkg.almacen_id,
                  tracking: d.pkg.tracking_number ?? null,
                  packageId: d.pkg.id,
                  // Fixed services bill the stored snapshot (one guía = one unit),
                  // never a re-quote by weight. The snapshot also carries the
                  // internal cost, so the summary shows cost/utilidad without
                  // waiting for the pricing preview to resolve.
                  pricingKind: d.pkg.pricing_kind === 'fixed' ? 'fixed' as const : 'weight' as const,
                  customerCharge: d.pkg.pricing_kind === 'fixed' ? d.pkg.customer_charge ?? null : null,
                  customerProfit:
                    d.pkg.pricing_kind === 'fixed' && canBill
                      ? d.pkg.customer_charge != null && d.pkg.provider_cost != null
                        ? Math.round((d.pkg.customer_charge - d.pkg.provider_cost + Number.EPSILON) * 100) / 100
                        : pricing?.grossProfit ?? null
                      : null,
                },
              ],
              packageIds: [d.pkg.id],
            }}
            onClose={() => setShowInvoice(false)}
            onCreated={(view) => {
              setShowInvoice(false)
              // Land on the draft invoice so the operator can review it right
              // away, and reload the package so its "Ver factura" state updates
              // without a manual refresh.
              setViewInvoiceId(view.id)
              void load()
              bumpData('invoices', 'packages')
            }}
          />
        )}

        {viewInvoiceId && (
          <InvoiceDetail
            id={viewInvoiceId}
            canWrite={canBill}
            onClose={() => setViewInvoiceId(null)}
            onChanged={() => bumpData('invoices', 'packages')}
          />
        )}

        {loading ? (
          <div class="p-6">
            <Spinner label="Cargando detalle…" />
          </div>
        ) : !d ? (
          <p class="p-6 text-red-600" role="alert">{err}</p>
        ) : (
          <div class="space-y-5 p-5">
            {err && <p class="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{err}</p>}

            {/* Pipeline + at-a-glance */}
            <section class="rounded-xl border border-gray-100 bg-white p-4">
              <div class="mb-4 grid grid-cols-4 gap-1">
                {PIPELINE_STAGES.map((label, i) => {
                  const idx = i + 1
                  const done = step >= idx
                  return (
                    <div key={label} class="text-center">
                      <div class={`h-1.5 rounded-full ${done ? 'bg-primary' : 'bg-gray-100'}`} />
                      <div class={`mt-1.5 text-[11px] ${done ? 'font-medium text-secondary' : 'text-gray-400'}`}>
                        {label}
                      </div>
                    </div>
                  )
                })}
              </div>
              <div class="flex flex-wrap items-center gap-4 border-t border-gray-100 pt-3 text-sm">
                <span class="flex items-center gap-1.5 font-medium text-gray-800">
                  {cleanName(d.pkg.referencia_name)}
                  {isHazmat(d.pkg.referencia_name) && <HazmatBadge />}
                </span>
                <span class="flex items-center gap-1.5 text-gray-600">
                  {(d.pkg.effective_service_type ?? d.pkg.service_type) === 'maritimo' ? (
                    <Anchor class="h-4 w-4 text-navy" aria-hidden="true" />
                  ) : (
                    <Plane class="h-4 w-4 text-primary" aria-hidden="true" />
                  )}
                  {(d.pkg.effective_service_type ?? d.pkg.service_type) === 'maritimo' ? 'Marítimo' : 'Aéreo'} {officeFlag(d.pkg.origin_office)}
                </span>
                {/* Tariff that prices this package — a fixed-fee service must never
                    look like a plain air/sea package. Weight gets a bright badge
                    too, plus the card name and charge the invoice will use. */}
                <span
                  class={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${
                    d.pkg.pricing_kind === 'fixed'
                      ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                      : 'bg-sky-50 text-sky-700 ring-sky-200'
                  }`}
                  title="Tipo de tarifa con la que se cobra el paquete"
                >
                  {(() => {
                    const fixed = d.pkg.pricing_kind === 'fixed'
                    // Weight shows the unit price that prices the package (per lb),
                    // not the total; the total lives in the charge summary below.
                    const rate = pricing?.customerRate ?? (fixed ? d.pkg.customer_charge ?? null : d.pkg.customer_rate ?? null)
                    const unit = d.pkg.customer_unit ?? 'lb'
                    const parts = [fixed ? 'Cuota fija' : 'Por peso']
                    if (pricing?.cardName) parts.push(pricing.cardName)
                    if (rate != null && user.role !== 'viewer') {
                      parts.push(fixed ? `${fmtMoney(rate, pricing?.currency ?? currency)} por carga` : `${fmtMoney(rate, pricing?.currency ?? currency)}/${unit}`)
                    }
                    return parts.join(' · ')
                  })()}
                </span>
                <span class="flex items-center gap-1.5 text-gray-600">
                  <Package class="h-4 w-4 text-gray-400" aria-hidden="true" />
                  {/* 1 pza es redundante junto al peso — solo se muestra a partir de 2. */}
                  {d.pkg.pieces != null && d.pkg.pieces > 1 && (
                    <>
                      {d.pkg.pieces} pzs
                      <span class="text-gray-300" aria-hidden="true">·</span>
                    </>
                  )}
                  {d.pkg.effective_weight_lb != null ? (
                    <span class="font-medium tabular-nums text-gray-800">{d.pkg.effective_weight_lb} lb{d.pkg.weight_override_lb != null && <span class="ml-1 text-[10px] font-normal text-gray-400">(fijado a mano)</span>}</span>
                  ) : (
                    <span
                      class="italic text-gray-400"
                      title={scrapable ? 'Cargotrack no devolvió peso para este paquete' : undefined}
                    >
                      peso sin dato
                    </span>
                  )}
                </span>
                <span class="text-gray-500">{providerLabel(d.pkg.providers?.code)}</span>
              </div>
              {d.pkg.received_at && (
                <div
                  class="mt-3 flex flex-wrap items-center gap-2 border-t border-gray-100 pt-3 text-sm text-gray-600"
                  title="Fecha en que se recibió el paquete en la bodega de Miami (primer evento)"
                >
                  <span class="text-xs font-medium uppercase tracking-wide text-gray-400">Recibido en Miami</span>
                  <span class="font-medium text-gray-800">{fmtDate(d.pkg.received_at)}</span>
                  {d.pkg.effective_status !== 'entregado' &&
                    daysAgo(d.pkg.received_at) !== null && <DaysBadge days={daysAgo(d.pkg.received_at) as number} />}
                </div>
              )}
              {(d.pkg.photo_ref || providerUrl || trackUrl || parcelUrl) && (
                <div class="mt-3 flex flex-wrap items-center gap-4 border-t border-gray-100 pt-3 text-sm">
                  {d.pkg.photo_ref && (
                    <button
                      type="button"
                      onClick={() => setPhotoOpen(true)}
                      class="flex items-center gap-1.5 text-gray-600 hover:text-primary"
                    >
                      <img src={photoUrl ?? undefined} alt="Foto del paquete" class="h-8 w-8 rounded object-cover ring-1 ring-gray-200" />
                      🖼️ Ver foto
                    </button>
                  )}
                  {providerUrl && (
                    <a
                      href={providerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-primary-dark hover:shadow"
                      title={`Abrir detalle en ${providerLabel(providerCode)}`}
                    >
                      <ExternalLink class="h-3.5 w-3.5" aria-hidden="true" />
                      Ver en {shortProviderLabel}
                    </a>
                  )}
                  {trackUrl && (
                    <a
                      href={trackUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-primary-dark hover:shadow"
                      title="Abrir el seguimiento público del proveedor con este tracking"
                    >
                      <Radar class="h-3.5 w-3.5" aria-hidden="true" />
                      Track
                    </a>
                  )}
                  {parcelUrl && (
                    <a
                      href={parcelUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      class="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-l from-[#2980b9] to-[#2EB187] px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-opacity hover:opacity-90"
                      title="Rastrear en el agregador de paqueterías Parcel"
                    >
                      <Package class="h-3.5 w-3.5" aria-hidden="true" />
                      Rastrear en Parcel
                    </a>
                  )}
                </div>
              )}
              {d.pkg.description && <p class="mt-3 text-sm text-gray-600">{d.pkg.description}</p>}
              {d.pkg.manual_status && (
                <p class="mt-3 rounded-lg bg-orange-50 px-3 py-2 text-xs text-orange-800">
                  Estado fijado manualmente: <b>{statusLabel(d.pkg.manual_status)}</b> por {d.pkg.manual_status_by ?? '—'} ·{' '}
                  {fmtDateTime(d.pkg.manual_status_at)}
                  {d.pkg.manual_status_note ? ` · ${d.pkg.manual_status_note}` : ''}
                </p>
              )}
            </section>

            {/* Actions */}
            {canWrite && (
              <section class="rounded-xl border-l-4 border-primary bg-white p-4 shadow-sm">
                <h3 class="mb-3 text-sm font-semibold text-secondary">Acciones</h3>
                <div class="space-y-4">
                  <div>
                    <div class="mb-1 text-xs font-medium text-gray-500">Peso (lb)</div>
                    <div class="flex flex-wrap items-center gap-2">
                      <input
                        class={`${inputCls} w-28`}
                        inputmode="decimal"
                        placeholder="0.0"
                        value={weightInput}
                        onInput={(e) => setWeightInput((e.target as HTMLInputElement).value)}
                      />
                      <Button
                        variant="ghost"
                        disabled={busy || !weightValid}
                        onClick={() => run(() => setPackageWeight(guia, weightLb))}
                      >
                        <Check class="h-4 w-4" aria-hidden="true" /> Guardar peso
                      </Button>
                      <span class="text-xs text-gray-400">
                        Actual: {d.pkg.effective_weight_lb != null ? `${d.pkg.effective_weight_lb} lb` : 'sin dato'}
                      </span>
                    </div>
                  </div>

                  {canRefresh && (
                    <div>
                      <div class="mb-1 text-xs font-medium text-gray-500">Datos de Cargotrack</div>
                      <div class="flex flex-wrap items-center gap-2">
                        <Button
                          variant="ghost"
                          disabled={busy || refreshing || cooldownLeft > 0}
                          onClick={runRefresh}
                        >
                          <RefreshCw class={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
                          {refreshing
                            ? 'Actualizando…'
                            : cooldownLeft > 0
                              ? `Refrescar en ${cooldownLabel}`
                              : 'Refrescar ahora'}
                        </Button>
                        <span class="text-xs text-gray-400">
                          Actualiza el paquete en Cargotrack (máx. 1 vez cada 5 min)
                        </span>
                      </div>
                    </div>
                  )}

                  <div>
                    <div class="mb-1 text-xs font-medium text-gray-500">Cambiar estado</div>
                    <div class="flex flex-wrap gap-2">
                      <select class={inputCls} value={newStatus} onChange={(e) => setNewStatus((e.target as HTMLSelectElement).value)}>
                        <option value="">Seleccionar…</option>
                        {STATUS_ORDER.map((s) => (
                          <option key={s} value={s}>
                            {STATUS_LABEL[s]}
                          </option>
                        ))}
                      </select>
                      <input
                        class={`${inputCls} flex-1`}
                        placeholder="Nota (opcional)"
                        value={statusNote}
                        onInput={(e) => setStatusNote((e.target as HTMLInputElement).value)}
                      />
                      <Button
                        disabled={busy || !newStatus}
                        onClick={() => run(() => setManualStatus(guia, newStatus, statusNote || undefined))}
                      >
                        <CheckCircle2 class="h-4 w-4" aria-hidden="true" /> Aplicar
                      </Button>
                    </div>
                  </div>

                  <div>
                    <div class="mb-1 text-xs font-medium text-gray-500">Cliente (billing)</div>
                    <div class="flex flex-wrap items-center gap-2">
                      {d.pkg.client_id && (
                        <span class="rounded-full bg-navy/10 px-2.5 py-1 text-xs font-medium text-navy">
                          {d.pkg.billing_clients?.name ?? 'Cliente asignado'}
                        </span>
                      )}
                      <ClientSearch
                        value={d.pkg.client_id ? (d.pkg.billing_clients?.name ?? '') : ''}
                        onSelect={(c) => run(() => setPackageClient(guia, c.id || null))}
                        placeholder="Buscar cliente para asignar…"
                        disabled={busy}
                        class="flex-1 min-w-[200px]"
                      />
                      {d.pkg.client_id && (
                        <Button
                          variant="ghost"
                          disabled={busy}
                          onClick={() => run(() => setPackageClient(guia, null))}
                        >
                          Quitar
                        </Button>
                      )}
                    </div>
                  </div>

                  <div>
                    <div class="mb-1 text-xs font-medium text-gray-500">Tipo de servicio</div>
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="text-sm text-gray-600">
                        Actual: {d.pkg.effective_service_type === 'maritimo' ? 'Marítimo' : d.pkg.effective_service_type === 'aereo' ? 'Aéreo' : 'Sin definir'}
                        {d.pkg.service_type_override && (
                          <span class="ml-1 text-xs text-orange-600">(fijado manualmente)</span>
                        )}
                      </span>
                      <select
                        class={inputCls}
                        value={d.pkg.service_type_override ?? ''}
                        onChange={(e) => run(() => setPackageService(guia, (e.target as HTMLSelectElement).value || null))}
                        disabled={busy}
                      >
                        <option value="">Base ({d.pkg.effective_service_type === 'maritimo' ? 'Marítimo' : d.pkg.effective_service_type === 'aereo' ? 'Aéreo' : 'sin definir'})</option>
                        <option value="aereo">Aéreo</option>
                        <option value="maritimo">Marítimo</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <div class="mb-1 text-xs font-medium text-gray-500">Agregar etiqueta</div>
                    <div class="flex flex-wrap gap-2">
                      <input class={inputCls} placeholder="Etiqueta" value={tagLabel} onInput={(e) => setTagLabel((e.target as HTMLInputElement).value)} />
                      <input class={`${inputCls} flex-1`} placeholder="Valor (opcional)" value={tagValue} onInput={(e) => setTagValue((e.target as HTMLInputElement).value)} />
                      <Button
                        variant="ghost"
                        disabled={busy || !tagLabel}
                        onClick={() => run(async () => { await addTag(guia, tagLabel, tagValue || undefined); setTagLabel(''); setTagValue('') })}
                      >
                        <Tag class="h-4 w-4" aria-hidden="true" /> Agregar
                      </Button>
                    </div>
                  </div>

                  <div>
                    <div class="mb-1 text-xs font-medium text-gray-500">Nota interna</div>
                    <div class="flex gap-2">
                      <textarea
                        class={`${inputCls} flex-1`}
                        rows={2}
                        placeholder="Escribe una nota interna…"
                        value={noteBody}
                        onInput={(e) => setNoteBody((e.target as HTMLTextAreaElement).value)}
                      />
                      <Button
                        variant="ghost"
                        disabled={busy || !noteBody.trim()}
                        onClick={() => run(async () => { await addNote(guia, noteBody.trim()); setNoteBody('') })}
                      >
                        <StickyNote class="h-4 w-4" aria-hidden="true" /> Guardar
                      </Button>
                    </div>
                  </div>

                </div>
              </section>
            )}

            {/* Current charge summary — same component as creation/invoicing, right
                below the actions and above the internal details. */}
            {flexible && user.role !== 'viewer' && (pricingLoading || pricing || d.pkg.customer_charge != null) && (
              <ChargeSummary
                loading={pricingLoading}
                cardName={pricing?.cardName ?? (d.pkg.pricing_kind === 'fixed' ? 'Cuota fija' : null)}
                quantityLabel={
                  d.pkg.pricing_kind === 'fixed'
                    ? '1 guía'
                    : pricing
                      ? `${pricing.quantity} lb × ${fmtMoney(pricing.customerRate ?? 0, pricing.currency)}`
                      : null
                }
                customerCharge={pricing?.customerCharge ?? d.pkg.customer_charge ?? null}
                currency={pricing?.currency ?? currency}
                unitLabel={d.pkg.pricing_kind === 'fixed' ? 'por guía' : 'total'}
                providerCost={canBill ? pricing?.providerCost : undefined}
                profit={canBill ? pricing?.grossProfit : undefined}
                canSeeCosts={canBill}
                note="Cálculo con la tarifa vigente. La factura guarda el cobro al crearla."
              />
            )}

            {/* Internal details (secondary, collapsed by default) */}
            <details class="rounded-xl border border-gray-100 bg-white p-4">
              <summary class="cursor-pointer select-none text-sm font-medium text-gray-500">Detalles internos</summary>
              <dl class="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-gray-100 pt-3 text-sm">
                <Fact k="Casillero" v={d.pkg.casillero} />
                <Fact k="Referencia" v={d.pkg.referencia_name} />
                <Fact k="Cliente" v={d.pkg.billing_clients?.name ?? d.pkg.client_id ?? null} />
                <Fact k="Remitente" v={d.pkg.remitente} />
                <Fact k="Valor declarado" v={d.pkg.declared_value} />
                <Fact k="Dimensiones" v={d.pkg.dimensions} />
                <Fact k="Peso (lb)" v={d.pkg.weight_lb ?? 'Sin dato'} />
                <Fact k="Volumen (cf)" v={d.pkg.volume_cf} />
                <Fact k="Origen" v={d.pkg.origin_office} />
                <Fact k="Destino" v={d.pkg.dest_office} />
                <Fact k="Estado del proveedor" v={statusLabel(d.pkg.status)} />
                <Fact k="Recibido" v={fmtDate(d.pkg.received_at)} />
                {scrapable && <Fact k="Actualizado" v={fmtDateTime(d.pkg.scraped_at)} />}
              </dl>
            </details>

            {/* Internal tags + notes */}
            <section class="rounded-xl border border-gray-100 bg-white p-4">
              <h3 class="mb-3 flex items-center gap-1.5 text-sm font-semibold text-secondary">
                <Tag class="h-4 w-4 text-gray-400" aria-hidden="true" /> Etiquetas y notas internas
              </h3>
              <div class="mb-3 flex flex-wrap gap-2">
                {d.tags.length === 0 && <span class="text-sm text-gray-400">Sin etiquetas.</span>}
                {d.tags.map((t) => (
                  <span key={t.id} class="inline-flex items-center gap-1 rounded-full bg-navy/10 px-2.5 py-1 text-xs font-medium text-navy">
                    {t.label}
                    {t.value ? `: ${t.value}` : ''}
                    {canWrite && (
                      <button
                        type="button"
                        aria-label={`Quitar etiqueta ${t.label}`}
                        title="Quitar etiqueta"
                        disabled={busy}
                        onClick={() => run(() => deleteTag(guia, t.label, t.value || undefined))}
                        class="text-navy/50 transition-colors hover:text-red-600"
                      >
                        <X class="h-3 w-3" aria-hidden="true" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
              <ul class="space-y-2">
                {d.notes.map((n) => (
                  <li key={n.id} class="rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-700">
                    {n.body}
                    <span class="block text-xs text-gray-400">
                      {n.created_by ?? '—'} · {fmtDateTime(n.created_at)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            {/* Timeline */}
            <section class="rounded-xl border border-gray-100 bg-white p-4">
              <h3 class="mb-3 text-sm font-semibold text-secondary">Historial de eventos</h3>
              {d.events.length === 0 ? (
                <p class="text-sm text-gray-400">Sin eventos.</p>
              ) : (
                <ol class="ml-1 space-y-4 border-l-2 border-gray-100 pl-4">
                  {d.events.map((e, i) => (
                    <li key={e.id} class="relative text-sm">
                      <span
                        class={`absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full ${
                          i === d.events.length - 1 ? 'bg-primary' : 'bg-gray-300'
                        }`}
                      />
                      <div class="text-gray-800">{e.description ?? '—'}</div>
                      <div class="text-xs text-gray-400">
                        {fmtDateTime(e.occurred_at)} {e.office ? `· ${e.office}` : ''}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            {/* Provider notes */}
            {d.providerNotes.length > 0 && (
              <section class="rounded-xl border border-gray-100 bg-white p-4">
                <h3 class="mb-3 text-sm font-semibold text-secondary">Notas del proveedor</h3>
                <ul class="space-y-2">
                  {d.providerNotes.map((n) => (
                    <li key={n.id} class="rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-700">
                      {n.body}
                      <span class="block text-xs text-gray-400">
                        {n.author ?? '—'} · {n.noted_at ?? ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* Zona de riesgo — pane propio, siempre al final */}
            {canWrite && (
              <section class="rounded-xl border border-red-100 bg-white p-4">
                <h3 class="mb-3 text-sm font-semibold text-red-600">Zona de riesgo</h3>
                <p class="mb-3 text-xs text-gray-500">
                  El paquete queda oculto de todas las vistas operativas (borrado lógico, nunca físico).
                </p>
                <Button variant="danger" onClick={openDelete} disabled={busy}>
                  <Trash2 class="h-4 w-4" aria-hidden="true" /> Eliminar paquete
                </Button>
              </section>
            )}
          </div>
        )}
      </div>

      {photoOpen && d?.pkg.photo_ref && (
        <div class="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4" onClick={() => setPhotoOpen(false)}>
          <button
            type="button"
            aria-label="Cerrar"
            onClick={() => setPhotoOpen(false)}
            class="absolute right-4 top-4 rounded-lg p-2 text-white hover:bg-white/10"
          >
            <X class="h-5 w-5" aria-hidden="true" />
          </button>
          <img
            src={photoUrl ?? undefined}
            alt="Foto del paquete"
            class="max-h-full max-w-full rounded-lg object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={confirmDelete}
        title="Eliminar paquete"
        message={
          <div class="space-y-3">
            <p class="text-sm font-semibold text-red-700">
              Vas a eliminar el paquete «{d?.pkg.almacen_id}». Esta acción no tiene vuelta atrás.
            </p>
            <ul class="space-y-1 text-sm text-gray-600">
              <li>
                Guía: <span class="font-mono text-xs text-gray-500">{d?.pkg.almacen_id}</span>
              </li>
              {d?.pkg.tracking_number && (
                <li>
                  Tracking: <span class="font-mono text-xs text-gray-500">{d.pkg.tracking_number}</span>
                </li>
              )}
              <li>
                Cliente: <span class="font-medium text-gray-800">{cleanName(d?.pkg.referencia_name)}</span>
              </li>
              <li>Eventos: {d?.events.length ?? 0}</li>
              <li>Notas internas: {d?.notes.length ?? 0}</li>
              <li>Etiquetas: {d?.tags.length ?? 0}</li>
              <li>Notas del proveedor: {d?.providerNotes.length ?? 0}</li>
              {linkedInvoiceId && (
                <li>
                  Factura relacionada:{' '}
                  <span class="font-mono text-xs text-gray-500">
                    {invoiceInfo ? `${invoiceInfo.fiscalYear}-${invoiceInfo.invoiceNumber} · ${INVOICE_STATUS_LABEL[invoiceInfo.status] ?? invoiceInfo.status}` : canBill ? 'Cargando…' : 'Sí'}
                  </span>
                </li>
              )}
            </ul>
          </div>
        }
        confirmLabel="Eliminar"
        loading={deleteBusy}
      />
    </div>
  )
}

function Fact({ k, v }: { k: string; v: unknown }) {
  const val = v === null || v === undefined || v === '' ? '—' : String(v)
  return (
    <div>
      <dt class="text-xs text-gray-400">{k}</dt>
      <dd class="text-gray-700">{val}</dd>
    </div>
  )
}

import { createClient } from '@supabase/supabase-js'
import { customerApi } from './customer'
import { foldAccents } from './format'
import type { Evt, Note, PackageDetail, Pkg, Provider, ProviderNote, SessionUser, ShipmentStatus, Stats, Tag } from './types'

// Supabase project URL + publishable key. They are baked into the static build,
// so a deploy with the wrong values ships a panel that cannot log in — the
// cut-over checklist rebuilds the panel after setting both.
const baseUrl = import.meta.env.PUBLIC_SUPABASE_URL as string
const publishableKey = import.meta.env.PUBLIC_SUPABASE_PUBLISHABLE_KEY as string

export const supabase = createClient(baseUrl, publishableKey)

// Lightweight column set for the list view (skip heavy/internal-only fields).
const LIST_COLS =
  'id,almacen_id,organization_id,tracking_number,status,manual_status,effective_status,service_type,service_type_override,effective_service_type,weight_lb,weight_override_lb,effective_weight_lb,pieces,origin_office,dest_office,referencia_name,client_id,billing_clients(name),photo_ref,received_at,last_event_at,scraped_at,provider_id,pricing_kind,customer_charge,customer_unit,pricing_currency,rate_card_id,providers(code,name,base_url),invoice_packages(invoice_id,active,invoices(status))'

// ── Auth (Supabase GoTrue) ──────────────────────────────────────────────────────
export async function signIn(email: string, password: string): Promise<void> {
  const { error } = await supabase.auth.signInWithPassword({ email, password })
  if (error) throw error
}

export async function signOut(): Promise<void> {
  await supabase.auth.signOut()
}

/**
 * Step 1 of self-service reset: sends a recovery code. The "Reset password"
 * email template must include {{ .Token }} — Supabase emails a 6-digit token.
 */
export async function sendPasswordReset(email: string): Promise<void> {
  const { error } = await supabase.auth.resetPasswordForEmail(email)
  if (error) throw error
}

/** Step 2: verifies the recovery code and sets the new password. */
export async function completePasswordReset(email: string, otp: string, newPassword: string): Promise<void> {
  const { error: verifyError } = await supabase.auth.verifyOtp({ email, token: otp, type: 'recovery' })
  if (verifyError) throw verifyError
  const { error } = await supabase.auth.updateUser({ password: newPassword })
  if (error) throw error
}

/** Resolves the signed-in user + their staff role from app_users (RLS-gated). Null if not staff. */
export async function currentUser(): Promise<SessionUser | null> {
  const { data, error } = await supabase.auth.getUser()
  if (error || !data?.user) return null
  const { data: row } = await supabase
    .from('app_users')
    .select('role,name,email,active,agency')
    .eq('id', data.user.id)
    .maybeSingle()
  if (!row || row.active === false) return null
  // agency is an FK to agencies.slug (validated server-side); no client-side allowlist.
  return { id: data.user.id, email: row.email ?? data.user.email, role: row.role, name: row.name, agency: row.agency ?? 'hit' }
}

// ── Reads ─────────────────────────────────────────────────────────────────────
export async function getStats(organizationId?: string, from?: string, to?: string, status?: string): Promise<Stats> {
  const args: Record<string, string> = {}
  if (organizationId) args.p_org = organizationId
  if (from) args.p_from = from
  if (to) args.p_to = to
  if (status) args.p_status = status
  const { data, error } = await supabase.rpc('dashboard_stats', args)
  if (error) throw error
  return (data as Stats) ?? { total: 0, by_status: {}, by_provider: {}, last_scraped: {}, delivered_30d: 0 }
}

// Providers are tenant-scoped via the provider_agencies junction (M:N): a user only
// sees the providers linked to their own agency. providers.organization_id is deprecated.
export interface AgencyProvider extends Provider {
  /** Junction flag: this is the agency's default provider for create_package. */
  isDefault: boolean
}

export async function getProviders(agency?: string): Promise<AgencyProvider[]> {
  if (!agency) {
    const { data, error } = await supabase.from('providers').select('id,code,name').order('code')
    if (error) throw error
    return ((data as Provider[] | null) ?? []).map((p) => ({ ...p, isDefault: false }))
  }
  const { data, error } = await supabase
    .from('provider_agencies')
    .select('is_default,providers(id,code,name)')
    .eq('agency_slug', agency)
  if (error) throw error
  // PostgREST returns a to-one embed as an object per junction row.
  const rows = (data ?? []) as unknown as { providers: Provider | null; is_default: boolean | null }[]
  return rows
    .map((r) => (r.providers ? { ...r.providers, isDefault: r.is_default ?? false } : null))
    .filter((p): p is AgencyProvider => !!p)
    .sort((a, b) => a.code.localeCompare(b.code))
}

export interface ListFilters {
  search?: string
  providerId?: string
  providerIds?: string[] // multi-select (Reports); takes precedence over providerId
  status?: string
  statuses?: string[] // multi-select (Reports); takes precedence over status
  service?: string
  services?: string[] // multi-select (Reports); takes precedence over service
  from?: string
  to?: string
  sortCol?: string
  ascending?: boolean
  page?: number
  pageSize?: number
  organizationId?: string  // tenant filter — staff gets pinned; admin/billing can override
  clientId?: string        // filter by assigned client; pass 'null' string for unassigned packages
  tag?: { label: string; value?: string | null } // etiqueta — resuelta a ids antes del IN
  /** Billing kind: legacy rows (null) count as weight, matching the list icon. */
  pricingKind?: 'weight' | 'fixed' | 'volume'
}

export interface ListResult {
  rows: Pkg[]
  count: number
}

/**
 * Does the organization mix billing kinds? The tariff-kind filter only earns
 * its place when there is more than one kind in the list; a weight-only agency
 * would see a select that changes nothing. Two head-only counts, no rows.
 */
export async function pricingKindAvailability(organizationId?: string): Promise<{ mixed: boolean }> {
  const base = () => {
    let q = supabase.from('packages').select('id', { count: 'exact', head: true }).is('deleted_at', null)
    if (organizationId) q = q.eq('organization_id', organizationId)
    return q
  }
  const [{ count: fixedCount, error: fixedErr }, { count: weightCount, error: weightErr }] = await Promise.all([
    base().eq('pricing_kind', 'fixed'),
    base().or('pricing_kind.eq.weight,pricing_kind.is.null'),
  ])
  if (fixedErr || weightErr) throw fixedErr ?? weightErr
  return { mixed: (fixedCount ?? 0) > 0 && (weightCount ?? 0) > 0 }
}

export async function listPackages(f: ListFilters): Promise<ListResult> {
  const page = f.page ?? 1
  const pageSize = f.pageSize ?? 25
  const fromIdx = (page - 1) * pageSize
  const toIdx = fromIdx + pageSize - 1

  let q = supabase.from('packages').select(LIST_COLS, { count: 'exact' })

  // Soft-deleted packages are out of every operational read (RLS also hides them;
  // this explicit filter keeps the query contract visible and independent of RLS).
  q = q.is('deleted_at', null)

  if (f.organizationId) q = q.eq('organization_id', f.organizationId)
  /** Search arms, kept as an expression: two `or=` params in one request make
   *  PostgREST reject the query (PGRST100), so the kind filter must merge in. */
  let searchExpr: string | null = null
  if (f.search && f.search.trim()) {
    // Accent-insensitive PLAIN term (no LIKE bracket classes — they don't match in
    // this cluster). The billing CLIENT name matches through a resolved
    // client_id=in.(...) arm: PostgREST rejects embed filters inside or() (400),
    // so the name is resolved to ids first via the worker search.
    const s = foldAccents(f.search.trim().replace(/[(),*]/g, ''))
    const arms = [
      `almacen_id.ilike.*${s}*`,
      `tracking_number.ilike.*${s}*`,
      `casillero.ilike.*${s}*`,
      `referencia_name.ilike.*${s}*`,
    ]
    try {
      const { rows } = await customerApi.list({ search: f.search.trim(), pageSize: 50 })
      const ids = rows.map((c) => c.id).filter((x): x is string => !!x)
      if (ids.length) {
        // Dot-notation operator inside or() — `client_id=in.` (equals form) fails to parse.
        arms.push(`client_id.in.(${ids.join(',')})`)
      }
    } catch {
      // Keep the package-field search if the clients lookup fails.
    }
    searchExpr = arms.join(',')
  }
  // -- Multi-select arrays filter with PostgREST IN; the single-value fields stay for the shipments list. --
  if (f.providerIds?.length) q = q.in('provider_id', f.providerIds)
  else if (f.providerId) q = q.eq('provider_id', f.providerId)
  if (f.statuses?.length) q = q.in('effective_status', f.statuses)
  else if (f.status) q = q.eq('effective_status', f.status)
  if (f.services?.length) q = q.in('effective_service_type', f.services)
  else if (f.service) q = q.eq('effective_service_type', f.service)
  if (f.clientId === 'null') q = q.is('client_id', null)
  else if (f.clientId) q = q.eq('client_id', f.clientId)
  // Tariff kind: legacy packages have no pricing_kind (they bill by weight), so
  // "Por peso" also matches null instead of hiding those rows. Weight + search
  // share ONE `or` (two groups) because duplicate `or` params break PostgREST.
  if (f.pricingKind === 'weight') {
    q = searchExpr
      ? q.or(`and(or(${searchExpr}),pricing_kind.is.null),and(or(${searchExpr}),pricing_kind.eq.weight)`)
      : q.or('pricing_kind.eq.weight,pricing_kind.is.null')
  } else {
    if (searchExpr) q = q.or(searchExpr)
    if (f.pricingKind) q = q.eq('pricing_kind', f.pricingKind)
  }
  // Filtro por etiqueta: se resuelve primero etiqueta → package_ids y se filtra con IN.
  // Un filtro embebido (`package_tags.label`) repetiría cada paquete una vez por etiqueta.
  if (f.tag) {
    let tq = supabase.from('package_tags').select('package_id').eq('label', f.tag.label)
    if (f.tag.value) tq = tq.eq('value', f.tag.value)
    const { data: tagRows, error: tagErr } = await tq
    const tagIds = [...new Set(((tagRows ?? []) as { package_id: string }[]).map((r) => r.package_id))]
    if (tagErr || tagIds.length === 0) return { rows: [], count: 0 }
    q = q.in('id', tagIds)
  }
  if (f.from) q = q.gte('received_at', f.from)
  // `to` is a date-only string; received_at is timestamptz. `lte('2026-07-10')` compares against
  // midnight and drops everything received later that day. Use `< next day` to include the whole day.
  if (f.to) {
    const next = new Date(f.to + 'T00:00:00Z')
    next.setUTCDate(next.getUTCDate() + 1)
    q = q.lt('received_at', next.toISOString().slice(0, 10))
  }

  const sortCol = f.sortCol ?? 'status_rank'
  q = q.order(sortCol, { ascending: f.ascending ?? false })
  // Default "ready for pickup first" view: within a status rank, surface the packages that have
  // waited longest since Miami reception (oldest first) — the most overdue for their next step.
  if (sortCol === 'status_rank') q = q.order('received_at', { ascending: true })
  q = q.range(fromIdx, toIdx)

  const { data, count, error } = await q
  if (error) throw error
  // The SDK infers the to-one `providers(...)` embed as an array and LIST_COLS omits heavy Pkg
  // fields, so the shapes don't overlap for a direct cast — go through `unknown` (compiler's advice).
  return { rows: (data as unknown as Pkg[]) ?? [], count: count ?? 0 }
}

export async function getPackageDetail(guia: string, organizationId?: string): Promise<PackageDetail | null> {
  let q = supabase
    .from('packages')
    .select('*, providers(code,name,base_url), invoice_packages(invoice_id,active,invoices(status)), billing_clients(name)')
    .eq('almacen_id', guia)
    .is('deleted_at', null)
    // A guide can exist in both provider ledgers. Match the Worker lookup and use the newest row.
    .order('scraped_at', { ascending: false })
    .limit(1)
  if (organizationId) q = q.eq('organization_id', organizationId)
  const { data: pkg, error } = await q.maybeSingle()
  if (error) throw error
  if (!pkg) return null

  const [evRes, pnRes, tagRes, noteRes] = await Promise.all([
    supabase.from('events').select('*').eq('package_id', pkg.id).order('occurred_at', { ascending: true }),
    supabase.from('package_provider_notes').select('*').eq('package_id', pkg.id),
    supabase.from('package_tags').select('*').eq('package_id', pkg.id).order('created_at', { ascending: false }),
    supabase.from('package_notes').select('*').eq('package_id', pkg.id).order('created_at', { ascending: false }),
  ])

  return {
    pkg: pkg as Pkg,
    events: (evRes.data as Evt[]) ?? [],
    providerNotes: (pnRes.data as ProviderNote[]) ?? [],
    tags: (tagRes.data as Tag[]) ?? [],
    notes: (noteRes.data as Note[]) ?? [],
  }
}

/**
 * Tags of one page of packages, pre-queried by `package_id`. An embed on the list query
 * would repeat each package once per tag (PostgREST fan-out), so the list stays a flat
 * row-per-package query and the tags arrive as a side read keyed by package.
 */
export async function getTagsForPackages(ids: string[]): Promise<Record<string, Tag[]>> {
  if (!ids.length) return {}
  const { data, error } = await supabase.from('package_tags').select('*').in('package_id', ids)
  if (error) throw error
  const out: Record<string, Tag[]> = {}
  for (const t of (data as Tag[]) ?? []) (out[t.package_id] ??= []).push(t)
  return out
}

/** PostgREST returns plain error objects, so `e instanceof Error` was false and the
 *  form fell back to "Error al crear el paquete." — the operator never saw the cause.
 *  Map the codes that need an action; otherwise keep the database message. */
function createPackageError(error: { code?: string; message?: string } | null): string {
  if (error?.code === '42P10') {
    return 'La base rechazó el alta del paquete (42P10: índice único sin coincidencia). Avisá a soporte con este código.'
  }
  if (error?.code === 'PGRST203') {
    return 'El alta de paquetes está deshabilitada en este momento (función RPC ambigua). Avisá a soporte.'
  }
  return error?.message || 'Error al crear el paquete.'
}

// ── Writes (staff-only RPCs) ────────────────────────────────────────────────────
export async function createPackage(input: {
  almacenId: string
  trackingNumber?: string | null
  serviceType?: 'aereo' | 'maritimo' | null
  referenciaName?: string | null
  casillero?: string | null
  weightLb?: number | null
  pieces?: number | null
  volumeCf?: number | null
  dimensions?: string | null
  originOffice?: string | null
  destOffice?: string | null
  description?: string | null
  remitente?: string | null
  declaredValue?: number | null
  photoRef?: string | null
  receivedAt?: string | null
  providerCode?: string | null
  clientId?: string | null
  status?: ShipmentStatus | null
  /** Flexible pricing: explicit fixed-service card (server validates same-org). */
  rateCardId?: string | null
  /** Operator-chosen billing kind; without it the RPC auto-resolves a fixed card. */
  pricingKind?: 'weight' | 'fixed' | null
}): Promise<{ id: string; almacenId: string; organizationId: string }> {
  // v2 adds the operator-chosen billing kind; create_package stays untouched so
  // its 19/20-arg overloads never turn ambiguous.
  const { error, data } = await supabase.rpc('create_package_v2', {
    p_almacen_id: input.almacenId,
    p_tracking_number: input.trackingNumber ?? null,
    p_service_type: input.serviceType ?? null,
    p_referencia_name: input.referenciaName ?? null,
    p_casillero: input.casillero ?? null,
    p_weight_lb: input.weightLb ?? null,
    p_pieces: input.pieces ?? null,
    p_volume_cf: input.volumeCf ?? null,
    p_dimensions: input.dimensions ?? null,
    p_origin_office: input.originOffice ?? null,
    p_dest_office: input.destOffice ?? null,
    p_description: input.description ?? null,
    p_remitente: input.remitente ?? null,
    p_declared_value: input.declaredValue ?? null,
    p_photo_ref: input.photoRef ?? null,
    p_received_at: input.receivedAt ?? null,
    p_provider_code: input.providerCode ?? null,
    p_client_id: input.clientId ?? null,
    p_status: input.status ?? null,
    // ALWAYS sent: with the create_package overloads, omitting it makes
    // PostgREST resolution ambiguous (PGRST203). The 21-arg call is the
    // uniquely resolvable one.
    p_rate_card_id: input.rateCardId ?? null,
    // Explicit billing kind: without it the RPC resolves the client/agency
    // FIXED card for any package with a service type, even a weight one.
    p_pricing_kind: input.pricingKind ?? null,
  })
  if (error) throw new Error(createPackageError(error))
  const d = data as { id: string; almacen_id: string; organization_id: string; error?: string | null; message?: string | null } | null
  if (!d) throw new Error('No se pudo crear el paquete.')
  if (d.error) throw new Error(d.message ?? 'No se pudo crear el paquete.')
  // ADR-013: `warning` ya no existe (create_package nunca avisa cross-tenant).
  return { id: d.id, almacenId: d.almacen_id, organizationId: d.organization_id }
}

export async function setManualStatus(guia: string, status: string, note?: string): Promise<void> {
  const { error } = await supabase.rpc('set_manual_status', {
    p_guia: guia, p_status: status, p_note: note ?? null,
  })
  if (error) throw error
}

/** Soft delete (never physical) via the delete_package RPC — hides the package from every operational read. */
export async function deletePackage(guia: string, reason?: string | null): Promise<void> {
  const { error } = await supabase.rpc('delete_package', { p_guia: guia, p_reason: reason ?? null })
  if (error) throw error
}

export async function addTag(guia: string, label: string, value?: string): Promise<void> {
  const { error } = await supabase.rpc('add_package_tag', {
    p_guia: guia, p_label: label, p_value: value ?? null,
  })
  if (error) throw error
}

export async function addNote(guia: string, body: string): Promise<void> {
  const { error } = await supabase.rpc('add_package_note', { p_guia: guia, p_body: body })
  if (error) throw error
}

/** Assign or clear a billing client on a package. Pass clientId = null to clear. */
export async function setPackageClient(guia: string, clientId: string | null): Promise<void> {
  const { error } = await supabase.rpc('set_package_client', {
    p_guia: guia,
    p_client_id: clientId ?? null,
  })
  if (error) throw error
}

/** Set or clear the service type override. Pass serviceType = null to clear. */
export async function setPackageService(guia: string, serviceType: string | null): Promise<void> {
  const { error } = await supabase.rpc('set_package_service', {
    p_guia: guia,
    p_service_type: serviceType ?? null,
  })
  if (error) throw error
}

/**
 * Fija el peso del paquete (migración 20261026230000): escribe `weight_override_lb`
 * — `effective_weight_lb` lo prioriza sobre el `weight_lb` del scrape, y el ingest
 * nunca envía el override, así el valor manual ya no lo pisa el scrape. El historial
 * del cambio queda en `package_notes` + `audit_logs`.
 */
export async function setPackageWeight(guia: string, weightLb: number): Promise<void> {
  const { error } = await supabase.rpc('set_package_weight', {
    p_guia: guia,
    p_weight_lb: weightLb,
  })
  if (error) throw error
}

/**
 * Deletes every tag matching (guia, label[, value]) — `package_tags` has no
 * uniqueness on (package_id, label), so the RPC removes all matches.
 */
export async function deleteTag(guia: string, label: string, value?: string): Promise<void> {
  const { error } = await supabase.rpc('delete_package_tag', {
    p_guia: guia,
    p_label: label,
    p_value: value ?? null,
  })
  if (error) throw error
}

/** Fetches up to `cap` rows matching the current filters for CSV export (no pagination). */
export async function exportPackages(f: ListFilters, cap = 1000): Promise<Pkg[]> {
  const { rows } = await listPackages({ ...f, page: 1, pageSize: cap })
  return rows
}

export interface UnassignedResult {
  count: number
  sample: { almacen_id: string; tracking_number: string; referencia_name: string; received_at: string; effective_service_type: string; weight_lb: number }[]
}

/** Count + sample of packages without a client assigned in the given org + date range. */
export async function getUnassignedPackages(org: string, from?: string, to?: string, limit = 50): Promise<UnassignedResult> {
  const { data, error } = await supabase.rpc('unassigned_packages', {
    p_org: org,
    p_from: from ?? null,
    p_to: to ?? null,
    p_limit: limit,
  })
  if (error) throw error
  return (data as UnassignedResult) ?? { count: 0, sample: [] }
}

export interface SimilarClientPair {
  idA: string
  nameA: string
  idB: string
  nameB: string
  score: number
  pkgA: number
  pkgB: number
  keepId: string
  keepName: string
}

/** Find pairs of clients with similar names (trigram + normalization) within the same org. */
export async function getSimilarClients(org: string): Promise<SimilarClientPair[]> {
  const { data, error } = await supabase.rpc('similar_clients', { p_org: org })
  if (error) throw error
  return (data as SimilarClientPair[]) ?? []
}

/** Merge two clients — reassigns packages, invoices, rate defaults from merge into keep. */
export async function mergeClients(keepId: string, mergeId: string): Promise<{ ok: boolean; keepName?: string; packagesReassigned?: number; error?: string }> {
  const { data, error } = await supabase.rpc('merge_clients', {
    p_keep: keepId,
    p_merge: mergeId,
  })
  if (error) throw error
  return (data as { ok: boolean; keepName?: string; packagesReassigned?: number; error?: string }) ?? { ok: false, error: 'No response' }
}

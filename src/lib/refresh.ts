import { supabase } from './insforge'

const WORKER_URL =
  (import.meta.env.PUBLIC_API_URL as string | undefined)?.replace(/\/+$/, '') ??
  'https://hit-ever-scraper.nativerse.workers.dev'

// Mirrors the server's per-guia cooldown (hit-ever2/src/routes/staff.ts, 5 min) so the
// button disables immediately without a round-trip. The server is the source of truth;
// this only avoids hammering it from the UI.
const COOLDOWN_SEC = 5 * 60
const COOLDOWN_KEY = (guia: string) => `hit:refresh-cd:${guia}`

// The Supabase client keeps the live session in memory/localStorage; read the
// access token through the public API (no private token-manager internals).
async function accessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession()
  return data.session?.access_token ?? null
}

export type RefreshFailureReason =
  | 'no_provider'
  | 'provider_error'
  | 'detail_not_found'
  | 'casillero_mismatch'
  | 'no_agency_routing'
  | 'agency_not_scrapable'
  | string

export interface RefreshReason {
  provider?: string
  reason?: RefreshFailureReason
}

export interface RefreshOutcome {
  ok: boolean
  provider?: string
  message?: string
  code?: string
  reasons?: RefreshReason[]
  retryAfterSeconds?: number
}

const OWNERSHIP_REASONS = new Set(['casillero_mismatch', 'no_agency_routing', 'agency_not_scrapable'])

/**
 * Turns a Worker refresh failure into an actionable Spanish message.
 * Kept pure so every status/reason combination is unit-tested.
 */
export function refreshErrorMessage(
  guia: string,
  input: { status?: number; code?: string; reasons?: RefreshReason[]; retryAfterSeconds?: number },
): string {
  const reasons = input.reasons ?? []

  if (input.code === 'RATE_LIMITED' || input.status === 429) {
    if (input.retryAfterSeconds && input.retryAfterSeconds > 0) {
      const wait = input.retryAfterSeconds > 60 ? `${Math.ceil(input.retryAfterSeconds / 60)} min` : `${input.retryAfterSeconds} s`
      return `Ya actualizaste esta guía hace poco. Podés volver a intentarlo en ${wait}.`
    }
    return 'Ya actualizaste esta guía hace poco. Esperá unos minutos antes de reintentar.'
  }
  if (input.code === 'PROVIDER_UNAVAILABLE') {
    return 'Cargotrack no respondió o la sesión no está disponible. Probá de nuevo en unos minutos.'
  }
  if (input.code === 'NOT_FOUND' || input.status === 404) {
    if (reasons.length > 0 && reasons.every((r) => r.reason === 'detail_not_found')) {
      return `No encontramos la guía ${guia} en Cargotrack. Verificá el número o que ya esté cargada en el proveedor.`
    }
    if (reasons.some((r) => r.reason && OWNERSHIP_REASONS.has(r.reason))) {
      return 'La guía existe en Cargotrack pero pertenece a otro casillero o a una agencia que no sincroniza.'
    }
    return 'No se pudo actualizar la guía. Verificá que exista en Cargotrack.'
  }
  if (input.status === 401) return 'Tu sesión expiró. Volvé a iniciar sesión.'
  if (input.status === 403) return 'Solo un administrador puede refrescar paquetes.'
  if (input.status === 422) return 'El número de guía no es válido.'
  if (input.status === 500) return 'No se pudo actualizar la guía. Probá de nuevo en unos minutos.'
  return 'No se pudo actualizar la guía. Probá de nuevo en unos minutos.'
}

/**
 * POST /staff/packages/:guia/refresh on the Worker, authenticated with the panel
 * user's own Supabase access token (never the Worker ADMIN_SECRET). Admin-only:
 * the Worker gates on the caller's role before touching Cargotrack.
 */
export async function refreshPackage(guia: string): Promise<RefreshOutcome> {
  const token = await accessToken()
  if (!token) {
    return { ok: false, message: 'Sesión expirada. Volvé a iniciar sesión.' }
  }

  let res: Response
  try {
    res = await fetch(`${WORKER_URL}/staff/packages/${encodeURIComponent(guia)}/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    })
  } catch {
    return { ok: false, message: 'No se pudo contactar el servicio de re-scrape. Probá de nuevo en unos minutos.' }
  }

  let body: {
    ok?: boolean
    data?: { provider?: string }
    error?: {
      code?: string
      message?: string
      details?: { retryAfterSeconds?: number; reasons?: RefreshReason[] }
    }
  } = {}
  try {
    body = (await res.json()) as typeof body
  } catch {
    body = {}
  }

  if (res.status === 429) {
    const retryAfterSeconds = body.error?.details?.retryAfterSeconds
    setRefreshCooldown(guia, retryAfterSeconds ?? COOLDOWN_SEC)
    return {
      ok: false,
      code: body.error?.code ?? 'RATE_LIMITED',
      retryAfterSeconds,
      reasons: body.error?.details?.reasons,
      message: refreshErrorMessage(guia, {
        status: res.status,
        code: body.error?.code ?? 'RATE_LIMITED',
        reasons: body.error?.details?.reasons,
        retryAfterSeconds,
      }),
    }
  }
  if (!res.ok || !body?.ok) {
    const code = body.error?.code
    const reasons = body.error?.details?.reasons
    return {
      ok: false,
      code,
      reasons,
      message: refreshErrorMessage(guia, { status: res.status, code, reasons }),
    }
  }
  // The server keeps the cooldown slot held on success.
  setRefreshCooldown(guia, COOLDOWN_SEC)
  return { ok: true, provider: body.data?.provider }
}

export function refreshCooldownUntil(guia: string): number {
  const raw = localStorage.getItem(COOLDOWN_KEY(guia))
  if (!raw) return 0
  const until = Number(raw)
  return Number.isFinite(until) && until > Date.now() ? until : 0
}

export function setRefreshCooldown(guia: string, seconds: number): void {
  localStorage.setItem(COOLDOWN_KEY(guia), String(Date.now() + seconds * 1000))
}

export function clearRefreshCooldown(guia: string): void {
  localStorage.removeItem(COOLDOWN_KEY(guia))
}

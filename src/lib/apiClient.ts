import { supabase } from './insforge'

// ============================================================================
// Shared Worker API client — plain fetch to the Worker with the panel user's
// Supabase access token, plus the piece the SDK cannot do for us: on 401 it
// refreshes the session once and retries. supabase-js auto-refreshes its own
// storage/REST calls, but the Worker is a different origin, so an SPA left open
// past token expiry would fail every write until a page reload.
// ============================================================================

interface ApiEnvelope<T> {
  ok: boolean
  data?: T
  error?: { code: string; message: string }
}

function messageOf(e: unknown): string {
  const el = e as { message?: string; error?: { message?: string } }
  const m = (typeof el?.message === 'string' && el.message) || (typeof el?.error?.message === 'string' && el.error.message)
  return typeof m === 'string' && m ? m : 'Error inesperado.'
}

/** Reads the live access token from the Supabase session (kept fresh by the SDK). */
export async function getAccessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession()
  return data.session?.access_token ?? null
}

/**
 * Calls a Worker endpoint (absolute URL) and unwraps its `{ ok, data, error }`
 * envelope. On 401, refreshes the session once and retries.
 */
export async function workerApi<T>(url: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase()

  const run = async (): Promise<Response> => {
    const token = await getAccessToken()
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (init.body !== undefined) headers['Content-Type'] = 'application/json'
    if (token) headers.Authorization = `Bearer ${token}`
    return fetch(url, {
      method,
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    })
  }

  try {
    let res = await run()
    if (res.status === 401) {
      try {
        await supabase.auth.refreshSession()
      } catch {
        /* refresh failed — fall through and surface the 401 */
      }
      res = await run()
      if (res.status === 401) throw new Error('Tu sesión expiró. Vuelve a iniciar sesión.')
    }
    const body = (await res.json().catch(() => null)) as ApiEnvelope<T> | null
    if (!body?.ok) throw new Error(body?.error?.message ?? `Error ${res.status}.`)
    return body.data as T
  } catch (e) {
    throw new Error(messageOf(e))
  }
}

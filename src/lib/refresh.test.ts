import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { refreshErrorMessage, refreshPackage } from './refresh'

const getSession = vi.hoisted(() => vi.fn())
vi.mock('./insforge', () => ({
  supabase: { auth: { getSession } },
}))

const fetchMock = vi.fn()

beforeEach(() => {
  localStorage.clear()
  getSession.mockResolvedValue({ data: { session: { access_token: 'tok' } } })
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('refreshErrorMessage', () => {
  it('explains the 429 cooldown in Spanish with the wait time', () => {
    expect(refreshErrorMessage('340864', { status: 429, code: 'RATE_LIMITED', retryAfterSeconds: 113 })).toBe(
      'Ya actualizaste esta guía hace poco. Podés volver a intentarlo en 2 min.',
    )
    expect(refreshErrorMessage('340864', { status: 429, code: 'RATE_LIMITED', retryAfterSeconds: 30 })).toBe(
      'Ya actualizaste esta guía hace poco. Podés volver a intentarlo en 30 s.',
    )
  })

  it('distinguishes a missing package from an ownership rejection', () => {
    expect(
      refreshErrorMessage('340864', {
        status: 404,
        code: 'NOT_FOUND',
        reasons: [{ provider: 'global_connection', reason: 'detail_not_found' }],
      }),
    ).toContain('No encontramos la guía 340864 en Cargotrack')
    expect(
      refreshErrorMessage('340864', {
        status: 404,
        code: 'NOT_FOUND',
        reasons: [{ provider: 'global_connection', reason: 'casillero_mismatch' }],
      }),
    ).toContain('pertenece a otro casillero')
  })

  it('maps provider failures and auth errors', () => {
    expect(refreshErrorMessage('340864', { status: 502, code: 'PROVIDER_UNAVAILABLE' })).toContain('Cargotrack no respondió')
    expect(refreshErrorMessage('340864', { status: 401 })).toContain('sesión expiró')
    expect(refreshErrorMessage('340864', { status: 403 })).toContain('Solo un administrador')
  })

  it('falls back to a generic Spanish message instead of the raw English error', () => {
    expect(refreshErrorMessage('340864', { status: 500, code: 'REFRESH_FAILED' })).toBe(
      'No se pudo actualizar la guía. Probá de nuevo en unos minutos.',
    )
  })
})

describe('refreshPackage', () => {
  it('returns a Spanish session message when there is no access token', async () => {
    getSession.mockResolvedValue({ data: { session: null } })
    const out = await refreshPackage('340864')
    expect(out).toEqual({ ok: false, message: 'Sesión expirada. Volvé a iniciar sesión.' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sets the local cooldown and a clear message on 429', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(429, {
        ok: false,
        error: {
          code: 'RATE_LIMITED',
          message: 'Please wait before refreshing this package again.',
          details: { retryAfterSeconds: 113 },
        },
      }),
    )
    const out = await refreshPackage('340864')
    expect(out.ok).toBe(false)
    expect(out.code).toBe('RATE_LIMITED')
    expect(out.message).toBe('Ya actualizaste esta guía hace poco. Podés volver a intentarlo en 2 min.')
    expect(localStorage.getItem('hit:refresh-cd:340864')).not.toBeNull()
  })

  it('does not set a local cooldown on a 404 rejection and surfaces the reason', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(404, {
        ok: false,
        error: {
          code: 'NOT_FOUND',
          message: 'Could not refresh 340864: not found in the provider or rejected by the ownership filter.',
          details: { reasons: [{ provider: 'global_connection', reason: 'casillero_mismatch' }] },
        },
      }),
    )
    const out = await refreshPackage('340864')
    expect(out.ok).toBe(false)
    expect(out.code).toBe('NOT_FOUND')
    expect(out.reasons).toEqual([{ provider: 'global_connection', reason: 'casillero_mismatch' }])
    expect(out.message).toContain('pertenece a otro casillero')
    expect(localStorage.getItem('hit:refresh-cd:340864')).toBeNull()
  })

  it('does not set a local cooldown on a 502 provider failure', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(502, {
        ok: false,
        error: {
          code: 'PROVIDER_UNAVAILABLE',
          message: 'Could not reach the provider to refresh 340864.',
          details: { reasons: [{ provider: 'global_connection', reason: 'provider_error' }] },
        },
      }),
    )
    const out = await refreshPackage('340864')
    expect(out.ok).toBe(false)
    expect(out.code).toBe('PROVIDER_UNAVAILABLE')
    expect(out.message).toContain('Cargotrack no respondió')
    expect(localStorage.getItem('hit:refresh-cd:340864')).toBeNull()
  })

  it('sets the 5-minute cooldown and returns the provider on success', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true, data: { provider: 'global_connection' } }))
    const out = await refreshPackage('340864')
    expect(out).toEqual({ ok: true, provider: 'global_connection' })
    expect(localStorage.getItem('hit:refresh-cd:340864')).not.toBeNull()
  })

  it('maps a network failure without throwing', async () => {
    fetchMock.mockRejectedValue(new Error('network down'))
    const out = await refreshPackage('340864')
    expect(out.ok).toBe(false)
    expect(out.message).toContain('No se pudo contactar el servicio de re-scrape')
  })
})

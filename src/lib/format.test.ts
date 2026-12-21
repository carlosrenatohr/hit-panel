import { describe, expect, it } from 'vitest'
import { foldAccents, fmtDate, toLocalDate, todayLocalISO, altCurrencyTotal, waPhone } from './format'

describe('fmtDate', () => {
  it('keeps the calendar day for date-only values', () => {
    // A bare YYYY-MM-DD must render as the LOCAL calendar day (local midnight),
    // not UTC midnight (which falls one day behind in UTC− zones).
    const out = fmtDate('2026-09-23')
    const local = new Date(2026, 8, 23).toLocaleDateString('es-NI', { year: 'numeric', month: 'short', day: '2-digit' })
    expect(out).toBe(local)
    expect(out).toContain('23')
  })

  it('renders full ISO timestamps as their own local date', () => {
    const iso = '2026-09-23T06:00:00.000Z'
    expect(fmtDate(iso)).toBe(new Date(iso).toLocaleDateString('es-NI', { year: 'numeric', month: 'short', day: '2-digit' }))
  })

  it('returns — for empty or invalid input', () => {
    expect(fmtDate(null)).toBe('—')
    expect(fmtDate(undefined)).toBe('—')
    expect(fmtDate('not-a-date')).toBe('—')
  })
})

describe('toLocalDate', () => {
  it('parses date-only values as local midnight', () => {
    const d = toLocalDate('2026-09-23')
    expect(d.getFullYear()).toBe(2026)
    expect(d.getMonth()).toBe(8) // September
    expect(d.getDate()).toBe(23)
    expect(d.getHours()).toBe(0)
  })

  it('passes full ISO timestamps through untouched', () => {
    const iso = '2026-09-23T06:00:00.000Z'
    expect(toLocalDate(iso).toISOString()).toBe(iso)
  })
})

describe('todayLocalISO', () => {
  it('returns the local calendar day instead of the UTC day', () => {
    // Late local evening: in UTC− zones the UTC day is already tomorrow, so an
    // implementation based on toISOString() would fail this assertion.
    expect(todayLocalISO(new Date(2026, 11, 31, 23, 30))).toBe('2026-12-31')
  })

  it('zero-pads month and day', () => {
    expect(todayLocalISO(new Date(2026, 0, 5, 12, 0))).toBe('2026-01-05')
  })
})

describe('altCurrencyTotal', () => {
  it('shows just the córdoba symbol+amount when the working currency is USD', () => {
    const out = altCurrencyTotal(100, 'USD', 37)
    expect(out).toBe('C$3,700.00')
  })

  it('shows just the USD symbol+amount when the working currency is NIO', () => {
    const out = altCurrencyTotal(3700, 'NIO', 37)
    expect(out).toBe('$100.00')
  })

  it('returns null without a rate (single-currency invoice)', () => {
    expect(altCurrencyTotal(100, 'USD', null)).toBeNull()
    expect(altCurrencyTotal(100, 'USD', undefined)).toBeNull()
    expect(altCurrencyTotal(100, 'USD', 0)).toBeNull()
  })
})

describe('waPhone', () => {
  it('keeps an international +505 number, cleaning separators', () => {
    expect(waPhone('+505 8123 4567')).toBe('50581234567')
    expect(waPhone('505-8123-4567')).toBe('50581234567')
  })

  it('prefixes +505 to a raw 8-digit NI mobile', () => {
    expect(waPhone('81234567')).toBe('50581234567')
  })

  it('assumes +1 for a 10-digit number (foreign)', () => {
    expect(waPhone('(305) 555-0100')).toBe('13055550100')
  })

  it('returns null for empty or unusable input', () => {
    expect(waPhone(null)).toBeNull()
    expect(waPhone(undefined)).toBeNull()
    expect(waPhone('')).toBeNull()
    expect(waPhone('---')).toBeNull()
  })
})

describe('foldAccents', () => {
  it('lowercases and strips diacritics for accent-insensitive matching', () => {
    expect(foldAccents('Méndez')).toBe('mendez')
    expect(foldAccents('Último Evento')).toBe('ultimo evento')
    expect(foldAccents('niño')).toBe('nino')
    expect(foldAccents('MÉNDEZ')).toBe(foldAccents('Mendez'))
  })
})
import { afterEach, test, expect, vi } from 'vitest'
import {
  createDeltaSmoother,
  streamSmoothingEnabled,
} from '../../src/client/stream-smooth.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('default smoothing interpolates chunks in order, preserves code points and drains', async () => {
  vi.useFakeTimers()
  const out: [string, string][] = []
  const smoother = createDeltaSmoother((delta, field) => out.push([field, delta]), {
    smooth: true,
  })
  smoother.push('text', 'Hello 🌍 world')
  expect(out).toEqual([])
  await vi.advanceTimersByTimeAsync(16)
  expect(out.length).toBeGreaterThan(0)
  const partial = out.map(([, delta]) => delta).join('')
  expect(partial).not.toBe('Hello 🌍 world')
  await vi.advanceTimersByTimeAsync(1000)
  const complete = out.map(([, delta]) => delta).join('')
  expect(complete).toBe('Hello 🌍 world')
  expect(complete.isWellFormed()).toBe(true)
  await smoother.drain()
})

test('smoothing off emits synchronously and preference defaults on unless disabled', () => {
  const out: [string, string][] = []
  const direct = createDeltaSmoother((delta, field) => out.push([field, delta]), {
    smooth: false,
  })
  direct.push('summary', 'abc')
  expect(out).toEqual([['summary', 'abc']])

  const values: Record<string, string | null> = { 'manta-smooth-stream': null }
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values[key] ?? null,
    setItem: (key: string, value: string) => {
      values[key] = value
    },
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  expect(streamSmoothingEnabled()).toBe(true)
  values['manta-smooth-stream'] = '0'
  expect(streamSmoothingEnabled()).toBe(false)
  values['manta-smooth-stream'] = null
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  expect(streamSmoothingEnabled()).toBe(false)
})

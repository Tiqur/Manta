import { expect, test } from 'vitest'
import { formatMinutes, formatMinutesLong } from '../../src/shared/pacing.ts'

test('minute durations switch to hours at an hour', () => {
  expect(formatMinutes(45)).toBe('45m')
  expect(formatMinutes(59)).toBe('59m')
  expect(formatMinutes(60)).toBe('1h')
  expect(formatMinutes(61)).toBe('1h1m')
  expect(formatMinutes(90)).toBe('1h30m')
  expect(formatMinutes(120)).toBe('2h')
  expect(formatMinutes(480)).toBe('8h')
  expect(formatMinutes(593)).toBe('9h53m')
  expect(formatMinutes(720)).toBe('12h')
})

test('long minute durations spell out hours and minutes', () => {
  expect(formatMinutesLong(1)).toBe('1 minute')
  expect(formatMinutesLong(45)).toBe('45 minutes')
  expect(formatMinutesLong(60)).toBe('1 hour')
  expect(formatMinutesLong(61)).toBe('1 hour 1 minute')
  expect(formatMinutesLong(120)).toBe('2 hours')
  expect(formatMinutesLong(593)).toBe('9 hours 53 minutes')
})

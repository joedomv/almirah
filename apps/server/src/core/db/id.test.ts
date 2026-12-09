import { expect, test } from 'vitest'
import { newId } from './id.ts'

test('newId makes a UUIDv7 that carries its creation time (ADR 0008)', () => {
  // 2026-01-01T00:00:00Z is 0x019b76daa800 milliseconds.
  const id = newId(Date.parse('2026-01-01T00:00:00Z'))
  expect(id).toMatch(/^019b76da-a800-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  expect(newId()).not.toBe(newId())
})

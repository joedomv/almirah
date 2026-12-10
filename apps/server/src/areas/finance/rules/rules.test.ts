import { describe, expect, test } from 'vitest'
import { read } from '../../../core/sources/capturing.ts'
import { rules } from './index.ts'

// CAP-20: every rule has a made-up fixture in the real wording, and the suite runs every one of them.
describe.each(rules.map((rule) => [rule.id, rule] as const))('rule %s', (_id, rule) => {
  test('has at least one fixture, and a kind in the Finance Area (CAP-15, CAP-20)', () => {
    expect(rule.fixtures.length).toBeGreaterThan(0)
    expect(rule.kind).toMatch(/^finance\.[a-z0-9.-]+$/)
  })

  test.each(rule.fixtures.map((fixture, i) => [i + 1, fixture] as const))('fixture %i reads as its fields, and only through this rule (CAP-16)', (_n, fixture) => {
    const reading = read(rules, { from: fixture.from, text: fixture.text })
    expect(reading?.rule.id).toBe(rule.id)
    expect(reading?.fields).toEqual(fixture.fields)
  })
})

test('no two rules share an id', () => {
  expect(new Set(rules.map((rule) => rule.id)).size).toBe(rules.length)
})

test('a message in the right wording from a sender the rule is not written for is not read', () => {
  const [fixture] = rules[0]!.fixtures
  expect(read(rules, { from: 'Made-up <alerts@not-a-bank.example>', text: fixture!.text })).toBeUndefined()
})

test('a message from the right sender in a wording no rule knows is not read', () => {
  const [fixture] = rules[0]!.fixtures
  expect(read(rules, { from: fixture!.from, text: 'Dear Customer, Rs 100.00 debited from a made-up account.' })).toBeUndefined()
})

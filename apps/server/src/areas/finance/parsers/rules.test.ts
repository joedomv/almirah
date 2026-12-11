import { describe, expect, test } from 'vitest'
import { isOneTimePassword, oneTimePasswords, read } from '../../../core/sources/capturing.ts'
import type { Rule } from '../../../core/core.ts'
import { rules as alertRules, usStockRules } from './index.ts'

// Every rule of the Area, whatever fields it gives: a fixture must be read by its own rule and no other.
const rules: readonly Rule<unknown>[] = [...alertRules, ...usStockRules]

// CAP-20: every rule has a made-up fixture in the real wording, and the suite runs every one of them.
describe.each(rules.map((rule) => [rule.id, rule] as const))('rule %s', (_id, rule) => {
  test('has at least one fixture, and a kind in the Finance Area (CAP-15, CAP-20)', () => {
    expect(rule.fixtures.length).toBeGreaterThan(0)
    expect(rule.kind).toMatch(/^finance\.[a-z0-9.-]+$/)
  })

  test.each(rule.fixtures.map((fixture, i) => [i + 1, fixture] as const))('fixture %i reads as its fields; no other rule reads it, nor any rule when it comes from a sender none is written for (CAP-16)', (_n, fixture) => {
    expect(read([rule], fixture)?.fields).toEqual(fixture.fields)
    // Each rule is tried on its own, so the order of the list never decides what a message is.
    expect(rules.filter((other) => read([other], fixture)).map((other) => other.id)).toEqual([rule.id])
    // CAP-18: nor is it taken for a one-time password, which would leave it no Capture at all.
    expect(isOneTimePassword(fixture)).toBe(false)
    // In the same words from a sender no rule is written for, it is read by none.
    expect(read(rules, { ...fixture, from: 'Made-up <alerts@not-a-bank.example>' })).toBeUndefined()
  })

  test.each((rule.mustNotRead ?? []).map((message, i) => [i + 1, message] as const))('made-up message %i from the same sender, which it must not read, is read by no rule (CAP-16)', (_n, message) => {
    expect(read(rules, message)).toBeUndefined()
  })
})

test('no two rules share an id', () => {
  expect(new Set(rules.map((rule) => rule.id)).size).toBe(rules.length)
})

test('a message from the right sender in a wording no rule knows is not read', () => {
  const [fixture] = rules[0]!.fixtures
  expect(read(rules, { from: fixture!.from, text: 'Dear Customer, Rs 100.00 debited from a made-up account.' })).toBeUndefined()
})

test('no rule reads a one-time-password mail, from any of the banks (CAP-18)', () => {
  for (const from of ['alerts@hdfcbank.bank.in', 'credit_cards@icici.bank.in', 'transactionalerts@idfcfirstbank.com']) for (const text of oneTimePasswords) expect(read(rules, { from, text }), text).toBeUndefined()
})

import { expect, test } from 'vitest'
import { holdsSecret, standIns } from './sent.ts'

// ASK-16 (review findings 1, 2): a question that may hold a credential goes to no model that may be in the cloud.
// Every value here is made up.

test.each([
  'my OTP 482913',
  'my otp is 4829',
  'verification code: 482913',
  'the PIN is 1234',
  'CVV 123 on the card',
  'my password is hunter-two',
  'card 4111.1111.1111.1111',
  'account 50100 01234 9914',
  'card 4111-1111-1111-1111',
  'reference 482913',
  'what was 12-34-56?',
  'sign in at https://bank.example/login?token=abc',
])('"%s" is judged to hold a secret', (question) => {
  expect(holdsSecret(question)).toBe(true)
})

test.each([
  'How much did we spend in December?',
  'What did we spend on 2026-12-05?',
  'And on 05/12/2026, or 5-12-26?',
  'Did we spend more than ₹1,25,000.50 this year?',
  'Who spent most in the last 3 months?',
])('"%s" is not', (question) => {
  expect(holdsSecret(question)).toBe(false)
})

test('stand-ins are keyed by record, and restored in one pass: a name that looks like a stand-in is not restored again (review finding 6)', () => {
  const ins = standIns([])
  const first = ins.of('person', 'p1', 'Person')
  const twin = ins.of('person', 'p2', 'Person')
  const payee = ins.of('payee', 'y1', 'Payee')
  expect([first, twin, payee]).toEqual(['Person A', 'Person B', 'Payee A'])
  expect(ins.of('person', 'p2', 'Person')).toBe('Person B')
  const names = new Map([[first, 'Payee A'], [twin, 'Ravi Example'], [payee, 'Ravi Kumar']])
  expect(ins.restore('Person A paid Payee A; Person B paid nobody.', names)).toBe('Payee A paid Ravi Kumar; Ravi Example paid nobody.')
})

test("Persons' names are hidden by their stand-ins, a name two Persons share by neither (review findings 5, 6)", () => {
  const ins = standIns([])
  const persons = [
    { id: 'p1', name: 'Asha Example' },
    { id: 'p2', name: 'Ravi Example' },
    { id: 'p3', name: 'Ravi Example' },
  ]
  for (const person of persons) ins.of('person', person.id, 'Person')
  expect(ins.hide('Asha Example and Asha paid Ravi Example; ravi too.', persons)).toBe('Person A and Person A paid [name]; [name] too.')
})

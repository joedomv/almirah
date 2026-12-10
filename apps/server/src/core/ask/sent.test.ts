import { expect, test } from 'vitest'
import { holdsSecret } from './sent.ts'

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

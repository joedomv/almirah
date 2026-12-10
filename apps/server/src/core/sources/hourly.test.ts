import { expect, test } from 'vitest'
import { masked, normalised } from './hourly.ts'

// The hourly job for mail no rule read (CAP-21 to CAP-25, ADR 0013). Made-up values only.

test('a subject is normalised before lookup: digits, dates and names become placeholders, so one verdict serves every month (CAP-23)', () => {
  const names = ['Asha Example', 'Ravi Example']
  expect(normalised('Statement for November-2026', names)).toBe(normalised('Statement for October-2026', names))
  expect(normalised('Statement for November-2026', names)).toBe('statement for <month>-#')
  expect(normalised('Asha, Rs.1,250.00 debited from a/c XX7302 on 05-12-26', names)).toBe('<name>, rs.#,#.# debited from a/c xx# on #-#-#')
  expect(normalised('Dear MEERA SAMPLE, your  bill is ready', names)).toBe('dear <name> <name>, your bill is ready')
  expect(normalised('Payment due 5 Dec', names)).toBe('payment due # <month>')
})

test('before a body is sent to a model, anything shaped like a full account or card number keeps only its last four digits, and a PAN, a link, an address and a password are hidden (ASK-16)', () => {
  const account = '5010' + '0123' + '4567' + '89'
  const card = '4111 1111' + ' 1111 7302'
  const pan = 'ABCDE' + '1234F'
  const token = 'tok_' + 'a1B2c3D4e5F6g7H8i9J0k1L2'
  const body = `Rs. 1,250.00 debited from A/c ${account} by card ${card} (PAN ${pan}). Track: https://bank.example/t?id=${token} ref ${token}. Mail made-up@example.test. Your password: hunter2x. UPI ref 6012 3456.`
  const out = masked(body)
  expect(out).toContain('Rs. 1,250.00 debited from A/c XXXX6789 by card XXXX7302')
  for (const secret of [account, card, pan, token, 'hunter2x', 'made-up@example.test', 'https://']) expect(out).not.toContain(secret)
  expect(out).toContain('UPI ref 6012 3456')
})

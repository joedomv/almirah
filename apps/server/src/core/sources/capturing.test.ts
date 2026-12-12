import { expect, test } from 'vitest'
import { authenticated, flatten, htmlToText, isOneTimePassword, MAX_BODY, oneTimePasswords, read, type Rule } from './capturing.ts'

test('HTML becomes its words: inline tags join, block tags part, head, style and script go, entities are decoded (CAP-16)', () => {
  const html = `<html><head><title>Made-up title</title><style>td { color: red }</style></head><body><script>var x = 1</script>
    <table><tr><td>Dear Customer,<br>Rs.<span class="a">1,250.00</span>&nbsp;is debited from <b>9914</b></td><td>&amp; &#8377;&#x20B9; &rsquo;</td></tr></table><p>Warm regards</p></body></html>`
  expect(flatten(htmlToText(html))).toBe('Dear Customer, Rs.1,250.00 is debited from 9914 & ₹₹ ’ Warm regards')
})

test('text from a mail is flattened to one line: links become their words, table pipes and bold stars go', () => {
  expect(flatten('| *Rs. 10* |\n| [click here](https://example.invalid/x) |')).toBe('Rs. 10 click here')
})

test('a hostile body is read in time linear in its size, and only its first MAX_BODY characters (CAP-16)', () => {
  const rule: Rule<string> = { id: 'made-up', kind: 'made-up.kind', from: /@example\.test$/, pattern: /^Made-up (?<word>\w+)$/, fields: (g) => g.word!, fixtures: [] }
  const hostile = ['['.repeat(400_000), '[a'.repeat(200_000), '[a](b'.repeat(100_000), '<'.repeat(400_000), '<a'.repeat(200_000), '&#'.repeat(200_000)]
  const started = performance.now()
  for (const body of hostile) {
    expect(read([rule], { from: 'x@example.test', text: body })).toBeUndefined()
    expect(read([rule], { from: 'x@example.test', html: body })).toBeUndefined()
    expect(flatten(body).length).toBeLessThanOrEqual(MAX_BODY)
  }
  expect(performance.now() - started).toBeLessThan(2_000)
})

test('a message with only an HTML body is read from its words', () => {
  const rule: Rule<string> = { id: 'made-up', kind: 'made-up.kind', from: /@example\.test$/, pattern: /^Made-up (?<word>\w+)$/, fields: (g) => g.word!, fixtures: [] }
  expect(read([rule], { from: 'x@example.test', html: '<p>Made-up <span>word</span></p>' })?.fields).toBe('word')
})

test('a one-time-password mail is recognised from its body, in the shapes banks write it (CAP-18)', () => {
  for (const text of oneTimePasswords) expect(isOneTimePassword({ from: 'alerts@bank.example', text }), text).toBe(true)
  expect(isOneTimePassword({ from: 'alerts@bank.example', html: `<p>${oneTimePasswords[0]}</p>` })).toBe(true)
})

test('an alert that only mentions an OTP is not one: a charge "without OTP", a warning never to share it (CAP-18, acceptance 4)', () => {
  for (const text of [
    'Dear Customer, Thank you for using your HDFC Bank Card XX7302 for Rs. 1499.5 at OFFICESUITE on 03-12-2026 16:45:45. Authorization code: 012345 Please note that this transaction was conducted without OTP/PIN.',
    'Never share your OTP with anyone. Rs. 1234 was debited from account 9914.',
  ])
    expect(isOneTimePassword({ from: 'alerts@bank.example', text }), text).toBe(false)
})

test('DKIM aligns for the From domain or a parent of it, never a child of it: a subdomain cannot sign for its parent (final review, privacy 1)', () => {
  const dkim = (signer: string) => [`mx.google.com; dkim=pass header.i=@${signer} header.s=made-up; spf=softfail; dmarc=fail header.from=alerts.bank.example`]
  expect(authenticated(dkim('alerts.bank.example'), 'x@alerts.bank.example')).toBe(true)
  expect(authenticated(dkim('bank.example'), 'x@alerts.bank.example')).toBe(true)
  expect(authenticated(dkim('tenant.alerts.bank.example'), 'x@alerts.bank.example')).toBe(false)
})

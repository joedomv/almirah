import { expect, test } from 'vitest'
import { startSignedIn } from '../../test-support.ts'

const password = 'made-up horse battery'
type App = Awaited<ReturnType<typeof startSignedIn>>['app']

const signIn = (app: App, given: string, email = 'asha@example.test') =>
  app.request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: given }),
  })

test('five wrong passwords in a row, and the sixth attempt is refused even with the right one (HH-11, acceptance 10)', async () => {
  const s = await startSignedIn()
  for (let i = 0; i < 5; i++) expect((await signIn(s.app, 'not the password')).status).toBe(401)
  const sixth = await signIn(s.app, password)
  expect(sixth.status).toBe(429)
  expect(sixth.headers.get('set-cookie')).toBeNull()
  expect(await sixth.json()).toMatchObject({ message: expect.stringContaining('15 minutes') })
  // Capital letters in the email do not get around it.
  expect((await signIn(s.app, password, 'Asha@Example.test')).status).toBe(429)
})

test('the refusal ends 15 minutes after the fifth failure (HH-11)', async () => {
  const s = await startSignedIn()
  for (let i = 0; i < 5; i++) await signIn(s.app, 'not the password')
  s.clock.now += 14 * 60_000
  expect((await signIn(s.app, password)).status).toBe(429)
  s.clock.now += 61_000
  expect((await signIn(s.app, password)).status).toBe(200)
})

test('a right password in between starts the count again (HH-11)', async () => {
  const s = await startSignedIn()
  for (let i = 0; i < 4; i++) await signIn(s.app, 'not the password')
  expect((await signIn(s.app, password)).status).toBe(200)
  for (let i = 0; i < 4; i++) await signIn(s.app, 'not the password')
  expect((await signIn(s.app, password)).status).toBe(200)
})

test('an email with no Member is refused the same way, so the refusal does not say who has an account (HH-11)', async () => {
  const s = await startSignedIn()
  for (let i = 0; i < 5; i++) expect((await signIn(s.app, 'not the password', 'nobody@example.test')).status).toBe(401)
  expect((await signIn(s.app, 'not the password', 'nobody@example.test')).status).toBe(429)
  // One account's failures do not lock another.
  expect((await signIn(s.app, password)).status).toBe(200)
})

test('wrong passwords sent all at once get no more than five tries (HH-11)', async () => {
  const s = await startSignedIn()
  const answers = await Promise.all(Array.from({ length: 12 }, async () => signIn(s.app, 'not the password')))
  expect(answers.filter((res) => res.status === 401)).toHaveLength(5)
  expect(answers.filter((res) => res.status === 429)).toHaveLength(7)
  expect((await signIn(s.app, password)).status).toBe(429)
})

test('a right password among wrong ones sent at once forgives only what came before it (HH-11)', async () => {
  const s = await startSignedIn()
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
  // Started in this order, a tick apart, and all running at once: the right one first, then six wrong ones.
  const sent: Promise<Response>[] = []
  for (const given of [password, ...Array.from({ length: 6 }, () => 'not the password')]) {
    sent.push(Promise.resolve(signIn(s.app, given, given === password ? 'asha@example.test' : 'Asha@Example.test')))
    await tick()
  }
  expect((await Promise.all(sent)).map((res) => res.status)).toEqual([200, 401, 401, 401, 401, 401, 429])
  expect((await signIn(s.app, password)).status).toBe(429)
})

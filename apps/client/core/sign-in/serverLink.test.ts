import { expect, test } from 'vitest'
import { qrOf, SETUP_PASSWORD, startFresh } from '@almirah/server/test-support'
import { parseServerLink } from './serverLink'

test('a typed address becomes an HTTPS server origin (APP-2)', () => {
  expect(parseServerLink(' almirah.example.ts.net ')).toEqual({ server: 'https://almirah.example.ts.net' })
  expect(parseServerLink('https://almirah.example.ts.net/some/page')).toEqual({ server: 'https://almirah.example.ts.net' })
})

test('a scanned setup QR code gives the server, the pairing token and the public key (APP-2, HH-3)', () => {
  expect(parseServerLink('https://almirah.example.ts.net:8443/setup?token=0123abcd&key=TWFkZS11cA')).toEqual({
    server: 'https://almirah.example.ts.net:8443',
    pairingToken: '0123abcd',
    publicKey: 'TWFkZS11cA',
  })
})

test('plain HTTP is refused, apart from localhost (APP-4)', () => {
  expect(parseServerLink('http://almirah.example.test')).toBeNull()
  expect(parseServerLink('http://192.168.1.20:8080/setup?token=0123abcd')).toBeNull()
  expect(parseServerLink('http://localhost:8080')).toEqual({ server: 'http://localhost:8080' })
  expect(parseServerLink('not an address')).toBeNull()
  expect(parseServerLink('almirah://setup')).toBeNull()
})

test('a scanned invite QR code gives the server, the invite token and the public key, and no pairing token (APP-2, HH-14)', () => {
  expect(parseServerLink('https://almirah.example.ts.net/invite?token=0123abcd&key=TWFkZS11cA')).toEqual({
    server: 'https://almirah.example.ts.net',
    inviteToken: '0123abcd',
    publicKey: 'TWFkZS11cA',
  })
})

test('the QR code a real server shows behind an HTTPS proxy, with PUBLIC_URL set, is one the app accepts (APP-2, HH-3, OPS-6)', async () => {
  const { app, db } = await startFresh({ publicUrl: 'https://almirah.example.ts.net' })
  // The proxy ends HTTPS and speaks plain HTTP to the server.
  const page = await (await app.request('http://10.0.0.5:8080/setup', { method: 'POST', body: new URLSearchParams({ setupPassword: SETUP_PASSWORD }) })).text()
  const token = /name="token" value="([0-9a-f]{32})"/.exec(page)![1]!
  // Setup saves the public key the QR carries; then the QR on the page can be matched exactly.
  const fields = { token, almirahName: 'The Example Family', name: 'Asha Example', email: 'asha@example.test', password: 'made-up horse battery' }
  await app.request('/setup', { method: 'POST', body: new URLSearchParams(fields) })
  const { public_key } = await db.selectFrom('almirah').select('public_key').executeTakeFirstOrThrow()
  const link = `https://almirah.example.ts.net/setup#token=${token}&key=${public_key}`
  expect(page).toContain(await qrOf(link))
  expect(parseServerLink(link)).toEqual({ server: 'https://almirah.example.ts.net', pairingToken: token, publicKey: public_key })
})

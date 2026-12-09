import { expect, test } from 'vitest'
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

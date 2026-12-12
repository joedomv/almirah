import { expect, test } from 'vitest'
import { findSecrets } from './secrets-scan.ts'

// Every sample is made up, and built from pieces so this file passes the scan itself.
const kinds = (text: string, allowed?: Set<string>) => findSecrets(text, allowed).map((hit) => hit.kind)

test('flags something shaped like a PAN', () => {
  expect(kinds('PAN: ' + 'QWERT' + '5678Y')).toEqual(['PAN'])
})

test('flags something shaped like an account number', () => {
  expect(kinds('A/c no. ' + '5010' + '01234' + '56789 debited')).toEqual(['account number'])
})

test.each([
  ['a Google access token', 'ya29' + '.a0MadeUpMadeUpMadeUpMadeUp'],
  ['a GitHub token', 'ghp' + '_MadeUpMadeUpMadeUpMadeUpMadeUpMadeUp'],
  ['an API key', 'sk' + '-madeupmadeupmadeupmadeupmadeup'],
  ['a JSON web token', 'eyJ' + 'hbGciOiJIUzI1NiJ9.' + 'eyJ' + 'zdWIiOiJtYWRlLXVwIn0.c2lnbmF0dXJl'],
  ['a private key', '-----BEGIN RSA ' + 'PRIVATE KEY-----'],
])('flags %s', (_name, sample) => {
  expect(kinds(`value = "${sample}"`)).toEqual(['token'])
})

test('reports the line of each hit', () => {
  expect(findSecrets('one\ntwo ' + 'ABCDE' + '1234F')).toEqual([{ kind: 'PAN', line: 2, match: 'ABCDE' + '1234F' }])
})

test('passes ordinary text: masked numbers, amounts, dates, ids and hashes', () => {
  const text = [
    'Rs.1,25,000.00 debited from A/c XX1234 on 03-04-26',
    'requirement TXN-10, port 8080, year 2026, 1234567 paise',
    'id 0193a5e2-7c4b-7d11-9a54-2f6b8c0d1e3f',
    'sha 7cff687a1b2c3d4e5f60718293a4b5c6d7e8f901',
  ].join('\n')
  expect(findSecrets(text)).toEqual([])
})

test('passes a value listed as made up', () => {
  const value = '5010' + '01234' + '56789'
  expect(findSecrets('A/c ' + value, new Set([value]))).toEqual([])
})

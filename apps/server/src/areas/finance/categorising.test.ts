import { expect, test } from 'vitest'
import { merchantOf } from './builtin-merchants.ts'
import { cleaned, judged } from './categorising.ts'

// Who a raw name is (CAT-3) and what the built-in merchant list reads (CAT-7). Every name, handle and number is made up.

test('a UPI payment to an individual is a person, initials and scripts without letter case included (CAT-3)', () => {
  const personal = { channel: 'upi', vpa: '******1234@ibl' } as const
  expect(judged('AARAV N', personal)).toEqual({ kind: 'person', sendable: false })
  expect(cleaned('AARAV N')).toBe('Aarav N')
  expect(judged('मोहन कुमार', personal)).toEqual({ kind: 'person', sendable: false })
  expect(judged('BHARTI SHARMA', personal).kind).toBe('person')
})

test("the bank's own marker decides where it says: a merchant's UPI handle, a card or a mandate is a business (CAT-3)", () => {
  expect(judged('SHREE BALAJI', { channel: 'upi', vpa: 'paytmqr2810050501@paytm' }).kind).toBe('business')
  expect(judged('SAMPLE CLOUD', { channel: 'merchant' }).kind).toBe('business')
})

test('a name that could be a person, with no business evidence in it, is never sent to a cloud model, whatever the channel (review findings 2, 13)', () => {
  // A card descriptor that reads as a sole proprietor's name: a business by the channel, but not sendable.
  expect(judged('RAHUL SHARMA BLR', { channel: 'merchant' })).toEqual({ kind: 'business', sendable: false })
  // Plain words from a channel that says nothing: unclear.
  expect(judged('RAHUL SHARMA', { channel: 'other' })).toEqual({ kind: 'unknown', sendable: false })
  // Business words, a gateway's star or a web address are evidence.
  expect(judged('SAMPLE GARMENTS', { channel: 'upi', vpa: '******1234@ibl' })).toEqual({ kind: 'business', sendable: true })
  expect(judged('CLOUDHOST*SUBSCRIPTION', { channel: 'merchant' })).toEqual({ kind: 'business', sendable: true })
})

test('cleaning drops references and phone numbers anywhere in a name, so one merchant is one name (review finding 10)', () => {
  expect(cleaned('UPI/100000000901/SAMPLE GROCER')).toBe('Sample Grocer')
  expect(cleaned('SAMPLE GROCER 9876543210 BLR')).toBe('Sample Grocer')
})

test('the merchant list reads the merchants it names, and not the names that only look like them (review finding 14)', () => {
  const read = (raw: string) => merchantOf(raw)?.name
  expect(read('BHARTI AIRTEL LTD')).toBe('Airtel')
  expect(read('AIRTEL PAYMENTS BANK')).toBe('Airtel')
  expect(read('BHARTI SHARMA')).toBeUndefined()
  expect(read('APOLLO HOSPITALS ENTERPRISE')).toBe('Apollo Hospitals')
  expect(read('APOLLO PHARMACY 123')).toBe('Apollo Pharmacy')
  expect(read('APOLLO TYRES LTD')).toBeUndefined()
  expect(read('SPENCERS RETAIL')).toBe("Spencer's")
  expect(read('MEERA SPENCER')).toBeUndefined()
  expect(read('INDIGO PAINTS LTD')).toBeUndefined()
  expect(read('INDIGO AIRLINES')).toBe('IndiGo')
  expect(read('JIO RECHARGE')).toBe('Jio')
  expect(read('SHELL INDIA MARKETS')).toBe('Shell')
  expect(read('SHELLY ROY')).toBeUndefined()
})

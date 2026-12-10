import { expect, test } from 'vitest'
import { readerOf } from './ask.ts'

test('a tool is given a reader that can only read: no insert, update, delete or transaction (review finding 11)', () => {
  const scoped = { selectFrom: () => undefined, hidesAny: async () => false, insert: async () => {}, update: async () => true, delete: async () => true, transaction: async () => {}, viewer: {} }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a made-up Scoped with every method, to see which ones a tool is handed
  const reader = readerOf(scoped as unknown as Parameters<typeof readerOf>[0])
  expect(Object.keys(reader).sort()).toEqual(['hidesAny', 'selectFrom'])
})

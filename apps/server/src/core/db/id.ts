import { randomBytes } from 'node:crypto'

// The last id made, and its millisecond: the next one in the same millisecond counts on from it (RFC 9562, 6.2).
let last: Buffer | undefined
let lastMs = -1

/**
 * A UUIDv7 (RFC 9562): every record's id, unique across all tables and sortable by creation time (ADR 0008).
 * Ids made in the same millisecond sort in the order they were made: the first has random low bits, and each next one adds one.
 */
export function newId(now = Date.now()): string {
  let b: Buffer
  if (last && now === lastMs) {
    b = Buffer.from(last)
    // Plus one in the low 56 bits; running past them would take 2^55 ids in one millisecond.
    for (let i = 15; i >= 9; i--) {
      b[i] = (b[i]! + 1) & 0xff
      if (b[i] !== 0) break
    }
  } else {
    b = randomBytes(16)
    b.writeUIntBE(now, 0, 6)
    b[6] = (b[6]! & 0x0f) | 0x70
    b[8] = (b[8]! & 0x3f) | 0x80
    // Half the low bits' range is left to count into.
    b[9] = b[9]! & 0x7f
    lastMs = now
  }
  last = b
  const h = b.toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

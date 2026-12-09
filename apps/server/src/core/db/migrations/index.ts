import type { Migration } from 'kysely/migration'
import * as m0001 from './0001_meta.ts'
import * as m0002a from './0003_people_and_sign_in.ts'
import * as m0002b from './0002_secret.ts'
import * as m0004 from './0004_passkey_and_totp.ts'

// Hand-written migrations (ADR 0001), run in name order. Never edit one that has shipped.
export const migrations: Record<string, Migration> = {
  '0001_meta': m0001,
  '0003_people_and_sign_in': m0002a,
  '0002_secret': m0002b,
  '0004_passkey_and_totp': m0004,
}

import type { Migration } from 'kysely/migration'
import * as m0001 from './0001_meta.ts'
import * as m0002 from './0002_secret.ts'

// Hand-written migrations (ADR 0001), run in name order. Never edit one that has shipped.
export const migrations: Record<string, Migration> = {
  '0001_meta': m0001,
  '0002_secret': m0002,
}

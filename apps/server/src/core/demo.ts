import type { Db } from './db/open.ts'

// A demo Almirah (review finding 1): `almirah demo` loads the Synthetic Almirah and leaves a lasting mark in `meta`. While it
// is there every screen says so, Status says so, and no real Source may be connected. Nothing in the app removes it: real
// data goes in a fresh Almirah.

/** What every screen and Status say of a demo Almirah. */
export const DEMO_LINE = 'Demo Almirah: made-up family'
/** Why a demo Almirah refuses a real Source. */
export const DEMO_REFUSED = 'This Almirah is a demo with a made-up family, so no real Source can be connected to it. For real data, start a fresh Almirah.'

export const isDemo = async (db: Db) => (await db.selectFrom('meta').select('value').where('key', '=', 'demo').executeTakeFirst()) !== undefined
export const markDemo = (db: Db) => db.insertInto('meta').values({ key: 'demo', value: DEMO_LINE }).onConflict((oc) => oc.column('key').doNothing()).execute()

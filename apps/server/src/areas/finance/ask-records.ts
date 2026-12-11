import type { Core } from '../../core/core.ts'
import { accountPath, MAX_ROWS, scopeInput, staleNote, unknownInputs, type FinanceTool } from './ask-common.ts'
import { valuer } from './prices/valuation.ts'

// Finance's Ask tools that list records (ASK-5): Accounts, Transactions and Bills. Every figure goes out through `run`.

/** ASK-5: the Accounts in scope, by Owner (ASK-6), each with its kind, Owner and value today, worked out as net worth does. */
export const accountsTool = (core: Core): FinanceTool => ({
  name: 'accounts',
  description:
    'The Accounts in scope, by Owner, each with its kind, its Owner and what it is worth today in the Home currency (a debt below zero), as the app works it out. The Almirah\'s own Accounts are only in the "almirah" scope. At most 50.',
  inputSchema: { type: 'object', properties: { scope: scopeInput }, required: ['scope'], additionalProperties: false },
  async run(input, run) {
    const { scope, ...extra } = input
    const unknown = unknownInputs(extra)
    if (unknown) return { error: unknown }
    const persons = run.persons(scope)
    if (typeof persons === 'string') return { error: persons }
    const rows = await run.read
      .selectFrom('account')
      .select(['id', 'name', 'kind', 'owner_id', 'private'])
      .where('proposed_for', 'is', null)
      .$if(persons !== undefined, (q) => q.where('owner_id', 'in', persons!))
      .execute()
    rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    const home = await core.homeCurrency()
    const value = await valuer(run.read, rows.map((row) => row.id), run.today, run.today, home)
    let stale = 0
    const listed = rows.slice(0, MAX_ROWS).map((row) => {
      const worth = value.account(row.id, run.today)
      stale += worth?.stale ?? 0
      // Not valued: nothing dated tells its value, or nothing in it could be valued (no price, no rate).
      const valued = worth !== undefined && !(worth.unvalued > 0 && worth.valueMinor === 0)
      return {
        name: run.label(row.name),
        kind: row.kind,
        owner: row.owner_id === null ? 'the Almirah' : run.person(row.owner_id),
        ...(row.private === 1 && { private: true }),
        value: valued ? run.amount(worth.valueMinor, home) : 'not valued',
      }
    })
    const notes = staleNote(stale, run)
    return {
      result: { on: run.date(run.today), accounts: listed, ...(rows.length > MAX_ROWS && { notListed: `and ${run.count(rows.length - MAX_ROWS)} more` }), ...(notes.length && { note: notes[0] }) },
      links: rows.slice(0, MAX_ROWS).map((row) => ({ table: 'account', id: row.id, title: row.name, path: accountPath(row.id) })),
      used: { account: rows.map((row) => row.id) },
      asVisibleToYou: await run.read.hidesAny('account', persons && { owner_id: persons }),
      notes,
    }
  },
})

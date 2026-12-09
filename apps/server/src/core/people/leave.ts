import type { Declaration, Scoped, Writer } from '../visibility/visibility.ts'

// The tables are known only from the declarations, at run time.
type Any = any
type Row = Record<string, unknown>

/**
 * A Person's Private records, table by table, parents before children (HH-28): every record they own that is Private,
 * and every record that inherits from one. Read as that Person, so nothing they cannot see is ever included.
 */
export async function privateRecordsOf(declared: Readonly<Record<string, Declaration>>, scoped: Scoped<Any>, personId: string): Promise<Record<string, Row[]>> {
  const records: Record<string, Row[]> = {}
  for (const [table, declaration] of Object.entries(declared)) {
    if (!('owner' in declaration) || !declaration.owner || !('private' in declaration) || !declaration.private) continue
    records[table] = await scoped.selectFrom(table).selectAll().where(declaration.owner, '=', personId).where(declaration.private, '=', 1).execute()
  }
  // Children, then their children, until a pass adds no table.
  for (let grew = true; grew; ) {
    grew = false
    for (const [table, declaration] of Object.entries(declared)) {
      const parent = 'inherits' in declaration ? records[declaration.inherits] : undefined
      if (!parent || !('via' in declaration) || table in records) continue
      const ids = parent.map((row) => row.id)
      records[table] = ids.length ? await scoped.selectFrom(table).selectAll().where(declaration.via, 'in', ids).execute() : []
      grew = true
    }
  }
  return records
}

/** Deletes what `privateRecordsOf` found, children before parents, so nothing is left pointing at a deleted record. */
export async function deleteRecords(write: Writer<Any>, records: Record<string, Row[]>) {
  for (const [table, rows] of Object.entries(records).reverse()) for (const row of rows) await write.delete(table, String(row.id))
}

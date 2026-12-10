import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { Kysely } from 'kysely'
import type { Core, SignedIn } from '../core.ts'
import type { Db } from '../db/open.ts'
import type { Documents, State } from '../documents/documents.ts'
import type { Declaration, Visibility, Writer } from '../visibility/visibility.ts'
import { Refusal, stopBeingFull } from './routes.ts'
import { TAR_END, tarHeader, tarPadding } from './tar.ts'

/** A Document's file name extension in the archive, by its type. */
const extensionOf = (type: string) => ({ 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' })[type] ?? 'bin'

// The tables are known only from the declarations, at run time.
type Any = any
type Row = Record<string, unknown>
type Owned = Extract<Declaration, { owner: string }>

const ownedBy = (declaration: Declaration): declaration is Owned => 'owner' in declaration && typeof declaration.owner === 'string' && declaration.owner !== 'id'

/**
 * A Person's Private records, table by table, parents before children (HH-28): every record they own that is Private,
 * and every record that inherits from one. Read as that Person, so nothing they cannot see is ever included.
 */
export async function privateRecordsOf(declared: Readonly<Record<string, Declaration>>, read: Writer<Any>, personId: string): Promise<Record<string, Row[]>> {
  const records: Record<string, Row[]> = {}
  for (const [table, declaration] of Object.entries(declared)) {
    if (!ownedBy(declaration) || !declaration.private) continue
    records[table] = await read.selectFrom(table).selectAll().where(declaration.owner, '=', personId).where(declaration.private, '=', 1).orderBy('id').execute()
  }
  // Children, then their children, until a pass adds no table.
  for (let grew = true; grew; ) {
    grew = false
    for (const [table, declaration] of Object.entries(declared)) {
      const parent = 'inherits' in declaration ? records[declaration.inherits] : undefined
      if (!parent || !('via' in declaration) || table in records) continue
      const ids = parent.map((row) => row.id)
      records[table] = ids.length ? await read.selectFrom(table).selectAll().where(declaration.via, 'in', ids).orderBy('id').execute() : []
      grew = true
    }
  }
  return records
}

/** The records a Person owns that others can see: they stay when that Person leaves, and need a new Owner (HH-27). */
async function sharedRecordsOf(declared: Readonly<Record<string, Declaration>>, read: Writer<Any>, personId: string) {
  const shared: { table: string; id: string; name: string }[] = []
  for (const [table, declaration] of Object.entries(declared)) {
    if (!ownedBy(declaration) || declaration.goesWithOwner) continue
    let query = read.selectFrom(table).selectAll().where(declaration.owner, '=', personId)
    if (declaration.private) query = query.where(declaration.private, '=', 0)
    for (const row of await query.orderBy('id').execute()) shared.push({ table, id: String(row.id), name: typeof row.name === 'string' ? row.name : table })
  }
  return shared
}

/** What proves the archive a Member saved is the one about to be deleted (HH-28). */
const digestOf = (records: Record<string, Row[]>) => createHash('sha256').update(JSON.stringify(records)).digest('hex')

/**
 * Leaving (HH-27, HH-28), in two steps. `GET /archive` hands the Member their Private records, as often as they like,
 * and changes nothing. `POST /leave` takes the digest of the archive they saved and a new Owner for each shared record;
 * then, in one transaction, the records are handed over and deleted and the login ends.
 * It holds the database because ending a login is sign-in code (HH-23): the records themselves go through the Viewer's Writer.
 */
export function leaveRoutes({ core, db, visibility, documents }: { core: Core; db: Db; visibility: Visibility; documents: Documents }) {
  /** The hashes of the Private Documents among a Member's records. */
  const hashesIn = (records: Record<string, Row[]>) => [...new Set((records.document ?? []).map((row) => String(row.hash)))]

  return new Hono<SignedIn<Any>>()
    .get('/me/archive', core.signedIn<Any>(), async (c) => {
      const { scoped, viewer } = c.var
      const records = await privateRecordsOf(core.declared(), scoped, viewer.personId)
      const shared = await sharedRecordsOf(core.declared(), scoped, viewer.personId)
      // Who a shared record can go to, besides the Almirah: the Persons this Member can see, who have not left.
      const newOwners = await scoped
        .selectFrom('person')
        .leftJoin('member', 'member.personId', 'person.id')
        .select(['person.id', 'person.name'])
        .where('person.id', '!=', viewer.personId)
        .where('member.left_at', 'is', null)
        .orderBy('person.name')
        .execute()
      return c.json({ digest: digestOf(records), shared, newOwners }, 200)
    })
    // The archive a Member saves before leaving (HH-28): a tar file of `records.json` and each Private Document's file, named
    // by its hash. Streamed one Document at a time, so no more than one file is ever held (review finding 5). With
    // `digest`, sent only while the records still have it, so the file saved is the one leaving confirms. The digest covers
    // the files too: each record names its file by content hash.
    .get('/me/archive.tar', core.signedIn<Any>(), async (c) => {
      const { scoped, viewer } = c.var
      const records = await privateRecordsOf(core.declared(), scoped, viewer.personId)
      const digest = digestOf(records)
      const asked = c.req.query('digest')
      if (asked !== undefined && asked !== digest) return c.json({ error: 'Your Private records have changed. Save them again.' }, 409)
      const files = [...new Map((records.document ?? []).map((row) => [String(row.hash), `documents/${String(row.hash)}.${extensionOf(String(row.type))}`])).entries()]
      const json = Buffer.from(JSON.stringify(records, null, 2))
      let next = -1
      const body = new ReadableStream<Uint8Array>({
        async pull(stream) {
          if (next === -1) {
            stream.enqueue(tarHeader('records.json', json.length))
            stream.enqueue(json)
            stream.enqueue(tarPadding(json.length))
          } else if (next < files.length) {
            const [hash, name] = files[next]!
            const bytes = await documents.bytes(hash)
            stream.enqueue(tarHeader(name, bytes.length))
            stream.enqueue(bytes)
            stream.enqueue(tarPadding(bytes.length))
          } else {
            stream.enqueue(TAR_END)
            stream.close()
          }
          next++
        },
      })
      const day = new Date(core.now()).toISOString().slice(0, 10)
      return c.body(body, 200, {
        'content-type': 'application/x-tar',
        'content-disposition': `attachment; filename="almirah-private-records-${day}.tar"`,
        'x-archive-digest': digest,
        'cache-control': 'private, no-store',
      })
    })
    .post(
      '/me/leave',
      core.signedIn<Any>(),
      validator('json', (body: unknown, c) => {
        const sent = typeof body === 'object' && body !== null ? { ...body } : {}
        const digest = 'digest' in sent && typeof sent.digest === 'string' ? sent.digest : null
        const owners = 'owners' in sent && typeof sent.owners === 'object' && sent.owners !== null ? { ...sent.owners } : null
        if (!digest || !owners) return c.json({ error: 'Send {"digest": "…", "owners": {record: Person or null}}. Save your archive first.' }, 400)
        const checked: Record<string, string | null> = {}
        for (const [id, owner] of Object.entries(owners)) {
          if (owner !== null && typeof owner !== 'string') return c.json({ error: 'Each new Owner is a Person, or null for the Almirah.' }, 400)
          checked[id] = owner
        }
        return { digest, owners: checked }
      }),
      async (c) => {
        const { viewer } = c.var
        const { digest, owners } = c.req.valid('json')
        const leftAt = new Date(core.now()).toISOString()
        let deleted: string[] = []
        // Each shared PDF's state for its new Owner, worked out before the transaction: opening a PDF takes a child process (review finding 9).
        const pdfs = await c.var.scoped.selectFrom('document').select(['id', 'hash', 'owner_id']).where('owner_id', '=', viewer.personId).where('private', '=', 0).where('type', '=', 'application/pdf').execute()
        const states = new Map<string, State>()
        for (const pdf of pdfs) if (owners[pdf.id] !== undefined) states.set(pdf.id, await documents.stateFor(pdf.hash, owners[pdf.id] ?? null))
        try {
          await db.transaction().execute(async (trx) => {
            const write = visibility.writerIn<Any>(viewer, trx)
            const member = await trx.selectFrom('member').select(['id', 'role']).where('personId', '=', viewer.personId).where('left_at', 'is', null).executeTakeFirstOrThrow()
            if (member.role === 'full') await stopBeingFull(write, viewer.personId)
            const records = await privateRecordsOf(core.declared(), write, viewer.personId)
            deleted = hashesIn(records)
            if (digestOf(records) !== digest) throw new Refusal(409, 'Your Private records have changed since you saved them. Save them again, then leave.')
            for (const record of await sharedRecordsOf(core.declared(), write, viewer.personId)) {
              const owner = owners[record.id]
              if (owner === undefined || owner === viewer.personId) throw new Refusal(400, `Choose a new Owner for ${record.name}: another Person, or the Almirah.`)
              if (owner !== null && !(await trx.selectFrom('person').select('id').where('id', '=', owner).executeTakeFirst())) throw new Refusal(400, `There is no such Person to own ${record.name}.`)
              // An exception to HH-23a: the Owner hands it over even when they will not see it afterwards (a Limited Member's to the Almirah).
              const declaration = core.declared()[record.table]
              const untyped: Kysely<Any> = trx
              if (declaration && ownedBy(declaration)) await untyped.updateTable(record.table).set({ [declaration.owner]: owner }).where('id', '=', record.id).execute()
              if (record.table === 'document') {
                const document = await trx.selectFrom('document').select(['id', 'name', 'source', 'type']).where('id', '=', record.id).executeTakeFirstOrThrow()
                const state = document.type === 'application/pdf' ? states.get(record.id) : 'open'
                if (!state) throw new Refusal(409, 'Your Documents changed while you were leaving. Try again.')
                await documents.handOver(trx, document, owner, state)
              }
            }
            // Records never handed to anyone else go with their Owner, such as a Gmail connection.
            for (const [table, declaration] of Object.entries(core.declared())) {
              if (!ownedBy(declaration) || !declaration.goesWithOwner) continue
              for (const row of await write.selectFrom(table).select('id').where(declaration.owner, '=', viewer.personId).execute()) await write.delete(table, String(row.id))
            }
            // And every secret the Person owns, such as their Gmail refresh token.
            await trx.deleteFrom('secret').where('owner', '=', viewer.personId).execute()
            // Children before parents, so nothing is left pointing at a deleted record.
            for (const [table, rows] of Object.entries(records).reverse()) for (const row of rows) await write.delete(table, String(row.id))
            // HH-27: the login ends with the records, in the same transaction: no session, password, passkey, authenticator or reset link survives.
            await trx.updateTable('member').set({ left_at: leftAt }).where('id', '=', member.id).execute()
            for (const table of ['session', 'credential', 'passkey', 'totp'] as const) await trx.deleteFrom(table).where('userId', '=', member.id).execute()
            await trx.deleteFrom('verification').where('identifier', 'like', 'reset-password:%').where('value', '=', member.id).execute()
          })
        } catch (e) {
          if (e instanceof Refusal) return c.json({ error: e.message }, e.status)
          throw e
        }
        // After the commit: a deleted Document's file goes too, unless another Document still names it (CAP-32).
        // In a transaction, as an upload's record is, so a Document recorded meanwhile either names the file first or writes it again.
        for (const hash of deleted) {
          await db.transaction().execute(async (trx) => {
            if (!(await trx.selectFrom('document').select('id').where('hash', '=', hash).executeTakeFirst())) documents.drop(hash)
          })
        }
        return c.json({ leftAt }, 200)
      },
    )
}

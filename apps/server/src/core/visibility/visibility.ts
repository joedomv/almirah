import SQLite from 'better-sqlite3'
import {
  AliasNode,
  expressionBuilder,
  FromNode,
  IdentifierNode,
  OperationNodeTransformer,
  SelectQueryNode,
  TableNode,
  type Expression,
  type Insertable,
  type JoinNode,
  type Kysely,
  type OperationNode,
  QueryCreator,
  type QueryExecutor,
  type RawNode,
  type SqlBool,
  type Updateable,
} from 'kysely'

/**
 * Who is asking (GLOSSARY: Viewer). `guardianOf` holds the Persons this Viewer is a Guardian of.
 * Build one with `viewerOf` in `core/people/viewer.ts`, never by hand outside tests.
 */
export interface Viewer {
  personId: string
  role: 'full' | 'limited'
  guardianOf: readonly string[]
}

/**
 * How a table's records are seen (HH-24). Every record has a text `id` column.
 * - `{ owner, private }`: the columns holding the Owner (a Person's id, or null for the Almirah) and the Private flag (0 or 1).
 *   Leave `private` out for a table whose records are never Private. `owner: null` means the Almirah owns every record.
 *   `internalUse` on an Almirah-owned table: why the server itself reads all of it, whoever it acts for (`internal`).
 *   `goesWithOwner`: a record never handed to anyone else, such as a Gmail connection: deleted when its Owner leaves (HH-27).
 *   `heldFor`: a column holding a Person's id. While it is set, that Person alone sees the record and all that inherits from
 *   it: not their Guardian, nobody else; to anyone else it is no record at all, and `hidesAny` does not count it. Only that
 *   Person sets it, to themselves, and only they clear it. A proposed Account is held for the Member whose inbox it came from (TXN-7).
 *   An Almirah-owned table may be held too: a Payee nothing links yet is seen by the Member whose Transaction made it (CAT-1).
 *   `everyMember` on an Almirah-owned table: a list every Member reads, a Limited Member too, such as the Category list
 *   (CAT-5). Writing it is still for whoever the routes allow.
 * - `{ inherits, via }`: seen exactly when the record of `inherits` whose id is in column `via` is seen.
 *   `governs: { table, via }` (or a list of them): this table links records of `table` (by their id in column `via`); a linked record is seen
 *   exactly when a link to it is, whatever its own Owner and Private say. A Capture behind a Transaction follows its Account (TXN-8).
 *   `heldFor` on an inheriting table: while set, that Person alone sees the record, and only while they see its parent;
 *   set and cleared as above. A Review item is held for the Member it is meant for, and inherits from its Capture (APP-12).
 *   `also`: more parents, each `{ inherits, via }`; the record is seen only when each one it names is too, and a null
 *   column names none. A Transfer is seen by a Viewer who sees its debit, its credit if it has one, and the Account it
 *   goes into, so it never tells anyone of a side or an Account they cannot see (TXN-18).
 * `example` is a made-up record, without its id, Owner, Private or `via` columns: the privacy suite inserts it to test the table.
 * Only a table the Almirah owns outright may leave it out: nothing in it is ever hidden from a Full Member, or shown to anyone else.
 * Give one anyway when the table starts empty, so the suite has a record to test with.
 */
/** A link an inheriting table holds, in column `via`, to a record of `table` that is seen through it. */
export interface Governed {
  table: string
  via: string
}

export type Declaration =
  | { owner: null; heldFor?: string; everyMember?: true; example?: Record<string, unknown>; internalUse?: string }
  | { owner: string; private?: string; goesWithOwner?: true; heldFor?: string; example: Record<string, unknown> }
  | { inherits: string; via: string; also?: readonly { inherits: string; via: string }[]; governs?: Governed | readonly Governed[]; heldFor?: string; example: Record<string, unknown> }

/** A write that the visibility rules do not allow. The message can be shown to the Member. */
export class Refused extends Error {}

/** Reading, adding and changing records as one Viewer. Inside a transaction, reads see its writes. */
export interface Writer<DB> {
  /** Whom it writes as: a record held for someone can only be held for them. */
  readonly viewer: Viewer
  /** A Kysely query that sees only the Viewer's records, in every join and subquery. An undeclared table throws. */
  selectFrom: QueryCreator<DB>['selectFrom']
  /**
   * Adds a record. Throws `Refused` unless the Viewer can see the result, and may mark it Private only as HH-22 allows.
   * A reference to a record that is hidden or missing is refused the same way.
   */
  insert<T extends keyof DB & string>(table: T, row: Insertable<DB[T]> & { id: string }): Promise<void>
  /**
   * Changes a record by id. False when the Viewer can see no such record. Throws `Refused` as `insert` does,
   * and when it changes the Owner or Private without the say of the Owner as it stands (HH-22).
   */
  update<T extends keyof DB & string>(table: T, id: string, patch: Updateable<DB[T]>): Promise<boolean>
  /** Deletes a record by id. False when the Viewer can see no such record. Throws `Refused` while another record refers to it. */
  delete<T extends keyof DB & string>(table: T, id: string): Promise<boolean>
  /**
   * Whether every Member who has not left and sees record `id` of `table` also sees each of `others`, as each of them
   * would. For a rule that must tell nobody of a record they cannot see (ADR 0014: a Bill shown paid by a payment). False
   * when one of `others` does not exist.
   */
  alsoSeen(table: keyof DB & string, id: string, others: readonly { table: keyof DB & string; id: string }[]): Promise<boolean>
  /**
   * The ids of the records of `table` whose `columns` name `id`, whether this Viewer sees them or not: for such a rule
   * (the legs of a Transfer), never for an answer.
   */
  linked(table: keyof DB & string, columns: readonly string[], id: string): Promise<string[]>
}

/** Reads and writes on a fixed list of tables, and nothing else (`Visibility.limitedTo`). */
export interface Limited<DB> {
  selectFrom: QueryCreator<DB>['selectFrom']
  insert<T extends keyof DB & string>(table: T, row: Insertable<DB[T]> & { id: string }): Promise<void>
  /** False when there is no such record. */
  update<T extends keyof DB & string>(table: T, id: string, patch: Updateable<DB[T]>): Promise<boolean>
  delete<T extends keyof DB & string>(table: T, id: string): Promise<boolean>
}

/** The only way routes and Ask tools read or change records (HH-23): everything is limited to what the Viewer may see. */
export interface Scoped<DB> extends Writer<DB> {
  /**
   * True when the table holds a record this Viewer cannot see: what "As visible to you" is shown for (APP-10).
   * Always true for a Limited Member, so it never says whether anyone else has a record. `matching` counts only records
   * whose columns hold one of the values given, such as the Accounts that would be in one total (HLD-21).
   */
  hidesAny(table: keyof DB & string, matching?: Record<string, readonly unknown[]>): Promise<boolean>
  /** Several writes that happen together or not at all: if `run` throws, none of them is kept. */
  transaction<T>(run: (write: Writer<DB>) => Promise<T>): Promise<T>
}

export interface Visibility {
  declare(tables: Record<string, Declaration>): void
  /** Every declaration so far: the privacy suite walks it. */
  declared(): Readonly<Record<string, Declaration>>
  scoped<DB>(viewer: Viewer): Scoped<DB>
  /**
   * The Writer of one Viewer inside a transaction the caller opened on the database. Only the core's sign-in code
   * holds the database (HH-23): leaving uses this so the Member's records and their login change together.
   */
  writerIn<DB>(viewer: Viewer, trx: Kysely<Any>): Writer<DB>
  /**
   * Every record of an Almirah-owned table, for the server's own work, such as searching a Limited Member's inbox for the
   * Tracked senders they cannot see (CAP-33). Only a table whose declaration names its `internalUse`; never for an answer.
   */
  internal<DB>(): { selectFrom: QueryCreator<DB>['selectFrom'] }
  /**
   * Reads and writes on the named tables only, as no one: for a job about the Almirah's public data (ADR 0004, #57). Any
   * other table, in a join, a subquery or raw SQL included, is refused. No Viewer, no visibility rule, no link following.
   */
  limitedTo<DB>(tables: readonly (keyof DB & string)[]): Limited<DB>
  /** True only for a reader this layer handed out (`scoped`, `writerIn`, `internal`): for code that must refuse any other, such as the database. */
  issued(reader: unknown): boolean
}

// The tables a query names are known only when it runs, so the builders here are untyped.
type Any = any

export function createVisibility(db: Kysely<Any>): Visibility {
  const declarations: Record<string, Declaration> = {}
  // Every reader handed out, so a boundary can tell one from a look-alike built on the database.
  const handedOut = new WeakSet<object>()
  const issue = <T extends object>(reader: T): T => {
    handedOut.add(reader)
    return reader
  }
  const declarationOf = (table: string): Declaration => {
    const declaration = declarations[table]
    if (!declaration) throw new Error(`Table "${table}" has no visibility declaration, so it cannot be used through scoped(viewer) (HH-24).`)
    return declaration
  }

  /** The parents an inheriting record names: its own, and those in `also`, which a null column leaves out. */
  const parentsOf = (declaration: { inherits: string; via: string; also?: readonly { inherits: string; via: string }[] }) => [
    { inherits: declaration.inherits, via: declaration.via, optional: false },
    ...(declaration.also ?? []).map((parent) => ({ ...parent, optional: true })),
  ]
  /** `table`'s column `via` names a record of `parent` that `which` says of; for an optional parent, a null column is enough too. */
  const names = (table: string, { inherits: parent, via, optional }: ReturnType<typeof parentsOf>[number], which: Expression<SqlBool>, none: boolean) => {
    const eb = expressionBuilder<Any, Any>()
    const named = eb(eb.ref(`${table}.${via}`), 'in', eb.selectFrom(parent).select(`${parent}.id`).where(which))
    return optional && none ? eb.or([eb(eb.ref(`${table}.${via}`), 'is', null), named]) : named
  }

  /** The tables whose declaration `governs` this one: each one's link decides how a linked record is seen. */
  const linksTo = (table: string) =>
    Object.entries(declarations).flatMap(([linking, d]) => ('governs' in d && d.governs ? [d.governs].flat().filter((link) => link.table === table).map(({ via }) => ({ linking, via })) : []))

  /** The one visibility rule (HH-21), as SQL over `table`'s own columns. */
  const visible = (viewer: Viewer, table: string): Expression<SqlBool> => {
    const eb = expressionBuilder<Any, Any>()
    const own = ownRule(viewer, table)
    const links = linksTo(table)
    if (!links.length) return own
    const id = eb.ref(`${table}.id`)
    // Linked: seen when a link to it is. Not linked: its own rule.
    return eb.or([
      // A link column may be null (no Payee yet): `not in` a list holding null is never true, so nulls are left out.
      eb.and([own, ...links.map(({ linking, via }) => eb.not(eb(id, 'in', eb.selectFrom(linking).select(`${linking}.${via}`).where(`${linking}.${via}`, 'is not', null))))]),
      ...links.map(({ linking, via }) => eb(id, 'in', eb.selectFrom(linking).select(`${linking}.${via}`).where(`${linking}.${via}`, 'is not', null).where(visible(viewer, linking)))),
    ])
  }
  const ownRule = (viewer: Viewer, table: string): Expression<SqlBool> => {
    const eb = expressionBuilder<Any, Any>()
    const declaration = declarationOf(table)
    if ('inherits' in declaration) {
      const inherited = eb.and(parentsOf(declaration).map((parent) => names(table, parent, visible(viewer, parent.inherits), true)))
      return declaration.heldFor ? heldOr(viewer, table, declaration.heldFor, inherited) : inherited
    }
    const any: Expression<SqlBool>[] = []
    if (declaration.owner === null && declaration.everyMember) any.push(eb.lit(true))
    // The Viewer is its Owner, or a Guardian of its Owner.
    if (declaration.owner) any.push(eb(eb.ref(`${table}.${declaration.owner}`), 'in', [viewer.personId, ...viewer.guardianOf]))
    // The Viewer is a Full Member and the record is not Private.
    if (viewer.role === 'full') any.push('private' in declaration && declaration.private ? eb(eb.ref(`${table}.${declaration.private}`), '=', 0) : eb.lit(true))
    const usual = any.length ? eb.or(any) : eb.lit(false)
    return 'heldFor' in declaration && declaration.heldFor ? heldOr(viewer, table, declaration.heldFor, usual) : usual
  }
  /**
   * Held: for that Person alone (and, for an inheriting record, only while they see its parent too). Not held: `usual`.
   * Never NULL, so `not visible` (hidesAny) means what it says.
   */
  const heldOr = (viewer: Viewer, table: string, column: string, usual: Expression<SqlBool>): Expression<SqlBool> => {
    const eb = expressionBuilder<Any, Any>()
    const heldFor = eb.ref(`${table}.${column}`)
    const forViewer = eb.and([eb(heldFor, 'is not', null), eb(heldFor, '=', viewer.personId)])
    const declaration = declarationOf(table)
    return eb.or([eb.and([eb(heldFor, 'is', null), usual]), 'inherits' in declaration ? eb.and([forViewer, usual]) : forViewer])
  }

  /** The records of `table` held for someone, directly or through what they inherit from: `hidesAny` never counts these. */
  const held = (table: string): Expression<SqlBool> => {
    const eb = expressionBuilder<Any, Any>()
    const declaration = declarationOf(table)
    if ('inherits' in declaration) {
      const viaParent = eb.or(parentsOf(declaration).map((parent) => names(table, parent, held(parent.inherits), false)))
      return declaration.heldFor ? eb.or([viaParent, eb(eb.ref(`${table}.${declaration.heldFor}`), 'is not', null)]) : viaParent
    }
    return 'heldFor' in declaration && declaration.heldFor ? eb(eb.ref(`${table}.${declaration.heldFor}`), 'is not', null) : eb.lit(false)
  }

  /**
   * Rewrites every table a query reads into "the rows of that table this Viewer may see"; or, given `tables` and no Viewer,
   * refuses any table not among them and leaves the rest as they are (`limitedTo`).
   */
  class Scoper extends OperationNodeTransformer {
    readonly #viewer: Viewer | null
    readonly #tables: ReadonlySet<string> | undefined
    constructor(viewer: Viewer | null, tables?: ReadonlySet<string>) {
      super()
      this.#viewer = viewer
      this.#tables = tables
    }
    #scope = (node: OperationNode): OperationNode => {
      const table = TableNode.is(node) ? node : AliasNode.is(node) && TableNode.is(node.node) ? node.node : undefined
      if (!table) {
        // A subquery was rewritten on the way down. Anything else, raw SQL above all, could name a table unseen.
        if (AliasNode.is(node) && SelectQueryNode.is(node.node)) return node
        throw new Error('scoped(viewer) reads only tables and subqueries, never raw SQL.')
      }
      const name = table.table.identifier.name
      if (!this.#viewer) {
        if (!this.#tables?.has(name)) throw new Error(`This job did not name the table "${name}"; it may read only the tables it named.`)
        return node
      }
      const rows = expressionBuilder<Any, Any>().selectFrom(name).selectAll().where(visible(this.#viewer, name)).toOperationNode()
      return AliasNode.create(rows, AliasNode.is(node) ? node.alias : IdentifierNode.create(name))
    }
    // Children first: the rows we put in must not be rewritten again.
    protected override transformFrom(node: FromNode, queryId?: Any): FromNode {
      return FromNode.create(super.transformFrom(node, queryId).froms.map(this.#scope))
    }
    protected override transformJoin(node: JoinNode, queryId?: Any): JoinNode {
      const join = super.transformJoin(node, queryId)
      return { ...join, table: this.#scope(join.table) }
    }
    // Raw SQL is opaque to the rewrite, so anything in it that could name a table is refused (SQLite also allows `x in tablename`).
    protected override transformRaw(node: RawNode, queryId?: Any): RawNode {
      if (/\b(select|from|join|in|with|values|pragma)\b/i.test(node.sqlFragments.join(' '))) {
        throw new Error('scoped(viewer) refuses raw SQL that reads a table. Build that part with the query builder.')
      }
      return super.transformRaw(node, queryId)
    }
  }

  /**
   * Runs queries for one Viewer. Scoping happens here, when the query is compiled, so it is the last thing done to it:
   * whatever plugin a caller adds to a query runs before, and what it produces is scoped like anything else.
   * Only what this executor compiled is ever run.
   */
  const scopedExecutor = (inner: QueryExecutor, scoper: Scoper): QueryExecutor => {
    const compiled = new WeakSet<object>()
    const wrap = (next: QueryExecutor) => scopedExecutor(next, scoper)
    const mine = <Q extends object>(query: Q): Q => {
      if (!compiled.has(query)) throw new Error('scoped(viewer) runs only the queries it compiled itself.')
      return query
    }
    return {
      get adapter() {
        return inner.adapter
      },
      get plugins() {
        return inner.plugins
      },
      transformQuery: (node, queryId) => inner.transformQuery(node, queryId),
      compileQuery: (node, queryId) => {
        if (!SelectQueryNode.is(node)) throw new Error('scoped(viewer) only runs select queries.')
        const query = inner.compileQuery(scoper.transformNode(node, queryId), queryId)
        compiled.add(query)
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- compileQuery is generic in its row type, which scoping does not change
        return query as never
      },
      executeQuery: (query, options) => inner.executeQuery(mine(query), options),
      stream: (query, chunkSize, options) => inner.stream(mine(query), chunkSize, options),
      provideConnection: (consumer, options) => inner.provideConnection(consumer, options),
      withConnectionProvider: (provider) => wrap(inner.withConnectionProvider(provider)),
      withPlugin: (plugin) => wrap(inner.withPlugin(plugin)),
      withPlugins: (plugins) => wrap(inner.withPlugins(plugins)),
      withPluginAtFront: (plugin) => wrap(inner.withPluginAtFront(plugin)),
      withoutPlugins: () => wrap(inner.withoutPlugins()),
    }
  }

  const SAME_AS_MISSING = 'You can only add or change records you can see.'

  /** The writes of one Viewer over one connection: the database, or a transaction already open. */
  const readerOn = (viewer: Viewer, conn: Kysely<Any>) => new QueryCreator<Any>({ executor: scopedExecutor(conn.getExecutor(), new Scoper(viewer)) })
  const writer = (viewer: Viewer, conn: Kysely<Any>): Writer<Any> => {
    const reader = readerOn(viewer, conn)
    const seen = (table: string, id: unknown) =>
      conn.selectFrom(table).selectAll(table).where(`${table}.id`, '=', id).where(visible(viewer, table)).executeTakeFirst()
    // HH-22: who may decide a record's Owner and whether it is Private: that Owner or their Guardian; for the Almirah's records, any Full Member.
    const speaksFor = (owner: unknown) => (owner === null ? viewer.role === 'full' : owner === viewer.personId || (typeof owner === 'string' && viewer.guardianOf.includes(owner)))
    const ownerRule = 'Only its Owner, or a Guardian of its Owner, can mark a record Private or change who owns it.'
    // A record is held when it is added, by the Person it is held for; later it can only be let go, by them.
    const heldRule = (declaration: Declaration, before: Record<string, unknown> | undefined, row: Record<string, unknown>) => {
      if (!('heldFor' in declaration && declaration.heldFor) || !(declaration.heldFor in row)) return
      const was = before ? (before[declaration.heldFor] ?? null) : undefined
      const now = row[declaration.heldFor] ?? null
      const allowed = was === undefined ? now === null || now === viewer.personId : now === was || (now === null && was === viewer.personId)
      if (!allowed) throw new Refused(SAME_AS_MISSING)
    }
    // Said before the write, so a table's own check constraint never has to say it less clearly.
    const notAlmirahPrivate = (declaration: Declaration, row: Record<string, unknown>) => {
      if (!('private' in declaration) || !declaration.private || !row[declaration.private]) return
      if ((row[declaration.owner] ?? null) === null) throw new Refused('A record owned by the Almirah cannot be Private.')
    }
    // After a write: the record must be one the Viewer can see.
    const stillSeen = async (table: string, id: string, declaration: Declaration) => {
      if (await seen(table, id)) return
      if ('private' in declaration && declaration.private) {
        const row = await conn.selectFrom(table).selectAll().where('id', '=', id).executeTakeFirst()
        if (row?.[declaration.private]) throw new Refused(ownerRule)
      }
      throw new Refused(SAME_AS_MISSING)
    }
    // A reference to a record that is not there fails the same way as one to a record the Viewer cannot see, and a clash on
    // a unique column the same way too, as the record clashed with may be hidden: a refusal never tells any of them apart.
    const run = async (write: () => Promise<unknown>) => {
      try {
        await write()
      } catch (e) {
        if (e instanceof SQLite.SqliteError && ['SQLITE_CONSTRAINT_FOREIGNKEY', 'SQLITE_CONSTRAINT_UNIQUE'].includes(e.code)) throw new Refused(SAME_AS_MISSING)
        throw e
      }
    }
    // Every Member who has not left, as the Viewer each is (`viewerOf` in core/people), read on this connection.
    const everyone = async (): Promise<Viewer[]> => {
      const members: { personId: string; role: string }[] = await conn.selectFrom('member').select(['personId', 'role']).where('left_at', 'is', null).execute()
      const guardians: { person_id: string; guardian_id: string }[] = await conn.selectFrom('guardian').select(['person_id', 'guardian_id']).execute()
      return members.map(({ personId, role }) => (role === 'full' ? { personId, role, guardianOf: guardians.filter((g) => g.guardian_id === personId).map((g) => g.person_id) } : { personId, role: 'limited', guardianOf: [] }))
    }
    const sees = async (who: Viewer, table: string, id: string) => (await conn.selectFrom(table).select(`${table}.id`).where(`${table}.id`, '=', id).where(visible(who, table)).executeTakeFirst()) !== undefined
    return {
      viewer,
      async alsoSeen(table: string, id: string, others: readonly { table: string; id: string }[]) {
        for (const other of others) {
          declarationOf(other.table)
          if (!(await conn.selectFrom(other.table).select('id').where('id', '=', other.id).executeTakeFirst())) return false
        }
        for (const who of await everyone()) {
          if (!(await sees(who, table, id))) continue
          for (const other of others) if (!(await sees(who, other.table, other.id))) return false
        }
        return true
      },
      async linked(table: string, columns: readonly string[], id: string) {
        declarationOf(table)
        const rows: { id: string }[] = await conn.selectFrom(table).select('id').where((eb: Any) => eb.or(columns.map((column) => eb(column, '=', id)))).orderBy('id').execute()
        return rows.map((row) => row.id)
      },
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the reader is untyped (see Any); callers get their own tables' types
      selectFrom: ((from: Any) => reader.selectFrom(from)) as Writer<Any>['selectFrom'],
      async insert(table: string, row: { id: string }) {
        const declaration = declarationOf(table)
        notAlmirahPrivate(declaration, row)
        heldRule(declaration, undefined, row)
        await run(() => conn.insertInto(table).values(row).execute())
        await stillSeen(table, row.id, declaration)
      },
      async update(table: string, id: string, patch: object) {
        const declaration = declarationOf(table)
        const before = await seen(table, id)
        if (!before) return false
        const { id: _never, ...rest }: Record<string, unknown> = { ...patch }
        if ('owner' in declaration && declaration.owner) {
          const decides = [declaration.owner, ...('private' in declaration && declaration.private ? [declaration.private] : [])]
          if (decides.some((column) => column in rest && rest[column] !== before[column]) && !speaksFor(before[declaration.owner])) throw new Refused(ownerRule)
        }
        notAlmirahPrivate(declaration, { ...before, ...rest })
        heldRule(declaration, before, rest)
        if (Object.keys(rest).length) await run(() => conn.updateTable(table).set(rest).where('id', '=', id).execute())
        await stillSeen(table, id, declaration)
        return true
      },
      async delete(table: string, id: string) {
        declarationOf(table)
        if (!(await seen(table, id))) return false
        await run(() => conn.deleteFrom(table).where('id', '=', id).execute())
        return true
      },
    }
  }

  return {
    declare: (tables) => void Object.assign(declarations, tables),
    declared: () => declarations,
    writerIn: (viewer, trx) => issue(writer(viewer, trx)),
    issued: (reader) => typeof reader === 'object' && reader !== null && handedOut.has(reader),
    internal<DB>() {
      const selectFrom = (from: Any) => {
        const declaration = typeof from === 'string' ? declarationOf(from) : undefined
        if (!declaration || !('internalUse' in declaration && declaration.internalUse)) throw new Error(`Table "${String(from)}" has no internal use declared, so the server cannot read all of it.`)
        return db.selectFrom(from)
      }
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the reader is untyped (see Any); callers get their own tables' types
      return issue({ selectFrom: selectFrom as QueryCreator<DB>['selectFrom'] })
    },
    limitedTo<DB>(tables: readonly (keyof DB & string)[]): Limited<DB> {
      const named = new Set<string>(tables)
      const reader = new QueryCreator<Any>({ executor: scopedExecutor(db.getExecutor(), new Scoper(null, named)) })
      const allowed = (table: string) => {
        if (!named.has(table)) throw new Error(`This job did not name the table "${table}"; it may write only the tables it named.`)
        return table
      }
      return {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the reader is untyped (see Any); callers get their own tables' types
        selectFrom: ((from: Any) => reader.selectFrom(from)) as Limited<DB>['selectFrom'],
        insert: async (table, row) => void (await db.insertInto(allowed(table)).values(row).execute()),
        update: async (table, id, patch) => ((await db.updateTable(allowed(table)).set(patch).where('id', '=', id).executeTakeFirst()).numUpdatedRows ?? 0n) > 0n,
        delete: async (table, id) => ((await db.deleteFrom(allowed(table)).where('id', '=', id).executeTakeFirst()).numDeletedRows ?? 0n) > 0n,
      }
    },
    scoped<DB>(viewer: Viewer): Scoped<DB> {
      const reader = readerOn(viewer, db)
      // Every write is a transaction, so a refusal after the write leaves nothing behind.
      const transaction = <T>(run: (write: Writer<Any>) => Promise<T>) => db.transaction().execute((trx) => run(issue(writer(viewer, trx))))
      return issue({
        viewer,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the reader is untyped (see Any); callers get their own tables' types
        selectFrom: ((from: Any) => reader.selectFrom(from)) as Scoped<DB>['selectFrom'],
        async hidesAny(table: string, matching: Record<string, readonly unknown[]> = {}) {
          // A Limited Member sees only their own, so the answer is always yes: asking would tell them whether others have records.
          if (viewer.role === 'limited') return true
          // A record held for someone else is no record at all to this Viewer, so it is never counted as hidden.
          const row = await db
            .selectFrom(table)
            .select('id')
            .where((eb) => eb.and([eb.not(visible(viewer, table)), eb.not(held(table)), ...Object.entries(matching).map(([column, values]) => (values.length ? eb(`${table}.${column}`, 'in', values) : eb.lit(false)))]))
            .limit(1)
            .executeTakeFirst()
          return row !== undefined
        },
        alsoSeen: (table: string, id: string, others: readonly { table: string; id: string }[]) => transaction((write) => write.alsoSeen(table, id, others)),
        linked: (table: string, columns: readonly string[], id: string) => transaction((write) => write.linked(table, columns, id)),
        insert: (table: string, row: { id: string }) => transaction((write) => write.insert(table, row)),
        update: (table: string, id: string, patch: object) => transaction((write) => write.update(table, id, patch)),
        delete: (table: string, id: string) => transaction((write) => write.delete(table, id)),
        transaction,
      })
    },
  }
}

import { DEMO_REFUSED } from '../demo.ts'
import { backupsFirst } from '../backups/first.ts'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { validator } from 'hono/validator'
import type { Kysely } from 'kysely'
import type { Core, SignedIn } from '../core.ts'
import { newId } from '../db/id.ts'
import type { Database, Db } from '../db/open.ts'
import type { Secrets } from '../secrets/secrets.ts'
import type { Declaration, Scoped, Viewer, Visibility, Writer } from '../visibility/visibility.ts'
import { createPdfWork, type PdfWork, type TextItem } from './pdf.ts'

/** The largest file kept, uploaded or attached (CAP-29). */
export const MAX_FILE = 25 * 1024 * 1024
/** Wrong PDF passwords a Person may give in `WINDOW` before checking is refused until the window passes (review finding 2). */
const WRONG_LIMIT = 5
const WINDOW = 15 * 60_000
/** A Person's PDF passwords are secrets named with this, then an id; the owner is the Person (ADR 0007). */
const PASSWORD = 'pdf-password:'
/** The kind of the Capture made for each Document as it arrives. */
export const DOCUMENT = 'document'
/** The kind of the Review item that asks a locked PDF's Owner for its password (CAP-31). */
export const NEEDS_PASSWORD = 'document.needs-password'
/** The kind of the Review item that tells its Owner a PDF could not be read (CAP-30). */
export const UNREADABLE = 'document.unreadable'

/** A Document's state, and the Review item each but 'open' raises. */
export type State = 'open' | 'locked' | 'unreadable'
const reviewKind = { locked: NEEDS_PASSWORD, unreadable: UNREADABLE } as const

export type DocumentTables = Pick<Database, 'document' | 'capture' | 'person' | 'member' | 'review_item' | 'pinned_document'>

export const documentTables: Record<string, Declaration> = {
  // The hash is the made-up bytes' (`made-up document bytes`), which the privacy suite writes as its file.
  document: { owner: 'owner_id', private: 'private', example: { hash: '1cca631d4d6b16d3c679de2f43c11bca8258ad3be02957c7ccbe7d5e7ac74551', type: 'application/pdf', name: 'made-up.pdf', source: 'upload', added_at: 0 } },
  // APP-21: a Member's pin, for their devices to keep the Document offline. Theirs alone, while they see the Document.
  pinned_document: { inherits: 'document', via: 'document_id', heldFor: 'person_id', example: {} },
}

const startsWith = (bytes: Uint8Array, at: number, expected: number[]) => expected.every((byte, i) => bytes[at + i] === byte)
const PNG_END = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]

/**
 * The kinds of file kept, each known by its first bytes, its file name's extension, and a bounded check that it is whole
 * (review finding 12): a PNG's first chunk is its 13-byte IHDR and its last is IEND; a JPEG starts with SOI and ends with
 * EOI. A PDF is checked by opening it, in its child process.
 */
const KINDS = [
  { type: 'application/pdf', extensions: ['pdf'], magic: [0x25, 0x50, 0x44, 0x46, 0x2d], whole: () => true },
  {
    type: 'image/png',
    extensions: ['png'],
    magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    whole: (b: Uint8Array) => b.length >= 8 + 25 + 12 && startsWith(b, 8, [0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]) && startsWith(b, b.length - 12, PNG_END),
  },
  { type: 'image/jpeg', extensions: ['jpg', 'jpeg'], magic: [0xff, 0xd8, 0xff], whole: (b: Uint8Array) => b.length >= 6 && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9 },
]

/** A Document's file as an Area reads it: its bytes as kept, its state, and for an open PDF its text. Never a password. */
export interface DocumentFile {
  type: string
  bytes: Buffer
  state: State
  text?: string
  /** An open PDF's text page by page, each piece where it stands, for readers of statements' tables (HLD-8); absent past the child's limit. */
  pages?: TextItem[][]
}

/** A file that is not kept, and why, in words fit to show, with the status to answer. */
export class Unfit extends Error {
  status: 413 | 415
  constructor(message: string, status: 413 | 415 = 415) {
    super(message)
    this.status = status
  }
}

/** The Member has left: nothing more is written for them (review finding 8). */
export class Left extends Error {
  constructor() {
    super('You have left this Almirah.')
  }
}

/** A file checked and its bytes kept, ready to be recorded as a Document. */
export interface Checked {
  hash: string
  type: string
  name: string
  state: State
  bytes: Uint8Array
}

/** The name a Member sees: the last part of what they sent, printable, never a path. */
const nameOf = (sent: string, type: string) => {
  const last = sent.split(/[/\\]/).pop() ?? ''
  // Cut by characters, not UTF-16 units, so an emoji is never split; and any lone half of one is replaced (review finding 13).
  const clean = [...last.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '').trim()].slice(0, 200).join('')
  return clean || `document.${KINDS.find((k) => k.type === type)?.extensions[0] ?? 'bin'}`
}

/**
 * Documents (CAP-29 to CAP-32, ADR 0008): files kept once by content hash in `dir`, each recorded with an Owner and a
 * Private flag. The bytes are only ever handed out after the record is read through `scoped(viewer)`.
 */
export function createDocuments({ dir, secrets, pdfs = createPdfWork(), recover = async () => undefined }: { dir: string; secrets: Secrets; pdfs?: PdfWork; recover?: (hash: string) => Promise<Buffer | undefined> }) {
  const pathOf = (hash: string) => {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('Not a content hash.')
    return join(dir, hash.slice(0, 2), hash)
  }

  /** A kept file's bytes. Missing, or not what its hash says, it is fetched back from a backup target (OPS-21). */
  const fileOf = async (hash: string) => {
    const bytes = await readFile(pathOf(hash)).catch(() => undefined)
    if (bytes && createHash('sha256').update(bytes).digest('hex') === hash) return bytes
    const recovered = await recover(hash)
    if (!recovered) throw new Error('A Document\'s file is missing or damaged, and no backup target has it.')
    return recovered
  }

  /** The PDF passwords a Person has stored. For opening files only: never in an answer or a log. */
  const passwordsOf = async (personId: string) => {
    const names = (await secrets.names(personId)).filter((name) => name.startsWith(PASSWORD))
    const values = await Promise.all(names.map((name) => secrets.get(name, personId)))
    return values.filter((value) => value !== undefined)
  }

  /** Keeps a checked file's bytes under its hash, unless they are there already. Written aside, then renamed: always whole. */
  const publish = ({ hash, bytes }: Checked) => {
    const path = pathOf(hash)
    if (existsSync(path)) return
    mkdirSync(join(dir, hash.slice(0, 2)), { recursive: true })
    const aside = `${path}.${newId()}.part`
    writeFileSync(aside, bytes, { flag: 'wx' })
    renameSync(aside, path)
  }

  // One piece of password work at a time per Person: an upload's check of their stored passwords, and a new password's
  // check of their locked PDFs, never overlap, so neither misses what the other is about to store (review finding 10).
  const queues = new Map<string, Promise<unknown>>()
  const exclusive = <T>(personId: string, run: () => Promise<T>): Promise<T> => {
    const result = (queues.get(personId) ?? Promise.resolve()).then(run, run)
    const settled = result.catch(() => {})
    queues.set(personId, settled)
    const forget = () => void (queues.get(personId) === settled && queues.delete(personId))
    settled.then(forget, forget)
    return result
  }

  return {
    passwordsOf,
    pdfs,
    exclusive,

    /** A Document's bytes, by the hash of a record already read through `scoped`. */
    bytes: fileOf,

    /** A Document's size in bytes, by the hash of a record already read through `scoped` (APP-21). */
    size: (hash: string): number => statSync(pathOf(hash)).size,

    /**
     * A Document's file, for an Area that reads it (#48, #56): read through `read`, which `core.document` has checked is a
     * reader the visibility layer issued, so undefined for one its Viewer cannot see. A PDF's text is read in a child
     * process, opened with its Owner's stored passwords, which stay in this module.
     */
    async read(read: Pick<Writer<DocumentTables>, 'selectFrom'>, id: string): Promise<DocumentFile | undefined> {
      const document = await read.selectFrom('document').select(['hash', 'type', 'owner_id']).where('id', '=', id).executeTakeFirst()
      if (!document) return undefined
      const bytes = await fileOf(document.hash)
      if (document.type !== 'application/pdf') return { type: document.type, bytes, state: 'open' }
      const opened = await pdfs.open(bytes, document.owner_id ? await passwordsOf(document.owner_id) : [], { text: true })
      return opened.state === 'open' ? { type: document.type, bytes, state: 'open', text: opened.text ?? '', ...(opened.pages && { pages: opened.pages }) } : { type: document.type, bytes, state: opened.state }
    },

    /** The state a kept PDF would have for `ownerId` (null: the Almirah, with no passwords): opened in a child process. */
    async stateFor(hash: string, ownerId: string | null): Promise<State> {
      return (await pdfs.open(await fileOf(hash), ownerId ? await passwordsOf(ownerId) : [])).state
    },

    /**
     * Inside a leaving Member's transaction, after the Document has a new Owner (HH-27): its state for that Owner, worked
     * out beforehand with `stateFor`, and a Capture of theirs, with a Review item unless it is open, since the leaver's
     * own Capture goes with their Private records (review finding 9). Written as the leaver hands it over, not as a Viewer.
     */
    async handOver(trx: Kysely<Database>, document: { id: string; name: string; source: 'upload' | 'gmail' }, ownerId: string | null, state: State) {
      await trx.updateTable('document').set({ state }).where('id', '=', document.id).execute()
      const captureId = newId()
      await trx
        .insertInto('capture')
        .values({ id: captureId, kind: DOCUMENT, person_id: ownerId, private: ownerId ? 1 : 0, source: document.source, raw_text: document.name, document_id: document.id, status: state === 'open' ? 'new' : 'review' })
        .execute()
      if (state !== 'open') await trx.insertInto('review_item').values({ id: newId(), capture_id: captureId, person_id: ownerId, kind: reviewKind[state] }).execute()
    },

    /** Deletes a file no Document names any more. */
    drop: (hash: string) => rmSync(pathOf(hash), { force: true }),

    /**
     * Outside any transaction: checks the file is a kind kept and what it claims to be, and for a PDF tries the passwords `ownerId` has stored (CAP-31), in a child process with limits (CAP-30):
     * a PDF that cannot be read is still kept, as 'unreadable'. Throws `Unfit` for a file not kept.
     */
    async check(bytes: Uint8Array, sentName: string, claimedType: string, ownerId: string): Promise<Checked> {
      if (bytes.length > MAX_FILE) throw new Unfit('The file is larger than 25 MB.', 413)
      const kind = KINDS.find((k) => k.magic.every((byte, i) => bytes[i] === byte))
      if (!kind) throw new Unfit('Only PDF, PNG and JPEG files can be kept.')
      if (!kind.whole(bytes)) throw new Unfit('The file is cut short or damaged.')
      const extension = /\.([^.]+)$/.exec(sentName)?.[1]?.toLowerCase()
      const claimed = claimedType.split(';')[0]?.trim().toLowerCase()
      if ((extension && !kind.extensions.includes(extension)) || (claimed && claimed !== 'application/octet-stream' && claimed !== kind.type)) {
        throw new Unfit('The file is not what its name or type says it is.')
      }
      const state = kind.type === 'application/pdf' ? (await pdfs.open(bytes, await passwordsOf(ownerId))).state : 'open'
      const hash = createHash('sha256').update(bytes).digest('hex')
      return { hash, type: kind.type, name: nameOf(sentName, kind.type), state, bytes }
    },

    /**
     * Inside the write: the Document for a checked file, owned by `ownerId`, its Capture, and its bytes on disk (once per
     * hash, CAP-32). When its Owner already has that file, it is the one Document they had: `created` is false, and only
     * a Private flag asked for now is applied (review finding 3). Throws `Left` once its Owner has left (review finding 8).
     * The file is written here, inside the transaction, so leaving's clean-up (also in one) never deletes a file between
     * its check and this record (review finding 4).
     */
    async record(write: Writer<DocumentTables>, file: Checked, { ownerId, isPrivate, source }: { ownerId: string; isPrivate: boolean; source: 'upload' | 'gmail' }, now: number) {
      if (!(await write.selectFrom('member').select('personId').where('personId', '=', ownerId).where('left_at', 'is', null).executeTakeFirst())) throw new Left()
      publish(file)
      const had = await write.selectFrom('document').select(['id', 'state', 'private']).where('owner_id', '=', ownerId).where('hash', '=', file.hash).executeTakeFirst()
      if (had) {
        if (isPrivate && had.private === 0) await write.update('document', had.id, { private: 1 })
        return { id: had.id, state: had.state, created: false }
      }
      const id = newId()
      await write.insert('document', { id, hash: file.hash, type: file.type, name: file.name, owner_id: ownerId, private: isPrivate ? 1 : 0, source, state: file.state, added_at: now })
      // Review asks its Owner for the password while it is locked (CAP-31), and tells them when it cannot be read (CAP-30).
      // Private to them, as every new Capture is.
      const captureId = newId()
      await write.insert('capture', { id: captureId, kind: DOCUMENT, person_id: ownerId, private: 1, source, raw_text: file.name, document_id: id, status: file.state === 'open' ? 'new' : 'review' })
      if (file.state !== 'open') await write.insert('review_item', { id: newId(), capture_id: captureId, person_id: ownerId, kind: reviewKind[file.state] })
      return { id, state: file.state, created: true }
    },
  }
}

export type Documents = ReturnType<typeof createDocuments>

/**
 * `/api/documents`: upload (CAP-29), list, a Document's bytes, and giving a PDF password (CAP-31).
 * Holds the database only to keep a password in the same transaction as the Documents it opens.
 */
/** `backupsChosen`: whether a Full Member has chosen a backup target or "later"; until then nothing is uploaded (APP-26). */
export function documentsRoutes({ core, db, visibility, documents, secrets, backupsChosen, demo }: { core: Core; db: Db; visibility: Visibility; documents: Documents; secrets: Secrets; backupsChosen: () => Promise<boolean>; demo: () => Promise<boolean> }) {
  const tooLarge = bodyLimit({ maxSize: MAX_FILE + 64 * 1024, onError: (c) => c.json({ error: 'The file is larger than 25 MB.' }, 413) })
  // A password is at most 200 characters: its request is refused before it is read when it could not be one.
  const shortBody = bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: 'Type the password that opens the PDF.' }, 413) })
  // Each Person's wrong passwords, by when they were given, and who has a check running (review finding 2). In memory.
  const wrong = new Map<string, number[]>()
  const checking = new Set<string>()
  return (
    new Hono<SignedIn<DocumentTables>>()
      .get('/', core.signedIn<DocumentTables>(), async (c) => {
        const { scoped, viewer } = c.var
        const rows = await scoped.selectFrom('document').select(['id', 'name', 'type', 'owner_id', 'private', 'state', 'source', 'added_at', 'hash']).orderBy('added_at', 'desc').orderBy('id', 'desc').execute()
        // The Viewer's own pins on Documents they no longer see go (#63 review finding 10): a pin is not kept for a Document
        // that may be shared again later. Their own rows, by their id; nothing is read back.
        const seen = rows.map((row) => row.id)
        await db.deleteFrom('pinned_document').where('person_id', '=', viewer.personId).$if(seen.length > 0, (q) => q.where('document_id', 'not in', seen)).execute()
        const pins = new Set((await scoped.selectFrom('pinned_document').select('document_id').where('person_id', '=', viewer.personId).execute()).map((pin) => pin.document_id))
        const list = rows.map((row) => ({ id: row.id, name: row.name, type: row.type, ownerId: row.owner_id, private: row.private === 1, state: row.state, source: row.source, addedAt: row.added_at, pinned: pins.has(row.id), hash: row.hash, size: documents.size(row.hash) }))
        return c.json({ documents: list, asVisibleToYou: await c.var.scoped.hidesAny('document') }, 200)
      })
      // CAP-29: a file from the web or the iOS app, owned by the Member who sends it.
      .post(
        '/',
        core.signedIn<DocumentTables>(),
        // APP-26: an upload is a Source: refused before backups are chosen, before its body is read (#55 review finding 3).
        async (c, next) => (await backupsChosen()) ? next() : c.json(backupsFirst, 409),
        // Review finding 1: a demo Almirah takes no real file.
        async (c, next) => ((await demo()) ? c.json({ error: DEMO_REFUSED }, 409) : next()),
        tooLarge,
        validator('form', (form, c) => {
          const file = form.file
          if (!(file instanceof File)) return c.json({ error: 'Choose a file to upload.' }, 400)
          return { file, private: form.private === 'true' ? 'true' : 'false' }
        }),
        async (c) => {
          const { viewer, scoped } = c.var
          const { file, private: isPrivate } = c.req.valid('form')
          const bytes = new Uint8Array(await file.arrayBuffer())
          try {
            const { id, state, created } = await documents.exclusive(viewer.personId, async () => {
              const checked = await documents.check(bytes, file.name, file.type, viewer.personId)
              return scoped.transaction((write) => documents.record(write, checked, { ownerId: viewer.personId, isPrivate: isPrivate === 'true', source: 'upload' }, core.now()))
            })
            return c.json({ id, state }, created ? 201 : 200)
          } catch (e) {
            if (e instanceof Unfit) return c.json({ error: e.message }, e.status)
            if (e instanceof Left) return c.json({ error: e.message }, 410)
            throw e
          }
        },
      )
      // A Document's bytes, only after its record is read as the Viewer: as protected as the record (HH-21).
      .get('/:id/file', core.signedIn<DocumentTables>(), async (c) => {
        const document = await c.var.scoped.selectFrom('document').select(['hash', 'type', 'name']).where('id', '=', c.req.param('id')).executeTakeFirst()
        if (!document) return c.json({ error: 'No such Document.' }, 404)
        const bytes = await documents.bytes(document.hash)
        return c.body(new Uint8Array(bytes), 200, {
          'content-type': document.type,
          // Saved, never rendered from the Almirah's own origin, never sniffed as anything else.
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(document.name)}`,
          'x-content-type-options': 'nosniff',
          'content-security-policy': "sandbox; default-src 'none'",
          'cache-control': 'private, no-store',
        })
      })
      // APP-21: pins a Document the Viewer sees, for them alone; their devices keep it for offline use. Pinning twice is one pin.
      .put('/:id/pin', core.signedIn<DocumentTables>(), async (c) => {
        const { scoped, viewer } = c.var
        const id = c.req.param('id')
        const pinned = await scoped.transaction(async (write) => {
          if (!(await write.selectFrom('document').select('id').where('id', '=', id).executeTakeFirst())) return false
          const mine = await write.selectFrom('pinned_document').select('id').where('document_id', '=', id).where('person_id', '=', viewer.personId).executeTakeFirst()
          if (!mine) await write.insert('pinned_document', { id: newId(), document_id: id, person_id: viewer.personId })
          return true
        })
        return pinned ? c.body(null, 204) : c.json({ error: 'No such Document.' }, 404)
      })
      .delete('/:id/pin', core.signedIn<DocumentTables>(), async (c) => {
        const { scoped, viewer } = c.var
        await scoped.transaction(async (write) => {
          const mine = await write.selectFrom('pinned_document').select('id').where('document_id', '=', c.req.param('id')).where('person_id', '=', viewer.personId).executeTakeFirst()
          if (mine) await write.delete('pinned_document', mine.id)
        })
        return c.body(null, 204)
      })
      // CAP-31: a password for the Member's own locked PDFs. Kept, encrypted and write-only, only when it opens one of them.
      .post(
        '/passwords',
        core.signedIn<DocumentTables>(),
        shortBody,
        validator('json', (body: unknown, c) => {
          const sent = typeof body === 'object' && body !== null ? { ...body } : {}
          const password = 'password' in sent && typeof sent.password === 'string' ? sent.password : ''
          if (!password || password.length > 200) return c.json({ error: 'Type the password that opens the PDF.' }, 400)
          return { password }
        }),
        async (c) => {
          const { viewer } = c.var
          const { password } = c.req.valid('json')
          const person = viewer.personId
          const recent = (wrong.get(person) ?? []).filter((at) => at > core.now() - WINDOW)
          wrong.set(person, recent)
          if (recent.length >= WRONG_LIMIT) return c.json({ error: 'Too many wrong passwords. Try again in 15 minutes.' }, 429)
          if (checking.has(person)) return c.json({ error: 'A password of yours is being tried already. Wait for it.' }, 429)
          checking.add(person)
          try {
            const opened = await documents.exclusive(person, () => tryPassword(c.var, password)).catch((e: unknown) => {
              if (e instanceof Left) return e
              throw e
            })
            if (opened instanceof Left) return c.json({ error: opened.message }, 410)
            if (opened) return c.json({ opened }, 200)
            wrong.set(person, [...recent, core.now()])
            return c.json({ error: 'That password opens none of your locked PDFs.' }, 422)
          } finally {
            checking.delete(person)
          }
        },
      )
  )

  /** Tries a password on the Viewer's own locked PDFs, and keeps it when it opens any: how many it opened. */
  async function tryPassword({ viewer, scoped }: { viewer: Viewer; scoped: Scoped<DocumentTables> }, password: string) {
    const locked = await scoped.selectFrom('document').select(['id', 'hash']).where('owner_id', '=', viewer.personId).where('state', '=', 'locked').execute()
    const opened: string[] = []
    for (const document of locked) if ((await documents.pdfs.open(await documents.bytes(document.hash), [password])).state === 'open') opened.push(document.id)
    if (!opened.length) return 0
    const known = (await documents.passwordsOf(viewer.personId)).includes(password)
    await db.transaction().execute(async (trx: Kysely<Database>) => {
      const write = visibility.writerIn<DocumentTables>(viewer, trx)
      // Checked in the transaction that keeps the password: one given as its Member leaves is not kept (review finding 8).
      if (!(await trx.selectFrom('member').select('personId').where('personId', '=', viewer.personId).where('left_at', 'is', null).executeTakeFirst())) throw new Left()
      if (!known) await secrets.set(`${PASSWORD}${newId()}`, viewer.personId, password, trx)
      for (const id of opened) await write.update('document', id, { state: 'open' })
      // Their Review items are answered: each Capture is ready to be read.
      const waiting = await write.selectFrom('review_item').innerJoin('capture', 'capture.id', 'review_item.capture_id').select(['review_item.id', 'review_item.capture_id']).where('review_item.kind', '=', NEEDS_PASSWORD).where('capture.document_id', 'in', opened).execute()
      for (const item of waiting) {
        await write.delete('review_item', item.id)
        await write.update('capture', item.capture_id, { status: 'new' })
      }
    })
    return opened.length
  }
}

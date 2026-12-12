import type { Writer } from '../visibility/visibility.ts'

/**
 * A parsing rule (CAP-16, ADR 0013): one anchored pattern for one sender and one email type. An Area brings its own,
 * each with made-up fixtures in the real wording (CAP-20). `F` is what the Area reads from a message: the Capture's fields.
 */
export interface Rule<F> {
  /** Which rule produced a Capture (CAP-17): stored as `rule:<id>`. */
  id: string
  /** CAP-15: the Area, then the type, such as `finance.alert.hdfc.upi-debit`. */
  kind: string
  /** The sender addresses the rule is written for. */
  from: RegExp
  /**
   * The wording, matched against the body as one line of words (`flatten`, after `htmlToText` for an HTML-only message).
   * Anchor it to the alert's own body (`^…$`), so a mail that quotes an alert is not read as one. Its named groups go to `fields`.
   */
  pattern: RegExp
  fields(groups: Record<string, string>): F
  /** CAP-20: made-up messages that keep the real wording, and the fields each must give. Each has a text or an HTML body. */
  fixtures: readonly (Message & { subject: string; fields: F })[]
  /** Made-up messages from the same sender that this rule must not read, such as one that quotes an alert. */
  mustNotRead?: readonly (Message & { subject: string })[]
  /** `ignore`: an email this rule reads has its attachments neither fetched nor kept (a deposit's remittance form, review finding 10). */
  attachments?: 'ignore'
}

/** A Capture as its Area's handler gets it, inside the transaction that stores it. */
export interface NewCapture<F> {
  id: string
  kind: string
  /** The Person whose inbox it came from (CAP-14). */
  personId: string
  fields: F
}

/**
 * What an Area registers to capture (ADR 0009): its rules, and the handler its Captures are routed to by kind.
 * `route` runs as the inbox's Member, in the same transaction as the Capture, and says what became of the Capture: `new`
 * when it waits for something not built yet, such as an upcoming payment for its Bill (CAP-19).
 */
export interface Capturing<F, DB> {
  area: string
  rules: readonly Rule<F>[]
  route(capture: NewCapture<F>, write: Writer<DB>): Promise<'merged' | 'review' | 'new'>
  /** Once after a batch of Captures from one inbox is routed, as its Member, for work done once per batch rather than per Capture. */
  settled?(write: Writer<DB>): Promise<void>
  /** How the hourly job reads this Area's mail that no rule read (CAP-21, CAP-22). Left out, such mail waits. */
  extraction?: Extraction<F, DB>
  /**
   * Mail whose body holds nothing to read, such as a statement's covering note (its PDF is read as a Document): each a
   * sender's address and a made-up subject in its wording, compared as the verdict table keys subjects (CAP-23). The hourly
   * job sets such mail aside by rule, asking no model; a Member can still turn the verdict to "read".
   */
  setAside?: readonly { from: string; subject: string }[]
}

/**
 * A model's reading of a body, for an Area (CAP-22). The model is asked `ask` and answers JSON; `check` turns that answer
 * into the Capture's fields, in code, as the inbox's Member. The answer is untrusted (the body may hold instructions aimed
 * at the model): every value must be checked against `text`, and nothing in it may choose an Account, an Owner or a Person.
 * A value that fails its check is left out, so `route` sends the Capture to Review.
 */
export interface Extraction<F, DB> {
  /** The kind of a Capture a model read, such as `finance.alert.model`. */
  kind: string
  /** The instructions the model is given, with the body (masked) as its prompt. */
  ask: string
  /** The fields the answer may have, each a string or null. An answer with any other is no answer (review finding 9). */
  answers: readonly string[]
  /** `answer` is undefined when the model gave none that fits `answers`: the fields must then send the Capture to Review. */
  check(answer: Record<string, string | null> | undefined, message: { text: string; date: number; personId: string }, write: Writer<DB>): Promise<F>
}

/** A message as the rules see it: its From header, and its text/plain body, else its HTML one. */
export interface Message {
  from: string
  text?: string
  html?: string
}

/**
 * ADR 0013, review finding 8: the kind of a Capture from a Tracked sender whose sender Gmail could not confirm: read by no rule
 * and no model, and one Review item for the inbox's Member.
 */
export const UNVERIFIED = 'sources.unverified'

/**
 * ADR 0013, review finding 8: whether Gmail's own Authentication-Results header (the topmost, which Gmail adds on receipt, by
 * `mx.google.com`; one lower down, or another host's, may be the sender's own) says the From domain sent it: DMARC passing for
 * that domain, or DKIM passing with a signing domain aligned with it (the same, or a parent of it; never a child, which could be
 * a tenant of the bank's domain: final review, privacy 1).
 */
export function authenticated(results: readonly string[], from: string) {
  const domain = from.split('@').at(-1)?.toLowerCase() ?? ''
  const top = results[0]?.replace(/\s+/g, ' ').trim().toLowerCase() ?? ''
  if (!domain || !top.startsWith('mx.google.com;')) return false
  const methods = top.slice('mx.google.com;'.length).split(';').map((method) => method.trim())
  const aligned = (signer: string | undefined) => signer !== undefined && signer.includes('.') && (signer === domain || domain.endsWith(`.${signer}`))
  const dmarc = methods.some((method) => /^dmarc=pass\b/.test(method) && /\bheader\.from=([^\s;]+)/.exec(method)?.[1] === domain)
  const dkim = methods.some((method) => /^dkim=pass\b/.test(method) && aligned(/\bheader\.(?:i=[^@\s;]*@|d=)([^\s;]+)/.exec(method)?.[1]))
  return dmarc || dkim
}

/**
 * TXN-25: an account or card number is never kept whole. Any run of nine or more digits keeps its last four and the rest
 * become X, as banks mask them; the last four are what matching uses (#49).
 */
export const maskedNumbers = (text: string) => text.replace(/\d{9,}/g, (run) => 'X'.repeat(run.length - 4) + run.slice(-4))

/** Final review, privacy 5: what a rule or the model read, as it is stored and routed: every string in it through `maskedNumbers`. */
export const maskedFields = <F>(fields: F): F => JSON.parse(JSON.stringify(fields, (_key, value: unknown) => (typeof value === 'string' ? maskedNumbers(value) : value)))

/** The kind of a Capture no rule has read yet: the hourly job (CAP-21) takes these. */
export const UNMATCHED = 'unmatched'
/** The kind of a sender discovery suggests, its Capture's and its Review item's (CAP-27): answered, never just dismissed. */
export const NEW_SENDER = 'sources.new-sender'

/** The most of a body the rules read. Alerts are short; this bounds the work a long or hostile mail can cause. */
export const MAX_BODY = 20_000

/** The address in a From header, lower-cased: `Bank <alerts@bank.example>` gives `alerts@bank.example`. */
export const addressOf = (from: string) => (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase()

/** A sender a Member may Track (CAP-10): an address or a domain of letters, digits and `. _ + -` only, lower-cased. */
export function validSender(value: string) {
  const domain = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/
  const [local, at, ...rest] = value.split('@')
  return at === undefined ? domain.test(value) : rest.length === 0 && /^[a-z0-9._+-]+$/.test(local ?? '') && domain.test(at)
}

/** A lower-cased address is a Tracked sender's: that address, or any at that domain or below it. */
export const isFrom = (address: string, sender: string) => (sender.includes('@') ? address === sender : address.endsWith(`@${sender}`) || address.endsWith(`.${sender}`))

/**
 * Gmail's plain text keeps table pipes, bold stars and links: flattened to one line of words before matching.
 * Linear: the link pattern's parts stop at the next bracket or space and are bounded, so no two tries scan the same text.
 */
export const flatten = (text: string) =>
  text
    .slice(0, MAX_BODY)
    .replace(/\[([^[\]]{0,300})\]\([^()\s]{0,2000}\)/g, '$1')
    .replace(/[*|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

// Tags whose words are not part of the message, and tags that part words rather than join them.
const UNREAD = new Set(['head', 'title', 'style', 'script', 'template'])
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'code', 'em', 'font', 'i', 'mark', 'q', 's', 'small', 'span', 'strong', 'sub', 'sup', 'u'])
const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', copy: '©', rupee: '₹' }

/**
 * The words of an HTML body, for an alert sent as HTML only (CAP-16). One pass, linear in its length: tags are dropped
 * (inline ones join words, others part them), as is everything inside head, style and script; entities are decoded.
 * shortcut: not a full HTML parser (a comment holding `>` leaks its tail); a mail it misreads is only left unmatched, for the hourly job.
 */
export function htmlToText(html: string): string {
  const source = html.slice(0, 4 * MAX_BODY)
  let out = ''
  let skipping: string | undefined
  for (let at = 0; at < source.length; ) {
    const open = source.indexOf('<', at)
    if (!skipping) out += source.slice(at, open < 0 ? source.length : open)
    if (open < 0) break
    const close = source.indexOf('>', open)
    if (close < 0) break
    const [, end, name = ''] = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)/.exec(source.slice(open, Math.min(close, open + 20))) ?? []
    const tag = name.toLowerCase()
    if (skipping) {
      if (end && tag === skipping) skipping = undefined
    } else if (UNREAD.has(tag) && !end) skipping = tag
    else if (!INLINE.has(tag)) out += ' '
    at = close + 1
  }
  return out.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (entity, code: string) => {
    const point = code[0] !== '#' ? undefined : code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
    if (point === undefined) return ENTITIES[code.toLowerCase()] ?? entity
    return point <= 0x10ffff ? String.fromCodePoint(point) : entity
  })
}

/** A message's body as the rules read it: the text part, else the HTML part's words, flattened. */
export const bodyOf = (message: Message) => flatten(message.text ?? htmlToText(message.html ?? ''))

// An OTP mail opens by issuing the code: "123456 is your One Time Password", "Your OTP for … is: 123456", "Your OTP: 123456",
// after at most a greeting. An alert that only mentions an OTP (a charge "without OTP/PIN", "never share your OTP", a
// merchant named so) does not open that way, so it is never set aside.
const ONE_TIME_PASSWORD = /^(?:Dear Customer,? )?(?:\d{4,8} is (?:your|the) (?:One Time Password|OTP)\b|(?:Your )?(?:One Time Password|OTP)(?: \(OTP\))?(?: for [^©]{1,120}?)?(?: is:?|:) ?\d{4,8}\b)/i

/** CAP-18: a one-time-password mail, recognised from its body, never its subject. It becomes no Capture. */
export const isOneTimePassword = (message: Message) => ONE_TIME_PASSWORD.test(bodyOf(message))

/** Made-up one-time-password mails. The first keeps the wording of the prototype's HDFC one; the others are the usual shapes. */
export const oneTimePasswords = [
  'Dear Customer, 123456 is your One Time Password for the transaction of Rs. 899.00 at SAMPLE STORE on your HDFC Bank Credit Card ending 7302. Do not share it with anyone.',
  'Dear Customer, 654321 is the One Time Password (OTP) for your transaction of INR 1,250.00 at SAMPLE SHOP on your ICICI Bank Credit Card XX5521.',
  'Dear Customer, your OTP is 4321. It is valid for 5 minutes.',
  '| Your OTP for the transaction of INR 500.00 at SAMPLE MART is: 876543 |',
  'Your OTP: 482913. Do not share it with anyone, even if they claim to be from the bank.',
]

/** The first rule that reads the message, and the fields it read; undefined when none does. */
export function read<F>(rules: readonly Rule<F>[], message: Message): { rule: Rule<F>; fields: F } | undefined {
  const from = addressOf(message.from)
  const body = bodyOf(message)
  for (const rule of rules) {
    if (!rule.from.test(from)) continue
    const groups = rule.pattern.exec(body)?.groups
    if (groups) return { rule, fields: rule.fields(groups) }
  }
  return undefined
}

/** The Areas that capture, and their rules (ADR 0009): the fetch job asks it to read each message. */
export function createCapturing() {
  const areas: Capturing<unknown, unknown>[] = []
  return {
    /** CAP-15: an Area's kinds start with its name, so a Capture is routed back to the Area whose rule read it. */
    add<F, DB>(area: Capturing<F, DB>) {
      const stray = area.rules.find((rule) => !rule.kind.startsWith(`${area.area}.`))
      if (stray) throw new Error(`Rule ${stray.id} has kind ${stray.kind}, outside the ${area.area} Area.`)
      areas.push(area)
    },
    /** Every Area that captures. */
    areas: (): readonly Capturing<unknown, unknown>[] => areas,
    /** The Area registered by that name. */
    area: (name: string) => areas.find((area) => area.area === name),
    /** The Area and rule that read a message, and the fields read; 'ignored' for a one-time password (CAP-18); undefined when no rule reads it (CAP-16). */
    read(message: Message) {
      if (isOneTimePassword(message)) return 'ignored' as const
      for (const area of areas) {
        const reading = read(area.rules, message)
        if (reading) return { area, ...reading }
      }
      return undefined
    },
  }
}
export type Captures = ReturnType<typeof createCapturing>

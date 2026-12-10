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
  /** The wording, matched against the body flattened to one line (`flatten`). Its named groups go to `fields`. */
  pattern: RegExp
  fields(groups: Record<string, string>): F
  /** CAP-20: made-up messages that keep the real wording, and the fields each must give. */
  fixtures: readonly { from: string; subject: string; text: string; fields: F }[]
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
 * `route` runs as the inbox's Member, in the same transaction as the Capture, and says what became of the Capture.
 */
export interface Capturing<F, DB> {
  area: string
  rules: readonly Rule<F>[]
  route(capture: NewCapture<F>, write: Writer<DB>): Promise<'merged' | 'review'>
}

/** The address in a From header, lower-cased: `Bank <alerts@bank.example>` gives `alerts@bank.example`. */
export const addressOf = (from: string) => (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase()

/** Gmail's plain text keeps table pipes, bold stars and links: flattened to one line of words before matching. */
export const flatten = (text: string) =>
  text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** The first rule that reads the message, and the fields it read; undefined when none does. */
export function read<F>(rules: readonly Rule<F>[], message: { from: string; text: string }): { rule: Rule<F>; fields: F } | undefined {
  const from = addressOf(message.from)
  const body = flatten(message.text)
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
    /** The Area and rule that read a message, and the fields read; undefined when no rule does (CAP-16). */
    read(message: { from: string; text: string }) {
      for (const area of areas) {
        const reading = read(area.rules, message)
        if (reading) return { area, ...reading }
      }
      return undefined
    },
  }
}
export type Captures = ReturnType<typeof createCapturing>

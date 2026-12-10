/**
 * An error whose message is safe to log and store: it holds no token and no text from a Member's mail (OPS-12).
 * Any other error is logged by its kind only, because its message may quote what a server sent back.
 */
export class SafeError extends Error {}

/** What may be logged or stored about `e`. */
export const safeMessage = (e: unknown): string => (e instanceof SafeError ? e.message : e instanceof Error ? e.name : 'Error')

import { passkeyClient } from '@better-auth/passkey/client'
import { twoFactorClient } from 'better-auth/client/plugins'
import { createAuthClient } from 'better-auth/react'
import type { ServerLink } from './sign-in/serverLink'

// What differs by device. This is the web: `device.native.ts` is the iOS app.
// The web app is served by its server, and its session is the server's HTTP-only cookie (HH-9).

export const auth = (server: string) => createAuthClient({ baseURL: server, plugins: [twoFactorClient(), passkeyClient()] })

/** Browsers offer passkeys only on a page served over HTTPS (ADR 0004). */
export const passkeysWork: boolean = typeof PublicKeyCredential !== 'undefined'

export const savedServer = async (): Promise<string | null> => window.location.origin

export const saveServer = async (_link: ServerLink): Promise<void> => {}

/** False: the web app always talks to the server that served it. */
export const changesServer: boolean = false

/** What a request to the server needs to carry the session. The browser sends the cookie by itself. */
export const session = async (_server: string): Promise<{ headers: Record<string, string>; credentials?: RequestCredentials }> => ({ headers: {} })

/** The invite token, when the browser opened an invite link (HH-14). */
export const openedInvite = (): string | null =>
  window.location.pathname === '/invite' ? new URLSearchParams(window.location.search).get('token') : null

/** After joining: drops the invite from the address bar, so the app opens at Home and a reload does not offer it again. */
export const leaveInvite = (): void => window.history.replaceState(null, '', '/')

/**
 * Saves a file from the server that the Member keeps, such as the archive of their Private records (HH-28): the browser
 * downloads it itself, same origin, with the session cookie, and never holds it in the page. True when started.
 */
export const saveDownload = async (url: string, name: string, _headers: Record<string, string>): Promise<boolean> => {
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  // shortcut: a browser does not say whether the download was kept; the iOS app does (device.native.ts).
  return true
}

/**
 * The offline copy (APP-19, ADR 0007) lives in this page's memory only, never in the browser's storage: the web app
 * cannot open without its server anyway, and a copy kept on disk would outlive the tab on a shared computer.
 */
let copy: string | null = null
export const loadCopy = async (): Promise<string | null> => copy
export const saveCopy = async (text: string): Promise<void> => {
  copy = text
}
export const eraseCopy = async (): Promise<void> => {
  copy = null
  documents.clear()
}

/** The browser holds the session in its HTTP-only cookie, which only the server can clear. */
export const forgetSession = async (): Promise<void> => {}

/** The kinds of file a Document can be (CAP-29). */
const KEPT = 'application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg'

type Chosen = { name: string; addTo(form: FormData): void }
const chosen = (file: File): Chosen => ({ name: file.name, addTo: (form) => form.append('file', file, file.name) })

/** Opens the browser's file chooser; the chosen file, or null when none is. */
export const pickFile = (): Promise<Chosen | null> =>
  new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = KEPT
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      resolve(file ? chosen(file) : null)
    })
    input.addEventListener('cancel', () => resolve(null))
    input.click()
  })

/** Takes each file dropped anywhere on the page (CAP-29) until the returned function is called. */
export const onDroppedFile = (take: (file: Chosen) => void): (() => void) => {
  const over = (event: DragEvent) => event.preventDefault()
  const drop = (event: DragEvent) => {
    event.preventDefault()
    const file = event.dataTransfer?.files[0]
    if (file) take(chosen(file))
  }
  window.addEventListener('dragover', over)
  window.addEventListener('drop', drop)
  return () => {
    window.removeEventListener('dragover', over)
    window.removeEventListener('drop', drop)
  }
}

// APP-21: the Documents this device keeps, by id, in this page's memory with the rest of the copy.
const documents = new Map<string, Blob>()

export const keepDocument = async (id: string, type: string, bytes: ArrayBuffer): Promise<void> => {
  documents.set(id, new Blob([bytes], { type }))
}

export const keptDocuments = async (): Promise<string[]> => [...documents.keys()]

export const dropDocument = async (id: string): Promise<void> => {
  documents.delete(id)
}

/** Hands a kept Document to the browser to save or show, under its own name. False when it is not kept. */
export const openKept = async (id: string, name: string, _type: string): Promise<boolean> => {
  const blob = documents.get(id)
  if (!blob) return false
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  // Released once the browser has had time to start saving it.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  return true
}

/**
 * CAT-27, CAT-28: the web app schedules no reminders. Due and overdue Cycles are in Notifications; Web Push needs a push
 * service, which v1 does not have (ARCHITECTURE, "Not in v1").
 */
export const scheduleReminders = async (_reminders: readonly { id: string; at: string; title: string }[]): Promise<void> => {}

import { expoClient } from '@better-auth/expo/client'
import { twoFactorClient } from 'better-auth/client/plugins'
import { createAuthClient } from 'better-auth/react'
import * as DocumentPicker from 'expo-document-picker'
import * as Notifications from 'expo-notifications'
import { Directory, File, Paths } from 'expo-file-system'
import * as SecureStore from 'expo-secure-store'
import { Share } from 'react-native'
import type { ServerLink } from './sign-in/serverLink'

// The iOS app: it is told its server (APP-2) and keeps its session in the Keychain (HH-9).
const SERVER_KEY = 'almirah.server'

export const auth = (server: string) =>
  createAuthClient({ baseURL: server, plugins: [expoClient({ scheme: 'almirah', storagePrefix: 'almirah', storage: SecureStore }), twoFactorClient()] })

// shortcut: no passkeys in the iOS app. They need an associated domain Apple can reach, which a tailnet-only
// address is not (ADR 0004), and a native WebAuthn module. Add both when a public domain is supported.
export const passkeysWork: boolean = false

export const savedServer = async (): Promise<string | null> => {
  const saved: unknown = JSON.parse((await SecureStore.getItemAsync(SERVER_KEY)) ?? 'null')
  return typeof saved === 'object' && saved !== null && 'server' in saved && typeof saved.server === 'string' ? saved.server : null
}

// The expo client's own keys for the session (storagePrefix 'almirah'). Writing '{}' is how it clears them itself at sign-out.
const SESSION_KEYS = ['almirah_cookie', 'almirah_session_data']

// The public key is kept with the address, for checking the server later. A session belongs to the server it came
// from, so pointing the app at a server drops any session it held.
export const saveServer = async (link: ServerLink): Promise<void> => {
  await forgetSession()
  await SecureStore.setItemAsync(SERVER_KEY, JSON.stringify({ server: link.server, publicKey: link.publicKey }))
}

/** Drops this device's session from the Keychain, as signing out does: also when the server could not be told. */
export const forgetSession = async (): Promise<void> => {
  await Promise.all(SESSION_KEYS.map((key) => SecureStore.setItemAsync(key, '{}')))
}

/** True: the app can be pointed at another server, as when the saved one has moved (APP-2). */
export const changesServer: boolean = true

// 'omit' keeps the system's own cookie store out of it, so the Keychain copy is the only one.
export const session = async (server: string): Promise<{ headers: Record<string, string>; credentials?: RequestCredentials }> => ({
  headers: { cookie: await auth(server).getCookie() },
  credentials: 'omit',
})

// shortcut: the iOS app takes an invite by scanning its QR code in the app; opening the link from outside
// lands in Safari and the web app. Universal links would bring it here instead.
export const openedInvite = (): string | null => null

export const leaveInvite = (): void => {}

/** Saves a file from the server the Member keeps, such as the archive of their Private records (HH-28): downloaded with the Keychain session, then the share sheet, to Files or elsewhere. Dismissing it is not a save. */
export const saveDownload = async (url: string, name: string, headers: Record<string, string>): Promise<boolean> => {
  // Written to the app's cache by the download itself, never held in memory, then offered on the share sheet.
  const file = await File.downloadFileAsync(url, new File(Paths.cache, name), { headers, idempotent: true })
  return (await Share.share({ title: name, url: file.uri })).action === Share.sharedAction
}

/** The Files picker, for a PDF, PNG or JPEG (CAP-29); the chosen file's address, or null when none is. */
export const pickFile = async (): Promise<{ name: string; addTo(form: FormData): void } | null> => {
  const picked = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/png', 'image/jpeg'], copyToCacheDirectory: true })
  const asset = picked.canceled ? undefined : picked.assets[0]
  if (!asset) return null
  const part = { uri: asset.uri, name: asset.name, type: asset.mimeType ?? 'application/octet-stream' }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- React Native's FormData takes a file's address; the DOM types it is checked against say Blob
  return { name: asset.name, addTo: (form) => form.append('file', part as unknown as Blob, asset.name) }
}

/** Nothing is dropped in the iOS app. */
export const onDroppedFile = (_take: unknown): (() => void) => () => {}

// iOS keeps at most 64 pending local notifications for an app: the earliest are kept.
const MOST_REMINDERS = 60

// One replacement at a time, in the order asked for, so an older list never lands after a newer one (review finding 3).
let replacing: Promise<void> = Promise.resolve()

/**
 * CAT-27: replaces the local notifications this app scheduled with these, each at its instant. The words are the caller's:
 * generic, so a lock screen shows nothing of a Bill. Nothing leaves the phone: no push service is involved. An empty list
 * clears them, without asking for permission. Asks once; refused, it schedules nothing.
 */
export const scheduleReminders = (reminders: readonly { id: string; at: string; title: string }[]): Promise<void> => {
  const run = replacing.then(async () => {
    await Notifications.cancelAllScheduledNotificationsAsync()
    if (!reminders.length) return
    const { granted } = (await Notifications.getPermissionsAsync()).granted ? { granted: true } : await Notifications.requestPermissionsAsync()
    if (!granted) return
    for (const reminder of [...reminders].sort((a, b) => a.at.localeCompare(b.at)).slice(0, MOST_REMINDERS)) {
      await Notifications.scheduleNotificationAsync({ identifier: reminder.id, content: { title: reminder.title }, trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(reminder.at) } })
    }
  })
  replacing = run.catch(() => undefined)
  return run
}

/**
 * The Offline copy (APP-19, ADR 0007): files in the app's own Caches folder, which iOS leaves out of iCloud and computer
 * backups and may empty when storage runs low. They have iOS Data Protection's default class (Complete Until First User
 * Authentication): encrypted under a key tied to the passcode, unreadable until the phone is first unlocked after a
 * restart. The app adds no encryption of its own. Erased whenever a session ends on this device and for another server.
 */
const COPY = new Directory(Paths.cache, 'almirah-copy')
const ANSWERS = new File(COPY, 'answers.json')
// The Member this device's session belongs to, kept in the Keychain beside the session itself (#63 review finding 1).
const MEMBER_KEY = 'almirah.member'
const SIGN_OUT_KEY = 'almirah.sign-out-pending'

/** Writes a file whole or not at all: to a new file first, then moved over the old one (#63 review finding 12). */
async function writeWhole(file: File, content: string | Uint8Array): Promise<void> {
  const next = new File(file.parentDirectory, `${file.name}.new`)
  await next.write(content)
  await next.move(file, { overwrite: true })
}

export const loadCopy = async (): Promise<string | null> => (ANSWERS.exists ? ANSWERS.text() : null)

export const saveCopy = async (text: string): Promise<void> => {
  COPY.create({ idempotent: true })
  await writeWhole(ANSWERS, text)
}

export const eraseCopy = async (): Promise<void> => {
  await SecureStore.deleteItemAsync(MEMBER_KEY)
  if (COPY.exists) COPY.delete()
}

export const rememberMember = async (server: string, personId: string): Promise<void> => {
  await SecureStore.setItemAsync(MEMBER_KEY, JSON.stringify({ server, personId }))
}

export const rememberedMember = async (server: string): Promise<string | null> => {
  const remembered: unknown = JSON.parse((await SecureStore.getItemAsync(MEMBER_KEY)) ?? 'null')
  return typeof remembered === 'object' && remembered !== null && 'server' in remembered && remembered.server === server && 'personId' in remembered && typeof remembered.personId === 'string' ? remembered.personId : null
}

// A sign-out the server has not heard of yet: the session stays in the Keychain, unused, until the server has (APP-22).
export const pendingSignOut = async (): Promise<boolean> => (await SecureStore.getItemAsync(SIGN_OUT_KEY)) === 'yes'
export const setPendingSignOut = async (pending: boolean): Promise<void> => {
  if (pending) await SecureStore.setItemAsync(SIGN_OUT_KEY, 'yes')
  else await SecureStore.deleteItemAsync(SIGN_OUT_KEY)
}

/** Said after signing out with the server unreachable (#63 review finding 4). */
export const SIGNED_OUT_OFFLINE =
  'Signed out on this device: the copy of your data and the Documents kept here are erased from this device. The server could not be reached, so your session still exists on the server until this device next connects, when Almirah ends it, or until you sign this device out under Devices and sign-in from another device.'

/** The iOS app runs once: no other tab to tell. */
export const sessionChanged = (): void => {}
export const onSessionChanged = (_listener: () => void): (() => void) => () => {}

// APP-21: the Documents this device keeps, each as `<id>.<extension>` beside the copy, so they go with it.
const DOCUMENTS = new Directory(COPY, 'documents')
const EXTENSION: Record<string, string> = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' }
const kept = (id: string, type: string) => new File(DOCUMENTS, `${id}.${EXTENSION[type] ?? 'bin'}`)
const keptFile = (id: string) => (DOCUMENTS.exists ? DOCUMENTS.list().find((file): file is File => file instanceof File && file.name.startsWith(`${id}.`) && !file.name.endsWith('.new')) : undefined)

export const keepDocument = async (id: string, type: string, bytes: ArrayBuffer): Promise<void> => {
  DOCUMENTS.create({ intermediates: true, idempotent: true })
  await writeWhole(kept(id, type), new Uint8Array(bytes))
}

export const keptDocuments = async (): Promise<string[]> => (DOCUMENTS.exists ? DOCUMENTS.list().filter((file) => !file.name.endsWith('.new')).map((file) => file.name.replace(/\..*$/, '')) : [])

/** The SHA-256 of a kept Document's bytes, in hex, worked out by iOS itself; null when it is not kept. */
export const digestOf = async (id: string): Promise<string | null> => (await keptFile(id)?.digest('SHA-256')) ?? null

export const dropDocument = async (id: string): Promise<void> => {
  if (DOCUMENTS.exists) for (const file of DOCUMENTS.list()) if (file.name.startsWith(`${id}.`)) file.delete()
}

/** Shows a kept Document in iOS's own viewer (Quick Look), from which it can be shared. False when it is not kept. */
export const openKept = async (id: string, name: string, type: string): Promise<boolean> => {
  const file = kept(id, type)
  if (!file.exists) return false
  await file.preview({ title: name, mimeType: type })
  return true
}

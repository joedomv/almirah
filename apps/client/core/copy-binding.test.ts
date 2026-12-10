// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fakeFetch } from '../test-support'

// The copy as the iOS app keeps it, on storage that outlives the app (APP-19, ADR 0007): a fresh start of the app reads
// it back, and serves it only to the Member and server it was kept for. #63 review findings 1, 12 and 14.

const device = vi.hoisted(() => ({ copy: null as string | null, member: null as string | null, broken: false, erased: 0 }))
vi.mock('./device', () => ({
  auth: () => ({ signOut: async () => ({}) }),
  changesServer: true,
  passkeysWork: false,
  leaveInvite: () => {},
  openedInvite: () => null,
  pickFile: async () => null,
  onDroppedFile: () => () => {},
  savedServer: async () => 'https://almirah.example.test',
  saveServer: async () => {},
  session: async () => ({ headers: {}, credentials: 'omit' as const }),
  saveDownload: async () => true,
  forgetSession: async () => {},
  pendingSignOut: async () => false,
  setPendingSignOut: async () => {},
  SIGNED_OUT_OFFLINE: 'made-up words',
  onSessionChanged: () => () => {},
  sessionChanged: () => {},
  loadCopy: async () => {
    if (device.broken) throw new Error('made-up unreadable file')
    return device.copy
  },
  saveCopy: async (text: string) => {
    device.copy = text
  },
  eraseCopy: async () => {
    device.copy = null
    device.member = null
    device.erased++
  },
  rememberMember: async (server: string, personId: string) => {
    device.member = JSON.stringify({ server, personId })
  },
  rememberedMember: async (server: string) => {
    const remembered: unknown = JSON.parse(device.member ?? 'null')
    return typeof remembered === 'object' && remembered !== null && 'server' in remembered && remembered.server === server && 'personId' in remembered && typeof remembered.personId === 'string' ? remembered.personId : null
  },
  keepDocument: async () => {},
  keptDocuments: async () => [],
  dropDocument: async () => {},
  digestOf: async () => null,
  openKept: async () => false,
}))

const asha = { member: { name: 'Asha', email: 'asha@example.test', role: 'full', personId: 'p-asha', totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' } }
const unreachable = () => fakeFetch(() => Promise.reject(new TypeError('Failed to fetch')))

/** The app as it starts afresh: its modules loaded anew, reading what the device kept. */
async function startApp() {
  vi.resetModules()
  const api = await import('./api')
  await api.loadServer()
  return api
}

/** Asha signs in on a fresh app, which keeps her Home's answer. */
async function keptForAsha() {
  const api = await startApp()
  fakeFetch(async () => Response.json(asha))
  await api.me()
  // What the app wrote to the device is there before the test looks.
  await (await import('./copy')).written()
  return api
}

beforeEach(() => {
  Object.assign(device, { copy: null, member: null, broken: false, erased: 0 })
})
afterEach(() => vi.unstubAllGlobals())

test('restarted offline, the app serves the copy to the Member it was kept for', async () => {
  await keptForAsha()
  const api = await startApp()
  unreachable()
  expect(await api.me()).toEqual(asha)
})

test("a copy kept for another server is erased, never served (#63 review findings 1, 14)", async () => {
  await keptForAsha()
  device.copy = device.copy!.replace('https://almirah.example.test', 'https://other.example.test')
  const api = await startApp()
  unreachable()
  await expect(api.me()).rejects.toThrow()
  expect(device.copy).toBeNull()
})

test('a copy kept for another Member than the one this session belongs to is erased, never served (#63 review finding 1)', async () => {
  await keptForAsha()
  device.member = JSON.stringify({ server: 'https://almirah.example.test', personId: 'p-ravi' })
  const api = await startApp()
  unreachable()
  await expect(api.me()).rejects.toThrow()
  expect(device.copy).toBeNull()
})

test("with no Member known for this device's session, nothing is served (#63 review finding 1)", async () => {
  await keptForAsha()
  device.member = null
  const api = await startApp()
  unreachable()
  await expect(api.me()).rejects.toThrow()
})

test('an unreadable copy is treated as none: the server is still used, and a 401 still erases (#63 review finding 12)', async () => {
  await keptForAsha()
  device.copy = '{"server": "https://almirah.exa'
  let api = await startApp()
  fakeFetch(async () => Response.json(asha))
  expect(await api.me()).toEqual(asha)

  device.broken = true
  api = await startApp()
  const erased = device.erased
  fakeFetch(async () => Response.json({ error: 'Not signed in' }, { status: 401 }))
  expect(await api.me()).toBeNull()
  expect(device.erased).toBe(erased + 1)
})

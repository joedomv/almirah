// @vitest-environment jsdom
import { expect, test, vi } from 'vitest'
import { chooseServer, serverVersion } from './api'

// The iOS device: a Keychain that is slow to write, holding the session of the server used before. A save finishes
// only when the test says so.
const keychain = vi.hoisted(() => ({ cookie: 'old-server-session', saved: () => {} }))
vi.mock('./device', () => ({
  auth: () => ({}),
  changesServer: true,
  passkeysWork: false,
  leaveInvite: () => {},
  openedInvite: () => null,
  pickFile: async () => null,
  onDroppedFile: () => () => {},
  downloadFile: null,
  loadCopy: async () => null,
  saveCopy: async () => {},
  eraseCopy: async () => {},
  forgetSession: async () => {},
  rememberMember: async () => {},
  rememberedMember: async () => null,
  onSessionChanged: () => () => {},
  sessionChanged: () => {},
  savedServer: async () => null,
  saveServer: async () => {
    await new Promise<void>((resolve) => (keychain.saved = resolve))
    keychain.cookie = ''
  },
  session: async () => ({ headers: keychain.cookie ? { cookie: keychain.cookie } : {}, credentials: 'omit' as const }),
}))

test('no request reaches a newly chosen server carrying the previous server\'s session, however slow the Keychain is (HH-9, APP-2)', async () => {
  const sent: { url: string; cookie: string | null }[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input instanceof Request ? input.url : input), cookie: new Headers(init?.headers).get('cookie') })
    return Response.json({ version: '0.1.0' })
  })
  const chosen = chooseServer({ server: 'https://new.example.test' })
  await serverVersion().catch(() => null) // a request made while the choice is being saved
  keychain.saved()
  await chosen
  await serverVersion()
  const toNew = sent.filter((request) => request.url.startsWith('https://new.example.test'))
  expect(toNew.length).toBeGreaterThan(0)
  expect(toNew.map((request) => request.cookie)).toEqual(toNew.map(() => null))
  vi.unstubAllGlobals()
})

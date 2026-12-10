// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../test-support'
import { FullOnly, Sections } from './manage/Sections'
import { SessionProvider } from './shell/session'
import { Bar } from './shell/Bar'
import { AcceptInvite } from './sign-in/AcceptInvite'
import { Connect } from './sign-in/Connect'
import { Setup } from './sign-in/Setup'
import { SignIn } from './sign-in/SignIn'
import { Unreachable } from './sign-in/Unreachable'

// The router and the camera belong to the device, so the tests stand in for them.
let pathname = '/'
vi.mock('expo-router', () => ({
  usePathname: () => pathname,
  // Like the real Link on the web: an anchor that keeps the label and aria-* props.
  Redirect: ({ href }: { href: string }) => <p>Redirected to {href}</p>,
  Link: ({ href, children, accessibilityLabel, 'aria-current': current }: any) => (
    <a href={href} aria-label={accessibilityLabel} aria-current={current}>
      {children}
    </a>
  ),
}))
// The camera: `allowed` is the Member's answer to the permission prompt, and `scan` shows it a QR code.
const camera = vi.hoisted(() => ({ allowed: false, scan: (_data: string) => {} }))
vi.mock('expo-camera', () => ({
  useCameraPermissions: () => [null, async () => ({ granted: camera.allowed })],
  CameraView: ({ onBarcodeScanned, accessibilityLabel }: { onBarcodeScanned: (scanned: { data: string }) => void; accessibilityLabel: string }) => {
    camera.scan = (data) => onBarcodeScanned({ data })
    return <div aria-label={accessibilityLabel} />
  },
}))

afterEach(() => {
  cleanup()
  camera.allowed = false
  vi.unstubAllGlobals()
})
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

test('the bar shows Home, Ask, Notifications and Manage, and marks the current one for screen readers (APP-5, APP-23)', () => {
  pathname = '/ask'
  render(<Bar wide={false} />)
  const tabs = screen.getAllByRole('link')
  expect(tabs.map((tab) => tab.getAttribute('aria-label'))).toEqual(['Home', 'Ask', 'Notifications', 'Manage'])
  expect(tabs.map((tab) => tab.getAttribute('aria-current'))).toEqual([null, 'page', null, null])
  // Not colour alone: the current item is also underlined.
  expect(tabs[1]!.querySelector('[style*="underline"]')).not.toBeNull()
  expect(tabs[0]!.querySelector('[style*="underline"]')).toBeNull()
})

test('Notifications on the bar carries the count of Review items waiting, as a number and in words (APP-13, APP-23)', async () => {
  pathname = '/'
  fakeFetch(async () => Response.json({ items: [{ id: 'r1', kind: 'finance.no-account' }, { id: 'r2', kind: 'finance.duplicate' }] }))
  render(<Bar wide={false} />)
  await settled()
  const notifications = screen.getByRole('link', { name: 'Notifications, 2 waiting' })
  expect(notifications.textContent).toContain('(2)')
})

test('a Member signs in with their email and password, and is told in words when it fails (HH-7, APP-23)', async () => {
  const onSignIn = vi.fn().mockResolvedValue('The email or password is not right.')
  render(<SignIn onSignIn={onSignIn} onCode={vi.fn()} />)
  type('Email', 'asha@example.test')
  type('Password', 'made-up horse battery')
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  expect(onSignIn).toHaveBeenCalledWith('asha@example.test', 'made-up horse battery')
  await settled()
  expect(screen.getByRole('alert').textContent).toBe('Not done: The email or password is not right.')
})

test('typing the server address connects the app to it (APP-2)', () => {
  const onConnect = vi.fn().mockResolvedValue(undefined)
  render(<Connect onConnect={onConnect} />)
  type("Or type your server's address", 'almirah.example.ts.net')
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  expect(onConnect).toHaveBeenCalledWith({ server: 'https://almirah.example.ts.net' })
})

test('an address that is not HTTPS is refused in words (APP-4)', () => {
  const onConnect = vi.fn().mockResolvedValue(undefined)
  render(<Connect onConnect={onConnect} />)
  type("Or type your server's address", 'http://almirah.example.test')
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  expect(onConnect).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toContain('https://')
})

test('when the camera is not allowed, the Member is told to type the address instead (APP-2)', async () => {
  render(<Connect onConnect={vi.fn().mockResolvedValue(undefined)} />)
  fireEvent.click(screen.getByRole('button', { name: 'Scan a QR code' }))
  await settled()
  expect(screen.getByRole('alert').textContent).toContain('type the address instead')
})

test('first run in the app sends the Almirah and first Member, with INR as the Home currency (HH-6)', () => {
  const onSetUp = vi.fn().mockResolvedValue(null)
  render(<Setup onSetUp={onSetUp} />)
  type('Name of your Almirah', 'The Example Family')
  type('Your name', 'Asha Example')
  type('Your email, to sign in with', 'asha@example.test')
  type('Password, at least 12 characters', 'made-up horse battery')
  fireEvent.click(screen.getByRole('button', { name: 'Create the Almirah' }))
  expect(onSetUp).toHaveBeenCalledWith({
    almirahName: 'The Example Family',
    homeCurrency: 'INR',
    name: 'Asha Example',
    email: 'asha@example.test',
    password: 'made-up horse battery',
  })
})

test('every text box and button on the sign-in screens has a screen-reader label (APP-23)', () => {
  for (const ui of [<AcceptInvite onAccept={vi.fn()} />, <SignIn onSignIn={vi.fn()} onCode={vi.fn()} />, <Connect onConnect={vi.fn().mockResolvedValue(undefined)} />, <Setup onSetUp={vi.fn()} />]) {
    const { container, unmount } = render(ui)
    const controls = [...container.querySelectorAll('input, [role="button"], button')]
    expect(controls.length).toBeGreaterThan(1)
    for (const control of controls) expect(control.getAttribute('aria-label')).toBeTruthy()
    unmount()
  }
})

test('a person accepting an invite gives their name, email and own password, and is told in words when it fails (HH-15, APP-23)', async () => {
  const onAccept = vi.fn().mockResolvedValue('This invite is no longer valid. Ask for a new one.')
  render(<AcceptInvite onAccept={onAccept} />)
  type('Your name', 'Ravi Example')
  type('Your email, to sign in with', 'ravi@example.test')
  type('Password, at least 12 characters', 'made-up correct staple')
  fireEvent.click(screen.getByRole('button', { name: 'Join' }))
  expect(onAccept).toHaveBeenCalledWith({ name: 'Ravi Example', email: 'ravi@example.test', password: 'made-up correct staple' })
  await settled()
  expect(screen.getByRole('alert').textContent).toBe('Not done: This invite is no longer valid. Ask for a new one.')
})

test('scanning an invite QR code in the app hands over the server, the invite token and the public key (APP-2, HH-14)', async () => {
  camera.allowed = true
  const onConnect = vi.fn().mockResolvedValue(undefined)
  render(<Connect onConnect={onConnect} />)
  fireEvent.click(screen.getByRole('button', { name: 'Scan a QR code' }))
  await settled()
  screen.getByLabelText('Camera, looking for a QR code')
  act(() => camera.scan('https://almirah.example.ts.net/invite?token=0123abcd&key=made-up-key'))
  expect(onConnect).toHaveBeenCalledWith({ server: 'https://almirah.example.ts.net', inviteToken: '0123abcd', publicKey: 'made-up-key' })
})

test('when the server cannot be reached, setup, joining and signing in say so and can be tried again (HH-6, HH-7, HH-15)', async () => {
  const lost = () => vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
  const forms = [
    { ui: <Setup onSetUp={lost()} />, button: 'Create the Almirah' },
    { ui: <AcceptInvite onAccept={lost()} />, button: 'Join' },
    { ui: <SignIn onSignIn={lost()} onCode={vi.fn()} />, button: 'Sign in', fill: ['Email', 'Password'] },
  ]
  for (const { ui, button, fill = [] } of forms) {
    const { unmount } = render(ui)
    for (const label of fill) type(label, 'made-up value')
    fireEvent.click(screen.getByRole('button', { name: button }))
    await settled()
    expect(screen.getByRole('alert').textContent).toBe('Not done: The server could not be reached. Try again.')
    expect(screen.getByRole('button', { name: button }).getAttribute('aria-disabled')).not.toBe('true')
    unmount()
  }
})

test('when the saved server cannot be reached, the app can try again or be pointed at another server (APP-2)', () => {
  const onRetry = vi.fn()
  const onChangeServer = vi.fn()
  render(<Unreachable onRetry={onRetry} onChangeServer={onChangeServer} />)
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(onRetry).toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Use another server' }))
  expect(onChangeServer).toHaveBeenCalled()
})

test('the web app, which is served by its server, offers no other server (APP-2)', () => {
  render(<Unreachable onRetry={vi.fn()} />)
  expect(screen.queryByRole('button', { name: 'Use another server' })).toBeNull()
})

test('when this device cannot save the address, Connect says so in words (APP-2)', async () => {
  render(<Connect onConnect={vi.fn().mockRejectedValue(new Error('Keychain unavailable'))} />)
  type("Or type your server's address", 'almirah.example.ts.net')
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await settled()
  expect(screen.getByRole('alert').textContent).toBe('Not done: This device could not save the address. Try again.')
})

const member = { name: 'Kavi Example', email: 'kavi@example.test', personId: 'p3', totp: false }

test('Manage shows a Limited Member only the sections they can use, and who their Guardians are (APP-15, HH-19)', () => {
  render(<Sections member={{ ...member, role: 'limited', guardians: ['Asha Example'] }} />)
  expect(screen.getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual(['Get started', 'Accounts', 'Sources', 'Documents', 'Devices and sign-in'])
  expect(screen.getByText('Your Guardians: Asha Example.')).toBeTruthy()
})

test('Manage shows a Full Member every section (APP-15)', () => {
  render(<Sections member={{ ...member, role: 'full', guardians: [] }} />)
  expect(screen.getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual(['Get started', 'People', 'Accounts', 'Sources', 'Documents', 'Devices and sign-in', 'Categories', 'AI models', 'Backups', 'Status'])
  expect(screen.queryByText(/Guardians/)).toBeNull()
})

test('a screen only a Full Member can use sends a Limited Member back to Manage (APP-15)', () => {
  const as = (role: string) => ({ me: { member: { ...member, role, guardians: [] }, almirah: { name: '', homeCurrency: '' } }, refresh: () => {} })
  render(
    <SessionProvider value={as('limited')}>
      <FullOnly>
        <p>Made-up Full Member screen</p>
      </FullOnly>
    </SessionProvider>,
  )
  expect(screen.getByText('Redirected to /manage')).toBeTruthy()
  expect(screen.queryByText('Made-up Full Member screen')).toBeNull()
  cleanup()
  render(
    <SessionProvider value={as('full')}>
      <FullOnly>
        <p>Made-up Full Member screen</p>
      </FullOnly>
    </SessionProvider>,
  )
  expect(screen.getByText('Made-up Full Member screen')).toBeTruthy()
})

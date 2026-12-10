// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { settled } from '../../test-support'
import { SignIn } from '../sign-in/SignIn'
import type { Device, Safety } from '../api'
import { DevicesAndSignIn } from './DevicesAndSignIn'

afterEach(cleanup)
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

const phone = { id: 'd1', name: 'Almirah app', signedInAt: '2026-01-02T00:00:00.000Z', lastSeenAt: '2026-01-05T00:00:00.000Z', current: false }
const laptop = { id: 'd2', name: 'Firefox on Mac', signedInAt: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-06T00:00:00.000Z', current: true }

/** Stand-ins for the server calls. Each test overrides what it cares about. */
const safety = (over: Partial<Safety> = {}): Safety => ({
  devices: vi.fn().mockResolvedValue([laptop, phone]),
  revokeDevice: vi.fn().mockResolvedValue(null),
  passkeys: null,
  startTotp: vi.fn().mockResolvedValue({ key: 'MADEUPKEY234', uri: 'otpauth://totp/Almirah:asha@example.test?secret=MADEUPKEY234', backupCodes: ['aaaa-bbbb', 'cccc-dddd'] }),
  confirmTotp: vi.fn().mockResolvedValue(null),
  stopTotp: vi.fn().mockResolvedValue(null),
  resetLink: vi.fn().mockResolvedValue({ link: 'https://almirah.example.test/reset-password?token=made-up' }),
  signOut: vi.fn().mockResolvedValue(undefined),
  changePassword: vi.fn().mockResolvedValue(null),
  saveArchive: vi.fn().mockResolvedValue({ digest: 'made-up-digest', shared: [{ id: 'a1', name: 'Made-up joint savings' }], newOwners: [{ id: 'p2', name: 'Ravi Example' }] }),
  leave: vi.fn().mockResolvedValue(null),
  ...over,
})

test('a Member sees their devices, with this one said in words, and signs another one out (HH-10, APP-23)', async () => {
  const calls = safety()
  render(<DevicesAndSignIn safety={calls} totpOn={false} full onSignedOut={vi.fn()} />)
  await settled()
  const mine = screen.getByRole('group', { name: 'Firefox on Mac' })
  expect(mine.textContent).toContain('This device')
  expect(within(mine).queryByRole('button')).toBeNull()

  vi.mocked(calls.devices).mockResolvedValue([laptop])
  fireEvent.click(within(screen.getByRole('group', { name: 'Almirah app' })).getByRole('button', { name: 'Sign out Almirah app' }))
  expect(calls.revokeDevice).toHaveBeenCalledWith('d1')
  await settled()
  expect(calls.devices).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('group', { name: 'Almirah app' })).toBeNull()
})

test('a device that could not be signed out is said in words (APP-23)', async () => {
  render(<DevicesAndSignIn safety={safety({ revokeDevice: vi.fn().mockResolvedValue('That device could not be signed out.') })} totpOn={false} full onSignedOut={vi.fn()} />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Sign out Almirah app' }))
  await settled()
  expect(screen.getByRole('alert').textContent).toBe('Not done: That device could not be signed out.')
})

test('a Member signs out of this device', async () => {
  const calls = safety()
  const onSignedOut = vi.fn()
  render(<DevicesAndSignIn safety={calls} totpOn={false} full onSignedOut={onSignedOut} />)
  press('Sign out')
  await settled()
  expect(onSignedOut).toHaveBeenCalled()
  expect(calls.signOut).toHaveBeenCalled()
})

test('a Member turns on authenticator codes: password, then the key and backup codes, then a code from the app (HH-8)', async () => {
  const calls = safety()
  render(<DevicesAndSignIn safety={calls} totpOn={false} full onSignedOut={vi.fn()} />)
  const section = screen.getByRole('group', { name: 'Authenticator codes' })
  expect(section.textContent).toContain('Status: Off')

  type('Your password, to turn authenticator codes on', 'made-up horse battery')
  press('Turn on authenticator codes')
  expect(calls.startTotp).toHaveBeenCalledWith('made-up horse battery')
  await settled()
  expect(screen.getByLabelText('Setup key').textContent).toBe('MADEUPKEY234')
  expect(section.textContent).toContain('aaaa-bbbb')
  expect(section.textContent).toContain('cccc-dddd')

  type('Six-digit code from the app', '123456')
  press('Confirm the code')
  expect(calls.confirmTotp).toHaveBeenCalledWith('123456')
  await settled()
  expect(section.textContent).toContain('Status: On')
  expect(screen.queryByLabelText('Setup key')).toBeNull()
})

test('a Member with authenticator codes on can turn them off with their password (HH-8)', async () => {
  const calls = safety()
  render(<DevicesAndSignIn safety={calls} totpOn full onSignedOut={vi.fn()} />)
  type('Your password, to turn authenticator codes off', 'made-up horse battery')
  press('Turn off authenticator codes')
  expect(calls.stopTotp).toHaveBeenCalledWith('made-up horse battery')
  await settled()
  expect(screen.getByRole('group', { name: 'Authenticator codes' }).textContent).toContain('Status: Off')
})

test('where passkeys work, a Member adds one and removes one (HH-8)', async () => {
  const passkeys = {
    list: vi.fn().mockResolvedValue([{ id: 'k1', name: 'Laptop fingerprint' }]),
    add: vi.fn().mockResolvedValue(null),
    remove: vi.fn().mockResolvedValue(null),
  }
  render(<DevicesAndSignIn safety={safety({ passkeys })} totpOn={false} full onSignedOut={vi.fn()} />)
  await settled()
  screen.getByText('Laptop fingerprint')
  type('Name for the new passkey', 'Phone')
  press('Add a passkey')
  expect(passkeys.add).toHaveBeenCalledWith('Phone')
  press('Remove the passkey Laptop fingerprint')
  expect(passkeys.remove).toHaveBeenCalledWith('k1')
})

test('where passkeys do not work, the screen says so instead of offering them (HH-8)', async () => {
  render(<DevicesAndSignIn safety={safety()} totpOn={false} full onSignedOut={vi.fn()} />)
  expect(screen.getByRole('group', { name: 'Passkeys' }).textContent).toContain('web app')
  expect(screen.queryByRole('button', { name: 'Add a passkey' })).toBeNull()
})

test('a Member creates a reset link for one who forgot their password (HH-12)', async () => {
  const calls = safety()
  render(<DevicesAndSignIn safety={calls} totpOn={false} full onSignedOut={vi.fn()} />)
  type('Email of the Member who forgot their password', 'ravi@example.test')
  press('Create a reset link')
  expect(calls.resetLink).toHaveBeenCalledWith('ravi@example.test')
  await settled()
  expect(screen.getByLabelText('Reset link').textContent).toBe('https://almirah.example.test/reset-password?token=made-up')
})

test('every text box and button has a screen-reader label, and text sizes follow the reader (APP-23)', async () => {
  const passkeys = { list: vi.fn().mockResolvedValue([{ id: 'k1', name: 'Laptop fingerprint' }]), add: vi.fn(), remove: vi.fn() }
  const { container } = render(<DevicesAndSignIn safety={safety({ passkeys })} totpOn={false} full onSignedOut={vi.fn()} />)
  await settled()
  screen.getByText('Laptop fingerprint')
  screen.getByRole('group', { name: 'Almirah app' })
  const controls = [...container.querySelectorAll('input, [role="button"], button')]
  expect(controls.length).toBeGreaterThan(6)
  for (const control of controls) expect(control.getAttribute('aria-label')).toBeTruthy()
  // No fixed pixel text: sizes are in rem.
  const sized = [...container.querySelectorAll<HTMLElement>('[style*="font-size"]')]
  expect(sized.length).toBeGreaterThan(6)
  for (const el of sized) expect(el.style.fontSize).toMatch(/rem$/)
})

test('signing in asks for a code when the Member has authenticator codes on (HH-8)', async () => {
  const onSignIn = vi.fn().mockResolvedValue({ needsCode: true })
  const onCode = vi.fn().mockResolvedValue('That code is not right.')
  render(<SignIn onSignIn={onSignIn} onCode={onCode} />)
  type('Email', 'asha@example.test')
  type('Password', 'made-up horse battery')
  press('Sign in')
  await settled()
  fireEvent.change(screen.getByLabelText('Code from your authenticator app, or a backup code'), { target: { value: '123456' } })
  press('Sign in')
  expect(onCode).toHaveBeenCalledWith('123456')
  await settled()
  expect(screen.getByRole('alert').textContent).toBe('Not done: That code is not right.')
})

test('signing in offers a passkey only where passkeys work (HH-8)', async () => {
  const onPasskey = vi.fn().mockResolvedValue(null)
  const { unmount } = render(<SignIn onSignIn={vi.fn()} onCode={vi.fn()} onPasskey={onPasskey} />)
  press('Sign in with a passkey')
  expect(onPasskey).toHaveBeenCalled()
  unmount()
  render(<SignIn onSignIn={vi.fn()} onCode={vi.fn()} />)
  expect(screen.queryByRole('button', { name: 'Sign in with a passkey' })).toBeNull()
})

test('given other server calls, the screen lists devices and passkeys from those (HH-8, HH-10)', async () => {
  const passkeys = (name: string) => ({ list: vi.fn().mockResolvedValue([{ id: name, name }]), add: vi.fn(), remove: vi.fn() })
  const { rerender } = render(<DevicesAndSignIn safety={safety({ passkeys: passkeys('Old key') })} totpOn={false} full onSignedOut={vi.fn()} />)
  await settled()
  screen.getByRole('group', { name: 'Almirah app' })
  screen.getByText('Old key')

  rerender(<DevicesAndSignIn safety={safety({ devices: vi.fn().mockResolvedValue([laptop]), passkeys: passkeys('New key') })} totpOn={false} full onSignedOut={vi.fn()} />)
  await settled()
  screen.getByText('New key')
  screen.getByRole('group', { name: 'Firefox on Mac' })
  expect(screen.queryByRole('group', { name: 'Almirah app' })).toBeNull()
})

test('an answer from server calls the screen no longer uses is ignored, even when it comes last (HH-8, HH-10)', async () => {
  let answerOld = (_: Device[]) => {}
  let answerOldKeys = (_: { id: string; name: string }[]) => {}
  const oldDevices = vi.fn(() => new Promise<Device[]>((resolve) => (answerOld = resolve)))
  const oldKeys = vi.fn(() => new Promise<{ id: string; name: string }[]>((resolve) => (answerOldKeys = resolve)))
  const old = safety({ devices: oldDevices, passkeys: { list: oldKeys, add: vi.fn(), remove: vi.fn() } })
  const { rerender } = render(<DevicesAndSignIn safety={old} totpOn={false} full onSignedOut={vi.fn()} />)
  const current = safety({ devices: vi.fn().mockResolvedValue([laptop]), passkeys: { list: vi.fn().mockResolvedValue([{ id: 'k2', name: 'New key' }]), add: vi.fn(), remove: vi.fn() } })
  rerender(<DevicesAndSignIn safety={current} totpOn={false} full onSignedOut={vi.fn()} />)
  await settled()
  screen.getByText('New key')
  screen.getByRole('group', { name: 'Firefox on Mac' })
  // The old calls were made, so the answers below are theirs, coming last.
  expect(oldDevices).toHaveBeenCalled()
  expect(oldKeys).toHaveBeenCalled()

  answerOld([laptop, phone])
  answerOldKeys([{ id: 'k1', name: 'Old key' }])
  await settled()
  expect(screen.queryByRole('group', { name: 'Almirah app' })).toBeNull()
  expect(screen.queryByText('Old key')).toBeNull()
})

test('a device sign-out that cannot reach the server is said in words, not dropped (HH-10, APP-23)', async () => {
  render(<DevicesAndSignIn safety={safety({ revokeDevice: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) })} totpOn={false} full onSignedOut={vi.fn()} />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Sign out Almirah app' }))
  await settled()
  expect(screen.getByRole('alert').textContent).toBe('Not done: The server could not be reached. Try again.')
})

test('a Member changes their own password while signed in', async () => {
  const calls = safety()
  render(<DevicesAndSignIn safety={calls} totpOn={false} full onSignedOut={vi.fn()} />)
  type('Your current password', 'made-up horse battery')
  type('New password, at least 12 characters', 'made-up staple lantern')
  press('Change password')
  await settled()
  screen.getByText('Your password is changed.')
  expect(calls.changePassword).toHaveBeenCalledWith('made-up horse battery', 'made-up staple lantern')
})

test('a Limited Member is not offered reset links, which only a Full Member makes (HH-12, HH-30)', async () => {
  render(<DevicesAndSignIn safety={safety()} totpOn={false} full={false} onSignedOut={vi.fn()} />)
  await settled()
  screen.getByRole('group', { name: 'Devices' })
  expect(screen.queryByRole('group', { name: 'A Member forgot their password' })).toBeNull()
})

test('a Member saves their Private records first, chooses who owns what others see, then leaves and is signed out (HH-27, HH-28)', async () => {
  const calls = safety()
  const onSignedOut = vi.fn()
  render(<DevicesAndSignIn safety={calls} totpOn={false} full onSignedOut={onSignedOut} />)
  expect(screen.queryByRole('button', { name: 'Leave this Almirah now' })).toBeNull()
  press('Save my Private records')
  // The Almirah is the new Owner unless the Member chooses someone else.
  await settled()
  const owner = screen.getByRole('radiogroup', { name: 'New Owner of Made-up joint savings' })
  expect(within(owner).getByRole('radio', { name: 'The Almirah' }).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(within(owner).getByRole('radio', { name: 'Ravi Example' }))
  expect(calls.leave).not.toHaveBeenCalled()
  press('Leave this Almirah now')
  await settled()
  expect(onSignedOut).toHaveBeenCalled()
  expect(calls.leave).toHaveBeenCalledWith('made-up-digest', { a1: 'p2' })
})

test('when the Private records are not saved, leaving is not offered, and the Member is told in words (HH-28, APP-23)', async () => {
  render(<DevicesAndSignIn safety={safety({ saveArchive: vi.fn().mockResolvedValue({ problem: 'Your Private records were not saved. Save them before you leave.' }) })} totpOn={false} full onSignedOut={vi.fn()} />)
  press('Save my Private records')
  await settled()
  expect(screen.getByRole('alert').textContent).toContain('were not saved')
  expect(screen.queryByRole('button', { name: 'Leave this Almirah now' })).toBeNull()
})

test('a refused leave is said in words, and the Member stays signed in (APP-23)', async () => {
  const onSignedOut = vi.fn()
  render(<DevicesAndSignIn safety={safety({ leave: vi.fn().mockResolvedValue('There must always be a Full Member, and you are the last one.') })} totpOn={false} full onSignedOut={onSignedOut} />)
  press('Save my Private records')
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Leave this Almirah now' }))
  await settled()
  expect(screen.getByRole('alert').textContent).toContain('you are the last one')
  expect(onSignedOut).not.toHaveBeenCalled()
})

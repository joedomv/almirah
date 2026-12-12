import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Linking, ScrollView, Text, View } from 'react-native'
import type { Device, Safety, Saved } from '../api'
import { Body, Button, Choice, Field, Problem, Screen, size, useNewest, useSubmit } from '../ui'

interface Props {
  safety: Safety
  /** Whether the Member has authenticator codes (TOTP) on. */
  totpOn: boolean
  /** Whether the Member is a Full Member, who alone makes reset links (HH-12). */
  full: boolean
  /** Called when this device no longer has a session. */
  onSignedOut: () => void
}

/** Manage → Devices and sign-in (HH-8, HH-10, HH-12, HH-27). */
export function DevicesAndSignIn({ safety, totpOn, full, onSignedOut }: Props) {
  return (
    <ScrollView>
      <Screen title="Devices and sign-in">
        <Devices safety={safety} />
        <Passkeys passkeys={safety.passkeys} />
        <Totp safety={safety} startsOn={totpOn} />
        <ChangePassword safety={safety} />
        {full && <ResetLink safety={safety} />}
        <Button label="Sign out" onPress={() => void safety.signOut().then(onSignedOut, onSignedOut)} worksOffline />
        <Leave safety={safety} onLeft={onSignedOut} />
      </Screen>
    </ScrollView>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View role="group" aria-label={title} style={{ gap: 8 }}>
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        {title}
      </Text>
      {children}
    </View>
  )
}

/** Text the Member copies: a key or a link. */
function Copyable({ label, children }: { label: string; children: string }) {
  return (
    <Text selectable accessibilityLabel={label} style={{ fontSize: size(1), fontFamily: 'monospace' }}>
      {children}
    </Text>
  )
}

const day = (iso: string) => new Date(iso).toLocaleDateString()

function Devices({ safety }: { safety: Safety }) {
  const [devices, setDevices] = useState<Device[]>()
  const { problem, setProblem, submit } = useSubmit()
  const newest = useNewest()
  const load = useCallback(() => newest(safety.devices(), setDevices, () => setProblem('Your devices could not be loaded.')), [safety, newest, setProblem])
  useEffect(load, [load])

  const revoke = (id: string) =>
    submit(async () => {
      const failed = await safety.revokeDevice(id)
      if (!failed) load()
      return failed
    })

  return (
    <Section title="Devices">
      <Body>Every device signed in as you. Sign out any you do not know or no longer use.</Body>
      {devices?.map((device) => (
        <View key={device.id} role="group" aria-label={device.name} style={{ gap: 4 }}>
          <Text style={{ fontSize: size(1), fontWeight: 'bold' }}>{device.name}</Text>
          <Body>
            Signed in {day(device.signedInAt)}, last used {day(device.lastSeenAt)}
          </Body>
          {device.current ? <Body>This device</Body> : <Button label={`Sign out ${device.name}`} onPress={() => revoke(device.id)} />}
        </View>
      ))}
      <Problem>{problem}</Problem>
    </Section>
  )
}

function Passkeys({ passkeys }: { passkeys: Safety['passkeys'] }) {
  const [list, setList] = useState<{ id: string; name: string }[]>([])
  const [name, setName] = useState('')
  const { problem, setProblem, submit } = useSubmit()
  const newest = useNewest()
  const load = useCallback(() => {
    if (passkeys) newest(passkeys.list(), setList, () => setProblem('Your passkeys could not be loaded.'))
  }, [passkeys, newest, setProblem])
  useEffect(load, [load])

  if (!passkeys) {
    return (
      <Section title="Passkeys">
        <Body>A passkey is added in the web app, opened at your server's address over HTTPS. Your password always works.</Body>
      </Section>
    )
  }
  const change = (doing: () => Promise<string | null>) =>
    submit(async () => {
      const failed = await doing()
      setName('')
      load()
      return failed
    })
  return (
    <Section title="Passkeys">
      <Body>Sign in with your fingerprint, face or device PIN. Your password always works too.</Body>
      {list.map((passkey) => (
        <View key={passkey.id} style={{ gap: 4 }}>
          <Body>{passkey.name}</Body>
          <Button label={`Remove the passkey ${passkey.name}`} onPress={() => change(() => passkeys.remove(passkey.id))} />
        </View>
      ))}
      <Field label="Name for the new passkey" value={name} onChangeText={setName} />
      <Button label="Add a passkey" onPress={() => change(() => passkeys.add(name.trim()))} />
      <Problem>{problem}</Problem>
    </Section>
  )
}

function Totp({ safety, startsOn }: { safety: Safety; startsOn: boolean }) {
  const [on, setOn] = useState(startsOn)
  const [setup, setSetup] = useState<{ key: string; uri: string; backupCodes: string[] }>()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const { problem, setProblem, submit } = useSubmit()

  const start = () =>
    submit(async () => {
      const started = await safety.startTotp(password)
      setPassword('')
      if ('problem' in started) return started.problem
      setSetup(started)
      return null
    })
  const confirm = () =>
    submit(async () => {
      const failed = await safety.confirmTotp(code.trim())
      if (failed) return failed
      setSetup(undefined)
      setCode('')
      setOn(true)
      return null
    })
  const stop = () =>
    submit(async () => {
      const failed = await safety.stopTotp(password)
      setPassword('')
      if (!failed) setOn(false)
      return failed
    })

  return (
    <Section title="Authenticator codes">
      <Body>Status: {on ? 'On' : 'Off'}</Body>
      {setup ? (
        <>
          <Body>Add this key to your authenticator app, then type the code the app shows.</Body>
          <Copyable label="Setup key">{setup.key}</Copyable>
          <Button label="Open my authenticator app" worksOffline onPress={() => {
              Linking.openURL(setup.uri).catch(() => setProblem('No authenticator app opened. Add the setup key to it by hand.'))
            }} />
          <Body>Backup codes. Each works once if you lose the app. Keep them somewhere safe: they are not shown again.</Body>
          <Copyable label="Backup codes">{setup.backupCodes.join('\n')}</Copyable>
          <Field label="Six-digit code from the app" value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" />
          <Button label="Confirm the code" onPress={confirm} disabled={!code} />
        </>
      ) : on ? (
        <>
          <Field label="Your password, to turn authenticator codes off" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" />
          <Button label="Turn off authenticator codes" onPress={stop} disabled={!password} />
        </>
      ) : (
        <>
          <Body>After your password, signing in will also ask for a code from an authenticator app.</Body>
          <Field label="Your password, to turn authenticator codes on" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" />
          <Button label="Turn on authenticator codes" onPress={start} disabled={!password} />
        </>
      )}
      <Problem>{problem}</Problem>
    </Section>
  )
}

function ResetLink({ safety }: { safety: Safety }) {
  const [email, setEmail] = useState('')
  const [link, setLink] = useState<string>()
  const { problem, submit } = useSubmit()

  const create = () =>
    submit(async () => {
      const made = await safety.resetLink(email.trim())
      setLink('link' in made ? made.link : undefined)
      return 'problem' in made ? made.problem : null
    })
  return (
    <Section title="A Member forgot their password">
      <Body>Create a link and send it to them yourself. Whoever opens it chooses that Member's new password, so send it only to them.</Body>
      <Field label="Email of the Member who forgot their password" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
      <Button label="Create a reset link" onPress={create} disabled={!email} />
      {link && (
        <>
          <Copyable label="Reset link">{link}</Copyable>
          <Body>It works once, for one hour.</Body>
        </>
      )}
      <Problem>{problem}</Problem>
    </Section>
  )
}

function ChangePassword({ safety }: { safety: Safety }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [done, setDone] = useState(false)
  const { problem, submit } = useSubmit()

  const change = () =>
    submit(async () => {
      const failed = await safety.changePassword(current, next)
      setDone(!failed)
      if (!failed) setCurrent('')
      if (!failed) setNext('')
      return failed
    })
  return (
    <Section title="Password">
      <Field label="Your current password" value={current} onChangeText={setCurrent} secureTextEntry autoComplete="current-password" />
      <Field label="New password, at least 12 characters" value={next} onChangeText={setNext} secureTextEntry autoComplete="new-password" />
      <Button label="Change password" onPress={change} disabled={!current || !next} />
      {done && <Body>Your password is changed.</Body>}
      <Problem>{problem}</Problem>
    </Section>
  )
}

const ALMIRAH = 'the Almirah'

/**
 * HH-27, HH-28: leaving is two steps. First the Member saves their Private records, as often as they like; nothing
 * changes. Then they choose who owns each record others can see, and leave: only the archive they saved is deleted.
 */
function Leave({ safety, onLeft }: { safety: Safety; onLeft: () => void }) {
  const [saved, setSaved] = useState<Saved>()
  const [owners, setOwners] = useState<Record<string, string>>({})
  const { busy, problem, submit } = useSubmit()

  const save = () =>
    submit(async () => {
      const done = await safety.saveArchive()
      if ('problem' in done) return done.problem
      setSaved(done)
      return null
    })
  const leave = (digest: string) =>
    submit(async () => {
      const chosen = Object.fromEntries(saved!.shared.map((record) => [record.id, owners[record.id] && owners[record.id] !== ALMIRAH ? owners[record.id]! : null]))
      const failed = await safety.leave(digest, chosen)
      if (!failed) onLeft()
      return failed
    })
  return (
    <Section title="Leave this Almirah">
      <Body>Your login ends on every device. Your Private records are deleted from the Almirah, so save them to this device first. Everything else stays.</Body>
      <Button label={saved ? 'Save my Private records again' : 'Save my Private records'} onPress={save} disabled={busy} />
      {saved && (
        <>
          <Body>Saved. Records others can see stay in the Almirah: choose who owns each from now on.</Body>
          {saved.shared.map((record) => (
            <Choice
              key={record.id}
              label={`New Owner of ${record.name}`}
              options={[{ value: ALMIRAH, label: 'The Almirah' }, ...saved.newOwners.map((person) => ({ value: person.id, label: person.name }))]}
              value={owners[record.id] ?? ALMIRAH}
              onChange={(owner) => setOwners((o) => ({ ...o, [record.id]: owner }))}
            />
          ))}
          <Button label={busy ? 'Leaving…' : 'Leave this Almirah now'} onPress={() => leave(saved.digest)} disabled={busy} />
        </>
      )}
      <Problem>{problem}</Problem>
    </Section>
  )
}

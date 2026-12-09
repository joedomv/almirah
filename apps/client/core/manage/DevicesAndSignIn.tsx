import { useEffect, useState, type ReactNode } from 'react'
import { Linking, ScrollView, Text, View } from 'react-native'
import { Body, Button, Field, Problem, Screen, size } from '../ui'

export interface Device {
  id: string
  name: string
  signedInAt: string
  lastSeenAt: string
  current: boolean
}

/** Null when it worked, or what went wrong, in words. */
type Outcome = Promise<string | null>

/** The server calls this screen makes. `core/api.ts` has the real ones. */
export interface Safety {
  devices(): Promise<Device[]>
  revokeDevice(id: string): Outcome
  /** Null where passkeys cannot work: the iOS app, and a web page not served over HTTPS (ADR 0004). */
  passkeys: null | {
    list(): Promise<{ id: string; name: string }[]>
    add(name: string): Outcome
    remove(id: string): Outcome
  }
  startTotp(password: string): Promise<{ key: string; uri: string; backupCodes: string[] } | { problem: string }>
  confirmTotp(code: string): Outcome
  stopTotp(password: string): Outcome
  resetLink(email: string): Promise<{ link: string } | { problem: string }>
  signOut(): Promise<void>
}

interface Props {
  safety: Safety
  /** Whether the Member has authenticator codes (TOTP) on. */
  totpOn: boolean
  /** Called when this device no longer has a session. */
  onSignedOut: () => void
}

/** Manage → Devices and sign-in (HH-8, HH-10, HH-12). */
export function DevicesAndSignIn({ safety, totpOn, onSignedOut }: Props) {
  return (
    <ScrollView>
      <Screen title="Devices and sign-in">
        <Devices safety={safety} />
        <Passkeys passkeys={safety.passkeys} />
        <Totp safety={safety} startsOn={totpOn} />
        <ResetLink safety={safety} />
        <Button label="Sign out" onPress={() => void safety.signOut().then(onSignedOut, onSignedOut)} />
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
  const [problem, setProblem] = useState<string | null>(null)
  const load = () => safety.devices().then(setDevices, () => setProblem('Your devices could not be loaded.'))
  useEffect(() => void load(), [])

  const revoke = async (id: string) => {
    const failed = await safety.revokeDevice(id)
    setProblem(failed)
    if (!failed) await load()
  }

  return (
    <Section title="Devices">
      <Body>Every device signed in as you. Sign out any you do not know or no longer use.</Body>
      {devices?.map((device) => (
        <View key={device.id} role="group" aria-label={device.name} style={{ gap: 4 }}>
          <Text style={{ fontSize: size(1), fontWeight: 'bold' }}>{device.name}</Text>
          <Body>
            Signed in {day(device.signedInAt)}, last used {day(device.lastSeenAt)}
          </Body>
          {device.current ? <Body>This device</Body> : <Button label={`Sign out ${device.name}`} onPress={() => void revoke(device.id)} />}
        </View>
      ))}
      <Problem>{problem}</Problem>
    </Section>
  )
}

function Passkeys({ passkeys }: { passkeys: Safety['passkeys'] }) {
  const [list, setList] = useState<{ id: string; name: string }[]>([])
  const [name, setName] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const load = () => passkeys?.list().then(setList, () => setProblem('Your passkeys could not be loaded.'))
  useEffect(() => void load(), [])

  if (!passkeys) {
    return (
      <Section title="Passkeys">
        <Body>A passkey is added in the web app, opened at your server's address over HTTPS. Your password always works.</Body>
      </Section>
    )
  }
  const change = async (doing: Promise<string | null>) => {
    setProblem(await doing)
    setName('')
    await load()
  }
  return (
    <Section title="Passkeys">
      <Body>Sign in with your fingerprint, face or device PIN. Your password always works too.</Body>
      {list.map((passkey) => (
        <View key={passkey.id} style={{ gap: 4 }}>
          <Body>{passkey.name}</Body>
          <Button label={`Remove the passkey ${passkey.name}`} onPress={() => void change(passkeys.remove(passkey.id))} />
        </View>
      ))}
      <Field label="Name for the new passkey" value={name} onChangeText={setName} />
      <Button label="Add a passkey" onPress={() => void change(passkeys.add(name.trim()))} />
      <Problem>{problem}</Problem>
    </Section>
  )
}

function Totp({ safety, startsOn }: { safety: Safety; startsOn: boolean }) {
  const [on, setOn] = useState(startsOn)
  const [setup, setSetup] = useState<{ key: string; uri: string; backupCodes: string[] }>()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  const start = async () => {
    const started = await safety.startTotp(password)
    setPassword('')
    if ('problem' in started) return setProblem(started.problem)
    setProblem(null)
    setSetup(started)
  }
  const confirm = async () => {
    const failed = await safety.confirmTotp(code.trim())
    setProblem(failed)
    if (failed) return
    setSetup(undefined)
    setCode('')
    setOn(true)
  }
  const stop = async () => {
    const failed = await safety.stopTotp(password)
    setPassword('')
    setProblem(failed)
    if (!failed) setOn(false)
  }

  return (
    <Section title="Authenticator codes">
      <Body>Status: {on ? 'On' : 'Off'}</Body>
      {setup ? (
        <>
          <Body>Add this key to your authenticator app, then type the code the app shows.</Body>
          <Copyable label="Setup key">{setup.key}</Copyable>
          <Button label="Open my authenticator app" onPress={() => void Linking.openURL(setup.uri)} />
          <Body>Backup codes. Each works once if you lose the app. Keep them somewhere safe: they are not shown again.</Body>
          <Copyable label="Backup codes">{setup.backupCodes.join('\n')}</Copyable>
          <Field label="Six-digit code from the app" value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" />
          <Button label="Confirm the code" onPress={() => void confirm()} disabled={!code} />
        </>
      ) : on ? (
        <>
          <Field label="Your password, to turn authenticator codes off" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" />
          <Button label="Turn off authenticator codes" onPress={() => void stop()} disabled={!password} />
        </>
      ) : (
        <>
          <Body>After your password, signing in will also ask for a code from an authenticator app.</Body>
          <Field label="Your password, to turn authenticator codes on" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" />
          <Button label="Turn on authenticator codes" onPress={() => void start()} disabled={!password} />
        </>
      )}
      <Problem>{problem}</Problem>
    </Section>
  )
}

function ResetLink({ safety }: { safety: Safety }) {
  const [email, setEmail] = useState('')
  const [link, setLink] = useState<string>()
  const [problem, setProblem] = useState<string | null>(null)

  const create = async () => {
    const made = await safety.resetLink(email.trim())
    setLink('link' in made ? made.link : undefined)
    setProblem('problem' in made ? made.problem : null)
  }
  return (
    <Section title="A Member forgot their password">
      <Body>Create a link and send it to them yourself. Whoever opens it chooses that Member's new password, so send it only to them.</Body>
      <Field label="Email of the Member who forgot their password" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
      <Button label="Create a reset link" onPress={() => void create()} disabled={!email} />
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

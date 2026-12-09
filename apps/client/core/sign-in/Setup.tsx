import { useState } from 'react'
import { Button, Field, Problem, Screen } from '../ui'

export interface SetupFields {
  almirahName: string
  homeCurrency: string
  name: string
  email: string
  password: string
}

/** First run inside the app, after scanning the setup QR code (HH-6). The web does this on the server's own /setup page. */
export function Setup({ onSetUp }: { onSetUp: (fields: SetupFields) => Promise<string | null> }) {
  const [fields, setFields] = useState<SetupFields>({ almirahName: '', homeCurrency: 'INR', name: '', email: '', password: '' })
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (key: keyof SetupFields) => (value: string) => setFields((f) => ({ ...f, [key]: value }))

  const submit = async () => {
    setBusy(true)
    setProblem(await onSetUp(fields))
    setBusy(false)
  }

  return (
    <Screen title="Set up Almirah">
      <Field label="Name of your Almirah" value={fields.almirahName} onChangeText={set('almirahName')} />
      <Field label="Home currency" value={fields.homeCurrency} onChangeText={set('homeCurrency')} autoCapitalize="characters" maxLength={3} />
      <Field label="Your name" value={fields.name} onChangeText={set('name')} autoComplete="name" />
      <Field label="Your email, to sign in with" value={fields.email} onChangeText={set('email')} autoCapitalize="none" autoComplete="username" keyboardType="email-address" />
      <Field label="Password, at least 12 characters" value={fields.password} onChangeText={set('password')} secureTextEntry autoComplete="new-password" />
      <Problem>{problem}</Problem>
      <Button label={busy ? 'Creating…' : 'Create the Almirah'} onPress={submit} disabled={busy} />
    </Screen>
  )
}

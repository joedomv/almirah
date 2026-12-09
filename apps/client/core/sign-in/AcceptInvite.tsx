import { useState } from 'react'
import { Body, Button, Field, Problem, Screen, useSubmit } from '../ui'

export interface InviteFields {
  name: string
  email: string
  password: string
}

/** Joining an Almirah from an invite (HH-15). `onAccept` resolves to null when it worked, or to what went wrong. */
export function AcceptInvite({ onAccept }: { onAccept: (fields: InviteFields) => Promise<string | null> }) {
  const [fields, setFields] = useState<InviteFields>({ name: '', email: '', password: '' })
  const set = (key: keyof InviteFields) => (value: string) => setFields((f) => ({ ...f, [key]: value }))

  const { busy, problem, submit } = useSubmit()

  return (
    <Screen title="Join an Almirah">
      <Body>You have been invited. Choose the email and password you will sign in with.</Body>
      <Field label="Your name" value={fields.name} onChangeText={set('name')} autoComplete="name" />
      <Field label="Your email, to sign in with" value={fields.email} onChangeText={set('email')} autoCapitalize="none" autoComplete="username" keyboardType="email-address" />
      <Field label="Password, at least 12 characters" value={fields.password} onChangeText={set('password')} secureTextEntry autoComplete="new-password" />
      <Problem>{problem}</Problem>
      <Button label={busy ? 'Joining…' : 'Join'} onPress={() => void submit(() => onAccept({ ...fields, name: fields.name.trim(), email: fields.email.trim() }))} disabled={busy} />
    </Screen>
  )
}

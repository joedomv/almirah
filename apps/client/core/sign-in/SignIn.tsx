import { useState } from 'react'
import { Button, Field, Problem, Screen } from '../ui'

/** `onSignIn` resolves to null when it worked, or to what went wrong. */
export function SignIn({ onSignIn }: { onSignIn: (email: string, password: string) => Promise<string | null> }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    setBusy(true)
    setProblem(await onSignIn(email.trim(), password))
    setBusy(false)
  }

  return (
    <Screen title="Sign in to Almirah">
      <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="username" keyboardType="email-address" />
      <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" onSubmitEditing={submit} />
      <Problem>{problem}</Problem>
      <Button label={busy ? 'Signing in…' : 'Sign in'} onPress={submit} disabled={busy || !email || !password} />
    </Screen>
  )
}

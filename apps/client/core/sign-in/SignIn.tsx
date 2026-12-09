import { useState } from 'react'
import { Button, Field, Problem, Screen } from '../ui'

/** Null when it worked, or what went wrong, in words. */
type Outcome = Promise<string | null>

interface Props {
  /** May also resolve to `{ needsCode: true }`: the password was right, and the Member has authenticator codes on (HH-8). */
  onSignIn: (email: string, password: string) => Promise<string | null | { needsCode: true }>
  onCode: (code: string) => Outcome
  /** Left out where passkeys cannot work (ADR 0004). */
  onPasskey?: () => Outcome
}

export function SignIn({ onSignIn, onCode, onPasskey }: Props) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [needsCode, setNeedsCode] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const doing = async (work: () => Outcome) => {
    setBusy(true)
    setProblem(await work())
    setBusy(false)
  }
  const submit = () =>
    doing(async () => {
      if (needsCode) return onCode(code.trim())
      const result = await onSignIn(email.trim(), password)
      if (result === null || typeof result === 'string') return result
      setNeedsCode(true)
      return null
    })

  return (
    <Screen title="Sign in to Almirah">
      {needsCode ? (
        <Field
          label="Code from your authenticator app, or a backup code"
          value={code}
          onChangeText={setCode}
          autoCapitalize="none"
          autoComplete="one-time-code"
          onSubmitEditing={submit}
        />
      ) : (
        <>
          <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="username" keyboardType="email-address" />
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" onSubmitEditing={submit} />
        </>
      )}
      <Problem>{problem}</Problem>
      <Button label={busy ? 'Signing in…' : 'Sign in'} onPress={submit} disabled={busy || (needsCode ? !code : !email || !password)} />
      {onPasskey && !needsCode && <Button label="Sign in with a passkey" onPress={() => void doing(onPasskey)} disabled={busy} />}
    </Screen>
  )
}

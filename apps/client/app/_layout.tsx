import { Slot } from 'expo-router'
import { useEffect, useState } from 'react'
import { useWindowDimensions, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { loadServer, me, setUp, signIn, signInWithCode, signInWithPasskey, useServer, type Me } from '../core/api'
import { Bar } from '../core/shell/Bar'
import { SessionProvider } from '../core/shell/session'
import { Connect } from '../core/sign-in/Connect'
import { Setup } from '../core/sign-in/Setup'
import { SignIn } from '../core/sign-in/SignIn'
import { Body, Button, Screen } from '../core/ui'

type State =
  | { at: 'loading' | 'connect' | 'signIn' | 'unreachable' }
  | { at: 'setup'; token: string }
  | { at: 'home'; me: Me }

export default function Root() {
  const [state, setState] = useState<State>({ at: 'loading' })
  const wide = useWindowDimensions().width >= 768

  // Works out where this device stands: no server yet, not signed in, or signed in.
  const refresh = async (): Promise<void> => {
    try {
      if (!(await loadServer())) return setState({ at: 'connect' })
      const signedIn = await me()
      setState(signedIn ? { at: 'home', me: signedIn } : { at: 'signIn' })
    } catch {
      setState({ at: 'unreachable' })
    }
  }
  useEffect(() => void refresh(), [])

  const passkey = signInWithPasskey
  const then = async <T,>(problem: T) => {
    if (!problem) await refresh()
    return problem
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, flexDirection: wide ? 'row' : 'column-reverse' }}>
        {state.at === 'loading' && <Screen title="Almirah" />}
        {state.at === 'unreachable' && (
          <Screen title="Almirah">
            <Body>The server cannot be reached.</Body>
            <Button label="Try again" onPress={refresh} />
          </Screen>
        )}
        {state.at === 'connect' && (
          <Connect
            onConnect={(link) => {
              useServer(link)
              if (link.setupToken) setState({ at: 'setup', token: link.setupToken })
              else void refresh()
            }}
          />
        )}
        {state.at === 'setup' && <Setup onSetUp={async (fields) => then(await setUp(state.token, fields))} />}
        {state.at === 'signIn' && (
          <SignIn
            onSignIn={async (email, password) => then(await signIn(email, password))}
            onCode={async (code) => then(await signInWithCode(code))}
            onPasskey={passkey && (async () => then(await passkey()))}
          />
        )}
        {state.at === 'home' && (
          <SessionProvider value={{ me: state.me, refresh: () => void refresh() }}>
            <Bar wide={wide} />
            <View style={{ flex: 1 }}>
              <Slot />
            </View>
          </SessionProvider>
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  )
}

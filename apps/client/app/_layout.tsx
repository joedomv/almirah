import { Slot } from 'expo-router'
import { useEffect, useState } from 'react'
import { useWindowDimensions, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { acceptInvite, changesServer, chooseServer, leaveInvite, leaveServer, loadServer, me, openedInvite, setUp, signIn, signInWithCode, signInWithPasskey, type Me } from '../core/api'
import { Bar } from '../core/shell/Bar'
import { SessionProvider } from '../core/shell/session'
import { AcceptInvite } from '../core/sign-in/AcceptInvite'
import { Connect } from '../core/sign-in/Connect'
import { Setup } from '../core/sign-in/Setup'
import { SignIn } from '../core/sign-in/SignIn'
import { Unreachable } from '../core/sign-in/Unreachable'
import { Screen } from '../core/ui'

type State =
  | { at: 'loading' | 'connect' | 'signIn' | 'unreachable' }
  | { at: 'setup' | 'invite'; token: string }
  | { at: 'home'; me: Me }

export default function Root() {
  const [state, setState] = useState<State>({ at: 'loading' })
  const wide = useWindowDimensions().width >= 768

  // Works out where this device stands: no server yet, not signed in, or signed in.
  const refresh = async (): Promise<void> => {
    try {
      if (!(await loadServer())) return setState({ at: 'connect' })
      // An invite link opened in the browser goes to the join screen, until it has been used here (HH-15).
      const invite = openedInvite()
      if (invite) return setState({ at: 'invite', token: invite })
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
          <Unreachable
            onRetry={() => void refresh()}
            onChangeServer={
              changesServer
                ? () => {
                    leaveServer()
                    setState({ at: 'connect' })
                  }
                : undefined
            }
          />
        )}
        {state.at === 'connect' && (
          <Connect
            onConnect={async (link) => {
              await chooseServer(link)
              if (link.pairingToken) setState({ at: 'setup', token: link.pairingToken })
              else if (link.inviteToken) setState({ at: 'invite', token: link.inviteToken })
              else await refresh()
            }}
          />
        )}
        {state.at === 'setup' && <Setup onSetUp={async (fields) => then(await setUp(state.token, fields))} />}
        {state.at === 'invite' && (
          <AcceptInvite
            onAccept={async (fields) => {
              const problem = await acceptInvite(state.token, fields)
              if (problem) return problem
              leaveInvite()
              return then(null)
            }}
          />
        )}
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

import { Slot } from 'expo-router'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { useWindowDimensions, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { acceptInvite, changesServer, contactsRegained, onOffline, chooseServer, leaveInvite, leaveServer, loadServer, me, openedInvite, setUp, signIn, signInWithCode, signInWithPasskey, type Me } from '../core/api'
import { BillReminders } from '../areas/finance/BillReminders'
import { Bar } from '../core/shell/Bar'
import { OfflineNotice } from '../core/shell/Offline'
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
  // Each time the server is reached again after the offline copy was shown, the screens load afresh (APP-19).
  const regained = useSyncExternalStore(onOffline, contactsRegained)

  // Works out where this device stands: no server yet, not signed in, or signed in. A server that does not answer is said.
  const refresh = (): void => {
    const where = async (): Promise<State> => {
      if (!(await loadServer())) return { at: 'connect' }
      // An invite link opened in the browser goes to the join screen, until it has been used here (HH-15).
      const invite = openedInvite()
      if (invite) return { at: 'invite', token: invite }
      const signedIn = await me()
      return signedIn ? { at: 'home', me: signedIn } : { at: 'signIn' }
    }
    where().then(setState, () => setState({ at: 'unreachable' }))
  }
  useEffect(refresh, [])

  const passkey = signInWithPasskey
  const then = <T,>(problem: T) => {
    if (!problem) refresh()
    return problem
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, flexDirection: wide ? 'row' : 'column-reverse' }}>
        {state.at === 'loading' && <Screen title="Almirah" />}
        {state.at === 'unreachable' && (
          <Unreachable
            onRetry={refresh}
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
              else refresh()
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
          <SessionProvider value={{ me: state.me, refresh }}>
            <Bar wide={wide} />
            {/* CAT-27: the phone reminds the Member of what is due, again on every move between sections. */}
            <BillReminders />
            <View key={regained} style={{ flex: 1 }}>
              {/* APP-19, APP-20: offline, how old the copy is and why nothing can be changed. */}
              <OfflineNotice onRetry={refresh} />
              <Slot />
            </View>
          </SessionProvider>
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  )
}

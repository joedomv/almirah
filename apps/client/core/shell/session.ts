import { createContext, useContext } from 'react'
import type { Me } from '../api'

const Session = createContext<{ me: Me; refresh: () => void } | null>(null)
export const SessionProvider = Session.Provider

function useSession() {
  const session = useContext(Session)
  if (!session) throw new Error('The session was read outside a signed-in screen')
  return session
}

/** The signed-in Member and their Almirah. Only screens behind sign-in may call it. */
export const useMe = (): Me => useSession().me

/** Asks the server again who is signed in on this device: call it after signing out. */
export const useRefresh = (): (() => void) => useSession().refresh

/** Whether this is a signed-in screen: only there is anything locked while offline (APP-20). */
export const useSignedIn = (): boolean => useContext(Session) !== null

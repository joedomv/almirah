import { createContext, useContext } from 'react'
import type { Me } from '../api'

const Session = createContext<Me | null>(null)
export const SessionProvider = Session.Provider

/** The signed-in Member and their Almirah. Only screens behind sign-in may call it. */
export function useMe(): Me {
  const me = useContext(Session)
  if (!me) throw new Error('useMe was called outside a signed-in screen')
  return me
}

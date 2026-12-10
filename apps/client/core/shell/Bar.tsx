import { Link, usePathname } from 'expo-router'
import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api } from '../api'
import { size, useNewest } from '../ui'

// APP-5: four fixed items. No Area adds one (APP-6).
const items = [
  { href: '/', label: 'Home', icon: '⌂' },
  { href: '/ask', label: 'Ask', icon: '?' },
  { href: '/notifications', label: 'Notifications', icon: '◔' },
  { href: '/manage', label: 'Manage', icon: '☰' },
] as const

/** The bottom bar, or the sidebar on a wide screen. */
export function Bar({ wide }: { wide: boolean }) {
  const pathname = usePathname()
  const waiting = useWaiting(pathname)
  return (
    <View
      role="navigation"
      accessibilityLabel="Sections"
      style={wide ? { width: 220, padding: 16, gap: 8, borderRightWidth: 1 } : { flexDirection: 'row', borderTopWidth: 1 }}
    >
      {items.map(({ href, label, icon }) => {
        const selected = href === '/' ? pathname === '/' : pathname.startsWith(href)
        // APP-13: the count of Review items waiting, in words for a screen reader and as a number on the screen.
        const badge = href === '/notifications' && waiting ? waiting : 0
        return (
          <Link key={href} href={href} accessibilityLabel={badge ? `${label}, ${badge} waiting` : label} accessibilityState={{ selected }} aria-current={selected ? 'page' : undefined} style={{ flex: wide ? undefined : 1, padding: 10 }}>
            {/* The current section is bold and underlined, so colour is never its only sign (APP-23). */}
            <Text style={{ fontSize: size(wide ? 1 : 0.8), textAlign: wide ? 'left' : 'center', fontWeight: selected ? 'bold' : 'normal', textDecorationLine: selected ? 'underline' : 'none' }}>
              <Text aria-hidden>{icon}{wide ? '  ' : '\n'}</Text>
              {label}
              {badge > 0 && <Text style={{ fontWeight: 'bold' }}> ({badge})</Text>}
            </Text>
          </Link>
        )
      })}
    </View>
  )
}

/**
 * How many Review items wait for the Member (APP-13), asked again on every move between sections.
 * shortcut: a decision made on Notifications shows in the count at the next move; a shared count would update it at once.
 */
function useWaiting(pathname: string) {
  const [waiting, setWaiting] = useState(0)
  const newest = useNewest()
  useEffect(() => {
    const answer = api()
      .api.review.$get()
      .then(async (res) => (res.ok ? (await res.json()).items.length : 0))
    newest(answer, setWaiting, () => setWaiting(0))
  }, [pathname, newest])
  return waiting
}

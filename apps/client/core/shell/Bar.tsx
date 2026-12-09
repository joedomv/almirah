import { Link, usePathname } from 'expo-router'
import { Text, View } from 'react-native'
import { size } from '../ui'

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
  return (
    <View
      role="navigation"
      accessibilityLabel="Sections"
      style={wide ? { width: 220, padding: 16, gap: 8, borderRightWidth: 1 } : { flexDirection: 'row', borderTopWidth: 1 }}
    >
      {items.map(({ href, label, icon }) => {
        const selected = href === '/' ? pathname === '/' : pathname.startsWith(href)
        return (
          <Link key={href} href={href} accessibilityLabel={label} accessibilityState={{ selected }} aria-current={selected ? 'page' : undefined} style={{ flex: wide ? undefined : 1, padding: 10 }}>
            {/* The current section is bold and underlined, so colour is never its only sign (APP-23). */}
            <Text style={{ fontSize: size(wide ? 1 : 0.8), textAlign: wide ? 'left' : 'center', fontWeight: selected ? 'bold' : 'normal', textDecorationLine: selected ? 'underline' : 'none' }}>
              <Text aria-hidden>{icon}{wide ? '  ' : '\n'}</Text>
              {label}
            </Text>
          </Link>
        )
      })}
    </View>
  )
}

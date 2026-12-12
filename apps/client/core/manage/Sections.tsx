import { Link, Redirect } from 'expo-router'
import type { ReactNode } from 'react'
import type { Me } from '../api'
import { useMe } from '../shell/session'
import { Body } from '../ui'

// APP-15. An Areas section joins this list with a second Area: v1 has nothing there to manage.
const sections = [
  // APP-25: where a dismissed "Get started" card is reopened. Every Member has one.
  { href: '/manage/get-started', label: 'Get started', limited: true },
  { href: '/manage/people', label: 'People', limited: false },
  { href: '/manage/accounts', label: 'Accounts', limited: true },
  // A Limited Member connects their own Gmail here; the guide and the Tracked senders are a Full Member's.
  { href: '/manage/sources', label: 'Sources', limited: true },
  { href: '/manage/documents', label: 'Documents', limited: true },
  { href: '/manage/devices', label: 'Devices and sign-in', limited: true },
  { href: '/manage/categories', label: 'Categories', limited: false },
  { href: '/manage/ai-models', label: 'AI models', limited: false },
  { href: '/manage/backups', label: 'Backups', limited: false },
  { href: '/manage/status', label: 'Status', limited: false },
] as const

/** Manage's list of sections: a Limited Member sees only those they can use (APP-15), and who their Guardians are (HH-19). */
export function Sections({ member }: { member: Me['member'] }) {
  const full = member.role === 'full'
  return (
    <>
      {!full && <Body>{member.guardians.length ? `Your Guardians: ${member.guardians.join(', ')}.` : 'You have no Guardians.'}</Body>}
      {sections
        .filter((section) => full || section.limited)
        .map((section) => (
          <Link key={section.href} href={section.href} accessibilityLabel={section.label}>
            <Body>{section.label}</Body>
          </Link>
        ))}
    </>
  )
}

/** A screen only a Full Member can use (APP-15): opened by anyone else, by a link or after lowering their role, it goes back to Manage. */
export function FullOnly({ children }: { children: ReactNode }) {
  return useMe().member.role === 'full' ? <>{children}</> : <Redirect href="/manage" />
}

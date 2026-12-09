import { useEffect, useState } from 'react'
import { Image, Text, View } from 'react-native'
import { api, serverAddress } from '../api'
import { Body, Button, Problem, Screen, size } from '../ui'

interface Person {
  id: string
  name: string
  email: string | null
  role: string | null
}
interface Invite {
  id: string
  expiresAt: string
}
interface NewInvite extends Invite {
  link: string
  qr: string
}

const when = (iso: string) => new Date(iso).toLocaleString()

/**
 * Manage → People: the Members, and the invites that can still be used (HH-14, HH-16).
 * shortcut: no role choice, Dependents or Guardians yet; they arrive with #38.
 */
export function People() {
  const [people, setPeople] = useState<Person[]>()
  const [invites, setInvites] = useState<Invite[]>()
  const [made, setMade] = useState<NewInvite | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = async () => {
    const [p, i] = await Promise.all([api().api.people.$get(), api().api.invites.$get()])
    if (!p.ok || !i.ok) throw new Error()
    setPeople((await p.json()).people)
    setInvites((await i.json()).invites)
  }
  useEffect(() => {
    load().catch(() => setProblem('The People of this Almirah could not be loaded.'))
  }, [])

  // Runs one change, then reloads the lists. A failure is said in words.
  const change = async (what: string, run: () => Promise<boolean>) => {
    setBusy(true)
    setProblem(null)
    try {
      if (!(await run())) throw new Error()
      await load()
    } catch {
      setProblem(what)
    }
    setBusy(false)
  }

  const invite = () =>
    change('The invite could not be made. Try again.', async () => {
      const res = await api().api.invites.$post({ json: { server: serverAddress() } })
      if (res.status !== 201) return false
      setMade(await res.json())
      return true
    })

  const cancel = (id: string) =>
    change('The invite could not be cancelled. Try again.', async () => {
      const res = await api().api.invites[':id'].$delete({ param: { id } })
      if (made?.id === id) setMade(null)
      return res.ok
    })

  return (
    <Screen title="People">
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        Members
      </Text>
      <View role="list" aria-label="Members" style={{ gap: 8 }}>
        {people?.filter((person) => person.email).map((person) => (
          <View role="listitem" key={person.id}>
            <Body>
              {person.name}, {person.email}, {person.role === 'full' ? 'Full Member' : 'Limited Member'}
            </Body>
          </View>
        ))}
      </View>

      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        Invites
      </Text>
      {made && (
        <View style={{ gap: 8 }}>
          <Body>Show this QR code to the person joining, or send them the link. It works once, until {when(made.expiresAt)}.</Body>
          {/* A QR code must stay dark on light to scan, whatever the theme. */}
          <Image
            source={{ uri: made.qr }}
            accessibilityLabel="Invite QR code. Scan it with the other device's camera or the Almirah app."
            style={{ width: 256, height: 256, backgroundColor: '#fff' }}
          />
          <Text accessibilityLabel="Invite link" selectable style={{ fontSize: size(1) }}>
            {made.link}
          </Text>
        </View>
      )}
      {invites?.length === 0 && <Body>No open invites.</Body>}
      <View role="list" aria-label="Open invites" style={{ gap: 8 }}>
        {invites?.map((invite) => (
          <View role="listitem" key={invite.id} style={{ gap: 4 }}>
            <Body>Not used yet. Expires {when(invite.expiresAt)}.</Body>
            <Button label={`Cancel the invite that expires ${when(invite.expiresAt)}`} onPress={() => void cancel(invite.id)} disabled={busy} />
          </View>
        ))}
      </View>
      <Problem>{problem}</Problem>
      <Button label="Invite a Member" onPress={() => void invite()} disabled={busy} />
    </Screen>
  )
}

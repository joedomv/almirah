import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Image, ScrollView, Text, View } from 'react-native'
import { api, refusal, serverAddress } from '../api'
import { Body, Button, Choice, Field, Problem, Screen, size, Toggle, useNewest, useSubmit } from '../ui'

interface Person {
  id: string
  name: string
  dateOfBirth: string | null
  relationship: string | null
  email: string | null
  role: string | null
  left: boolean
  guardians: string[]
}
interface Invite {
  id: string
  expiresAt: string
}
interface NewInvite extends Invite {
  link: string
  qr: string
}
type Role = 'full' | 'limited'

const when = (iso: string) => new Date(iso).toLocaleString()
const roles = [
  { value: 'full', label: 'Full Member' },
  { value: 'limited', label: 'Limited Member' },
] as const

function Heading({ children }: { children: ReactNode }) {
  return (
    <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
      {children}
    </Text>
  )
}

/** One switch for each Full Member: who is a Guardian (HH-18, HH-19). */
function GuardianToggles({ of, full, chosen, onChange, disabled }: { of: string; full: Person[]; chosen: string[]; onChange: (guardians: string[]) => void; disabled: boolean }) {
  return (
    <View role="group" aria-label={`Guardians of ${of}`}>
      {full.map((member) => (
        <Toggle
          key={member.id}
          label={`${member.name} is a Guardian of ${of}`}
          value={chosen.includes(member.id)}
          disabled={disabled}
          onChange={(on) => onChange(on ? [...chosen, member.id] : chosen.filter((id) => id !== member.id))}
        />
      ))}
    </View>
  )
}

/**
 * Manage → People: Members and their roles, Dependents, Guardians, and invites (HH-14 to HH-20, HH-31).
 * Only a Full Member opens it (APP-15). `me` is the signed-in Member's Person; `onLowered` is called once they have
 * made themselves a Limited Member, who can no longer use this screen.
 */
export function People({ me, onLowered = () => {} }: { me: string; onLowered?: () => void }) {
  const [people, setPeople] = useState<Person[]>()
  const [invites, setInvites] = useState<Invite[]>()
  const [made, setMade] = useState<NewInvite | null>(null)
  const [role, setRole] = useState<Role>('full')
  const [inviteFor, setInviteFor] = useState('someone new')
  const [inviteGuardians, setInviteGuardians] = useState<string[]>([])
  const [dependent, setDependent] = useState({ name: '', dateOfBirth: '', relationship: '', guardians: [me] })
  const { busy, problem, setProblem, submit } = useSubmit()

  const newest = useNewest()
  // Loads both lists. An older load that finishes last is dropped; the promise says when this one is done.
  const load = useCallback(async () => {
    const answer = Promise.all([api().api.people.$get(), api().api.invites.$get()]).then(async ([p, i]) => {
      if (!p.ok || !i.ok) throw new Error()
      return { people: (await p.json()).people, invites: (await i.json()).invites }
    })
    newest(
      answer,
      (lists) => {
        setPeople(lists.people)
        setInvites(lists.invites)
      },
      () => setProblem('The People of this Almirah could not be loaded.'),
    )
    await answer.catch(() => undefined)
  }, [newest, setProblem])
  useEffect(() => {
    load().catch(() => undefined)
  }, [load])

  // Runs one change, then reloads the lists. A failure is said in words: the server's, if it gave one.
  const change = (what: string, run: () => Promise<boolean | string>) =>
    submit(async () => {
      const done = await run().catch(() => false)
      if (done !== true) return typeof done === 'string' ? done : what
      await load()
      return null
    })
  const refusedOr = async (res: { ok: boolean; json(): Promise<unknown> }) => res.ok || (await refusal(res)) || false

  const members = people?.filter((person) => person.role !== null) ?? []
  const full = members.filter((person) => person.role === 'full' && !person.left)
  const dependents = people?.filter((person) => person.role === null) ?? []
  const nameOf = (id: string) => people?.find((person) => person.id === id)?.name ?? 'a former Member'
  const guardiansSaid = (person: Person) => (person.guardians.length ? `Guardians: ${person.guardians.map(nameOf).join(', ')}` : 'No Guardians')

  const invite = () =>
    change('The invite could not be made. Try again.', async () => {
      const personId = inviteFor === 'someone new' ? null : inviteFor
      const guardians = role === 'limited' ? inviteGuardians : []
      const res = await api().api.invites.$post({ json: { server: serverAddress(), role, guardians, personId } })
      if (res.status !== 201) return refusedOr(res)
      setMade(await res.json())
      return true
    })

  const cancel = (id: string) =>
    change('The invite could not be cancelled. Try again.', async () => {
      const res = await api().api.invites[':id'].$delete({ param: { id } })
      if (made?.id === id) setMade(null)
      return res.ok
    })

  const raise = (person: Person) =>
    change('The role could not be changed.', async () => refusedOr(await api().api.members[':id'].role.$patch({ param: { id: person.id }, json: { role: 'full' } })))

  // Lowering your own role ends your use of this screen: the app learns your new role instead of reloading it.
  const lowerMine = () =>
    submit(async () => {
      const done = await refusedOr(await api().api.members[':id'].role.$patch({ param: { id: me }, json: { role: 'limited' } })).catch(() => false)
      if (done !== true) return typeof done === 'string' ? done : 'The role could not be changed.'
      onLowered()
      return null
    })

  const setGuardians = (person: Person, guardians: string[]) =>
    change('The Guardians could not be changed.', async () => refusedOr(await api().api.people[':id'].guardians.$put({ param: { id: person.id }, json: { guardians } })))

  const addDependent = () =>
    change('The Dependent could not be added.', async () => {
      const { name, dateOfBirth, relationship, guardians } = dependent
      const res = await api().api.people.$post({ json: { name, dateOfBirth: dateOfBirth || null, relationship: relationship || null, guardians } })
      if (res.ok) setDependent({ name: '', dateOfBirth: '', relationship: '', guardians: [me] })
      return refusedOr(res)
    })

  return (
    <ScrollView>
      <Screen title="People">
        <Heading>Members</Heading>
        <View role="list" aria-label="Members" style={{ gap: 8 }}>
          {members.map((person) => (
            <View role="listitem" key={person.id}>
              <Body>
                {person.name}, {person.email}, {person.role === 'full' ? 'Full Member' : 'Limited Member'}
                {person.left ? ', has left' : ''}
              </Body>
            </View>
          ))}
        </View>
        {members
          .filter((person) => !person.left && (person.role === 'limited' || person.id === me))
          .map((person) =>
            person.role === 'limited' ? (
              <View key={person.id} style={{ gap: 4 }}>
                <Body>
                  {person.name}. {guardiansSaid(person)}.
                </Body>
                <GuardianToggles of={person.name} full={full} chosen={person.guardians} onChange={(guardians) => setGuardians(person, guardians)} disabled={busy} />
                <Button label={`Make ${person.name} a Full Member`} onPress={() => raise(person)} disabled={busy} />
              </View>
            ) : (
              <Button key={person.id} label="Make me a Limited Member" onPress={lowerMine} disabled={busy} />
            ),
          )}
  
        <Heading>Dependents</Heading>
        {dependents.length === 0 && <Body>No Dependents.</Body>}
        <View role="list" aria-label="Dependents" style={{ gap: 8 }}>
          {dependents.map((person) => (
            <View role="listitem" key={person.id} style={{ gap: 4 }}>
              <Body>
                {[person.name, person.relationship, person.dateOfBirth && `born ${person.dateOfBirth}`].filter(Boolean).join(', ')}. {guardiansSaid(person)}.
              </Body>
              <GuardianToggles of={person.name} full={full} chosen={person.guardians} onChange={(guardians) => setGuardians(person, guardians)} disabled={busy} />
            </View>
          ))}
        </View>
        <View role="group" aria-label="Add a Dependent" style={{ gap: 4 }}>
          <Field label="Dependent's name" value={dependent.name} onChangeText={(name) => setDependent((d) => ({ ...d, name }))} />
          <Field label="Date of birth, YYYY-MM-DD" value={dependent.dateOfBirth} onChangeText={(dateOfBirth) => setDependent((d) => ({ ...d, dateOfBirth }))} />
          <Field label="Relationship, such as daughter" value={dependent.relationship} onChangeText={(relationship) => setDependent((d) => ({ ...d, relationship }))} />
          <GuardianToggles of="the new Dependent" full={full} chosen={dependent.guardians} onChange={(guardians) => setDependent((d) => ({ ...d, guardians }))} disabled={busy} />
          <Button label="Add the Dependent" onPress={addDependent} disabled={busy || !dependent.name.trim()} />
        </View>
  
        <Heading>Invites</Heading>
        <Choice label="Joins as" options={roles} value={role} onChange={setRole} />
        {dependents.length > 0 && (
          <Choice
            label="Who the invite is for"
            options={[{ value: 'someone new', label: 'Someone new' }, ...dependents.map((person) => ({ value: person.id, label: `${person.name}, who keeps their records` }))]}
            value={inviteFor}
            onChange={setInviteFor}
          />
        )}
        {role === 'limited' && <GuardianToggles of="the person joining" full={full} chosen={inviteGuardians} onChange={setInviteGuardians} disabled={busy} />}
        <Button label="Invite a Member" onPress={invite} disabled={busy} />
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
              <Button label={`Cancel the invite that expires ${when(invite.expiresAt)}`} onPress={() => cancel(invite.id)} disabled={busy} />
            </View>
          ))}
        </View>
        <Problem>{problem}</Problem>
      </Screen>
    </ScrollView>
  )
}

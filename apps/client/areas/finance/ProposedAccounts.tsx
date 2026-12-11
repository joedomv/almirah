import { useCallback, useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api, refusal } from '../../core/api'
import { useMe } from '../../core/shell/session'
import { Body, Button, Choice, Field, PRIVATE_MEANS, Problem, size, Toggle, useNewest, useSubmit } from '../../core/ui'

interface Proposal {
  id: string
  name: string
  institution: string | null
  transactions: number
  /** APP-29: how many emails it was proposed from. */
  emails: number
  identifiers: { type: string; value: string }[]
}
type Person = { id: string; name: string }
type Account = { id: string; name: string }

// The Almirah as an Owner, and "a new Account", in the choices below.
const ALMIRAH = ''
const NEW = ''

/** TXN-3: an identifier in words. */
export const identifierText = ({ type, value }: { type: string; value: string }) =>
  ({ account: `account ending ${value}`, card: `card ending ${value}`, upi: `UPI ID ${value}`, tag: `tag ${value}` })[type] ?? value

/** Notifications: the Accounts proposed from this Member's own inbox, each to confirm or add to an Account they have (TXN-6 to TXN-8). */
export function ProposedAccounts() {
  const [proposed, setProposed] = useState<Proposal[]>()
  const [people, setPeople] = useState<Person[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useNewest()

  const load = useCallback(() => {
    const answers = Promise.all([api().api.finance.accounts.proposed.$get(), api().api.people.$get(), api().api.finance.accounts.$get()]).then(async ([p, people, a]) => {
      if (!p.ok || !people.ok || !a.ok) throw new Error()
      return { proposed: (await p.json()).proposed, people: (await people.json()).people, accounts: (await a.json()).accounts }
    })
    newest(
      answers,
      (loaded) => {
        setProposed(loaded.proposed)
        setPeople(loaded.people)
        setAccounts(loaded.accounts)
      },
      () => setProblem('The proposed Accounts could not be loaded.'),
    )
  }, [newest])
  useEffect(load, [load])

  return (
    <View style={{ gap: 16 }}>
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        Proposed Accounts
      </Text>
      {proposed?.length === 0 && <Body>Nothing is waiting for you.</Body>}
      {proposed?.map((proposal) => <Proposed key={proposal.id} proposal={proposal} people={people} accounts={accounts} onConfirmed={load} />)}
      <Problem>{problem}</Problem>
    </View>
  )
}

function Proposed({ proposal, people, accounts, onConfirmed }: { proposal: Proposal; people: Person[]; accounts: Account[]; onConfirmed: () => void }) {
  const { member, almirah } = useMe()
  // Kept as it was found, Private and the Member's own, unless they choose otherwise.
  const [form, setForm] = useState({ into: NEW, name: proposal.name, owner: member.personId, private: true })
  const set = (change: Partial<typeof form>) => setForm((was) => ({ ...was, ...change }))
  const { busy, problem, submit } = useSubmit()
  const where = proposal.identifiers.map(identifierText).join(', ')
  const count = proposal.transactions === 1 ? '1 Transaction' : `${proposal.transactions} Transactions`
  // TXN-25: one found only in a statement came from no alert email.
  const found = proposal.emails === 0 ? 'a statement' : `${proposal.emails === 1 ? '1 email' : `${proposal.emails} emails`} in your Gmail`

  const confirm = () =>
    submit(async () => {
      if (form.into === NEW && !form.name.trim()) return 'Give the Account a name.'
      const json = form.into === NEW ? { name: form.name.trim(), ownerId: form.owner || null, private: form.private } : { accountId: form.into }
      const res = await api().api.finance.accounts[':id'].confirm.$post({ param: { id: proposal.id }, json })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onConfirmed()
      return null
    })

  return (
    <View style={{ gap: 8, borderWidth: 1, borderRadius: 8, padding: 12 }}>
      <Body>
        {proposal.institution} {where}, found in {found}, with {count}. Only you can see it until you confirm it.
      </Body>
      {accounts.length > 0 && (
        <Choice
          label={`Which Account is ${proposal.name}?`}
          options={[{ value: NEW, label: 'A new Account' }, ...accounts.map((account) => ({ value: account.id, label: account.name }))]}
          value={form.into}
          onChange={(into) => set({ into })}
        />
      )}
      {form.into === NEW && (
        <>
          <Field label={`Name for ${proposal.name}`} value={form.name} onChangeText={(name) => set({ name })} />
          <Choice
            label={`Owner of ${proposal.name}`}
            // Only a Full Member can own a record for the Almirah (HH-21, HH-30).
            options={[...(member.role === 'full' ? [{ value: ALMIRAH, label: almirah.name }] : []), ...people.map((person) => ({ value: person.id, label: person.name }))]}
            value={form.owner}
            // Only an Account the Member owns can be Private (HH-22).
            onChange={(owner) => set({ owner, private: owner === member.personId && form.private })}
          />
          {form.owner === member.personId ? (
            <View style={{ gap: 4 }}>
              <Toggle label={`Keep ${proposal.name} Private`} value={form.private} onChange={(value) => set({ private: value })} />
              <Body>{PRIVATE_MEANS}</Body>
            </View>
          ) : (
            <Body>Only an Account you own can be Private.</Body>
          )}
        </>
      )}
      <Problem>{problem}</Problem>
      <Button label={`Confirm ${proposal.name}`} onPress={confirm} disabled={busy} />
    </View>
  )
}

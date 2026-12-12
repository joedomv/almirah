import { Link } from 'expo-router'
import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api, refusal } from '../../core/api'
import { useMe } from '../../core/shell/session'
import { AsVisibleToYou, Body, Button, Choice, Field, Lock, PRIVATE_MEANS, Problem, Screen, size, Toggle, useSubmit } from '../../core/ui'
import { money, toMinor } from './money'

// TXN-2, in the order a Member is likeliest to want them.
const kinds = [
  { value: 'savings', label: 'Savings or current' },
  { value: 'credit_card', label: 'Credit card' },
  { value: 'deposit', label: 'Deposit (FD, RD)' },
  { value: 'loan', label: 'Loan' },
  { value: 'overdraft_loan', label: 'Overdraft loan' },
  { value: 'wallet', label: 'Wallet' },
  { value: 'investment', label: 'Investment' },
  { value: 'retirement', label: 'Retirement (EPF, PPF, NPS)' },
  { value: 'cash', label: 'Cash' },
  { value: 'other_asset', label: 'Other asset' },
] as const
type Kind = (typeof kinds)[number]['value']

interface Account {
  id: string
  name: string
  kind: Kind
  institution: string | null
  currency: string
  ownerId: string | null
  private: boolean
  inTotals: boolean
  balanceMinor: number | null
  /** HLD-26: the newest value INDmoney gave it, kept and shown even when a Member's own value wins (#59 review finding 8). */
  fromIndmoney?: { amountMinor: number; onDate: string } | null
  /** APP-32: the date its last alert email gave, and whether statement rows arrive without alerts. */
  lastAlertOn?: string | null
  alertsMissing?: boolean
}

// The Almirah as an Owner, in the Owner choice.
const ALMIRAH = ''
const blank = { name: '', kind: 'savings' as Kind, institution: '', owner: ALMIRAH, balance: '', private: false, inTotals: true }

/** Manage → Accounts: the Accounts this Viewer can see, and adding one by hand (TXN-5). */
export function Accounts() {
  const { member, almirah } = useMe()
  const [accounts, setAccounts] = useState<Account[]>()
  const [asVisibleToYou, setAsVisibleToYou] = useState(false)
  const [people, setPeople] = useState<{ id: string; name: string }[]>([])
  const [form, setForm] = useState({ ...blank, currency: almirah.homeCurrency, owner: member.role === 'full' ? ALMIRAH : member.personId })
  const { busy, problem, setProblem, submit } = useSubmit()
  const set = (change: Partial<typeof form>) => setForm((was) => ({ ...was, ...change }))

  const load = async () => {
    const [a, p] = await Promise.all([api().api.finance.accounts.$get(), api().api.people.$get()])
    if (!a.ok || !p.ok) throw new Error()
    const listed = await a.json()
    setAccounts(listed.accounts)
    setAsVisibleToYou(listed.asVisibleToYou)
    setPeople((await p.json()).people)
  }
  useEffect(() => {
    load().catch(() => setProblem('The Accounts could not be loaded.'))
  }, [setProblem])

  // Runs one change, then reloads the list. A refusal is said in the server's words.
  const change = (run: () => Promise<{ ok: boolean; json: () => Promise<unknown> }>, then?: () => void) =>
    submit(async () => {
      const res = await run()
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      then?.()
      await load()
      return null
    })

  const add = () => {
    const balanceMinor = form.balance.trim() ? toMinor(form.balance) : undefined
    if (!form.name.trim()) return setProblem('Give the Account a name.')
    if (balanceMinor === null) return setProblem('Write the balance as a number, such as 1250.50.')
    change(
      () =>
        api().api.finance.accounts.$post({
          json: {
            name: form.name.trim(),
            kind: form.kind,
            institution: form.institution.trim() || null,
            currency: form.currency.trim().toUpperCase(),
            ownerId: form.owner || null,
            private: form.private,
            inTotals: form.inTotals,
            balanceMinor,
          },
        }),
      () => setForm({ ...blank, currency: almirah.homeCurrency, owner: member.role === 'full' ? ALMIRAH : member.personId }),
    )
  }

  const ownerName = (id: string | null) => (id === null ? almirah.name : (people.find((person) => person.id === id)?.name ?? 'Someone'))
  const mine = form.owner === member.personId

  return (
    <Screen title="Accounts">
      {accounts?.length === 0 && <Body>No Accounts yet.</Body>}
      <View role="list" aria-label="Accounts" style={{ gap: 12 }}>
        {accounts?.map((account) => (
          <View key={account.id} style={{ gap: 4 }}>
            <View role="listitem">
              <Text style={{ fontSize: size(1) }}>
                {account.private && <Lock />}
                {account.name}. {kinds.find((kind) => kind.value === account.kind)?.label}
                {account.institution ? `, ${account.institution}` : ''}. Owner: {ownerName(account.ownerId)}.{' '}
                {account.balanceMinor === null ? 'No balance yet' : `Balance ${money(account.balanceMinor, account.currency)}`}
                {account.inTotals ? '' : '. Not in household totals'}
              </Text>
            </View>
            {account.fromIndmoney && <Body>{`From INDmoney on ${account.fromIndmoney.onDate}: ${money(account.fromIndmoney.amountMinor, account.currency)}.`}</Body>}
            <Body>{account.lastAlertOn ? `Last alert email: ${account.lastAlertOn}.` : 'No alert email yet.'}</Body>
            {account.alertsMissing && <Body>{`Warning: ${account.name} has statement rows but no alert email for 30 days. Its alerts may not be reaching this inbox.`}</Body>}
            <Link href={{ pathname: '/manage/account', params: { id: account.id } }} accessibilityLabel={`Transactions of ${account.name}`}>
              <Body>Transactions</Body>
            </Link>
            {/* HH-22: only its Owner marks an Account Private. */}
            {account.ownerId === member.personId && (
              <Button
                label={account.private ? `Stop keeping ${account.name} Private` : `Make ${account.name} Private`}
                disabled={busy}
                onPress={() => change(() => api().api.finance.accounts[':id'].$patch({ param: { id: account.id }, json: { private: !account.private } }))}
              />
            )}
            {/* APP-17: the control that sets Private says what Private means. */}
            {account.ownerId === member.personId && !account.private && <Body>{PRIVATE_MEANS}</Body>}
          </View>
        ))}
      </View>
      <AsVisibleToYou when={asVisibleToYou} />

      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        Add an Account
      </Text>
      <Field label="Name" value={form.name} onChangeText={(name) => set({ name })} />
      <Choice label="Kind" options={kinds} value={form.kind} onChange={(kind) => set({ kind })} />
      <Field label="Institution" value={form.institution} onChangeText={(institution) => set({ institution })} />
      <Field label="Currency" value={form.currency} onChangeText={(currency) => set({ currency })} autoCapitalize="characters" maxLength={3} />
      <Choice
        label="Owner"
        // Only a Full Member can own a record for the Almirah (HH-21, HH-30).
        options={[...(member.role === 'full' ? [{ value: ALMIRAH, label: almirah.name }] : []), ...people.map((person) => ({ value: person.id, label: person.name }))]}
        value={form.owner}
        // Private is the Owner's choice alone, so it does not follow the Account to another Owner.
        onChange={(owner) => set({ owner, private: false })}
      />
      <Field label="Balance" value={form.balance} onChangeText={(balance) => set({ balance })} inputMode="decimal" />
      <Toggle label="Include in household totals" value={form.inTotals} onChange={(inTotals) => set({ inTotals })} />
      {mine ? (
        <View style={{ gap: 4 }}>
          <Toggle label="Private" value={form.private} onChange={(value) => set({ private: value })} />
          <Body>{PRIVATE_MEANS}</Body>
        </View>
      ) : (
        <Body>Only an Account you own can be Private.</Body>
      )}
      <Problem>{problem}</Problem>
      <Button label="Add the Account" onPress={add} disabled={busy} />
    </Screen>
  )
}

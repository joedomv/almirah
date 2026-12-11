import { Link } from 'expo-router'
import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api, refusal } from '../../core/api'
import { Body, Button, Lock, Problem, Screen, size, useNewest, useSubmit } from '../../core/ui'
import { CategoryPicker, type Category } from './CategoryPicker'
import { money } from './money'
import { identifierText } from './ProposedAccounts'

interface Loaded {
  account: { name: string; private: boolean; currency: string; balanceMinor: number | null; identifiers: { type: string; value: string }[]; statementsAlways?: { id: string; says: string }[] } | undefined
  people: { id: string; name: string }[]
  transactions: { id: string; date: string; amountMinor: number; currency: string; direction: string; description: string | null; spenderId: string | null; status: string; captures: string[]; transfer: { id: string; otherId: string | null; toAccountId: string } | null; refundOf: string | null; payee: { name: string } | null; category: { id: string; name: string; suggested: boolean } | null }[]
  categories: Category[]
}

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** One Account: its identifiers and its Transactions, newest first (TXN-3, TXN-16). Every state is said in words (APP-23). */
/** `transaction`: the one an Ask answer linked to, marked in the list (review finding 14). */
export function Account({ id, transaction }: { id: string; transaction?: string }) {
  const [loaded, setLoaded] = useState<Loaded>()
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useNewest()
  // Bumped after a merge is undone, so the Transactions load again.
  const [version, setVersion] = useState(0)
  const { busy, problem: refused, submit } = useSubmit()

  useEffect(() => {
    // Another Account: the last one's details go at once, and its answer, should it come late, is dropped.
    setLoaded(undefined)
    setProblem(null)
    const answer = Promise.all([api().api.finance.accounts.$get(), api().api.people.$get(), api().api.finance.transactions.$get({ query: { accountId: id } }), api().api.finance.categories.$get()]).then(async ([a, p, t, c]) => {
      if (!a.ok || !p.ok || !t.ok) throw new Error()
      // Without the list, the Transactions still show; only changing a Category is not offered.
      return { account: (await a.json()).accounts.find((account) => account.id === id), people: (await p.json()).people, transactions: (await t.json()).transactions, categories: c.ok ? (await c.json()).categories : [] }
    })
    newest(answer, setLoaded, () => setProblem('The Account could not be loaded.'))
  }, [id, newest, version])

  const { account, people = [], transactions = [], categories = [] } = loaded ?? {}
  // The Transaction whose Category is being changed.
  const [changing, setChanging] = useState<string>()
  const spender = (personId: string | null) => people.find((person) => person.id === personId)?.name ?? 'someone'
  // TXN-15: the chosen alert leaves the Transaction for one of its own.
  const unmerge = (transactionId: string, captureId: string) =>
    submit(async () => {
      const res = await api().api.finance.transactions[':id'].unmerge.$post({ param: { id: transactionId }, json: { captureId } })
      if (!res.ok) return (await refusal(res)) ?? 'The merge could not be undone. Try again.'
      setVersion((was) => was + 1)
      return null
    })

  // TXN-20: the Member unlinks a Transfer; both sides count as they are again.
  const unlink = (transferId: string) =>
    submit(async () => {
      const res = await api().api.finance.transfers[':id'].$delete({ param: { id: transferId } })
      if (!res.ok) return (await refusal(res)) ?? 'The Transfer could not be unlinked. Try again.'
      setVersion((was) => was + 1)
      return null
    })

  // TXN-25: the Member turns off their own "always for this Account"; their next such statement waits for them again.
  const turnOff = (alwaysId: string) =>
    submit(async () => {
      const res = await api().api.finance.accounts[':id'].always[':alwaysId'].$delete({ param: { id, alwaysId } })
      if (!res.ok) return (await refusal(res)) ?? 'It could not be turned off. Try again.'
      setVersion((was) => was + 1)
      return null
    })

  // CAT-9: a Member's Category, perhaps always for its Payee.
  const categorise = async (transactionId: string, categoryId: string, always: boolean) => {
    const res = await api().api.finance.transactions[':id'].$patch({ param: { id: transactionId }, json: { categoryId, always } })
    if (!res.ok) return (await refusal(res)) ?? 'The Category could not be saved. Try again.'
    setChanging(undefined)
    setVersion((was) => was + 1)
    return null
  }

  return (
    <Screen title={account?.name ?? 'Account'}>
      {account && (
        <Body>
          {account.private && <Lock />}
          {account.balanceMinor === null ? 'No balance yet' : `Balance ${money(account.balanceMinor, account.currency)}`}
        </Body>
      )}
      {account?.identifiers.map((identifier) => <Body key={`${identifier.type} ${identifier.value}`}>{capitalised(identifierText(identifier))}</Body>)}
      {account?.statementsAlways?.map((said) => (
        <View key={said.id}>
          <Body>{said.says}</Body>
          <Button label="Turn this off" onPress={() => turnOff(said.id)} disabled={busy} />
        </View>
      ))}
      {account && (
        <Link href={{ pathname: '/ask', params: { table: 'account', id } }} accessibilityLabel={`Ask about ${account.name}`}>
          <Body>Ask about this Account</Body>
        </Link>
      )}
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        Transactions
      </Text>
      {loaded && transactions.length === 0 && <Body>No Transactions yet.</Body>}
      <View role="list" aria-label="Transactions" style={{ gap: 8 }}>
        {transactions.map((t) => (
          <View role="listitem" key={t.id} aria-current={t.id === transaction ? true : undefined}>
            {t.id === transaction && <Body>The Transaction Ask linked to.</Body>}
            <Body>
              {t.date}. {t.description ?? 'No description'}. {t.direction === 'debit' ? 'Paid' : 'Received'} {money(t.amountMinor, t.currency)}. Spender: {spender(t.spenderId)}.{' '}
              {t.status === 'provisional' ? 'Provisional, from an alert.' : 'Confirmed by a statement.'}
              {t.captures.length > 1 ? ` Merged from ${t.captures.length} alerts.` : ''}
              {t.transfer ? ` Transfer ${t.direction === 'debit' ? 'to' : 'from'} another of your Accounts, so not spending.` : ''}
              {t.refundOf ? ' Refund of an earlier payment, so it reduces spending.' : ''}
              {t.payee ? ` Payee: ${t.payee.name}.` : ''}
              {t.transfer ? '' : t.category ? ` Category: ${t.category.name}${t.category.suggested ? ', suggested' : ''}.` : ' No Category.'}
            </Body>
            {!t.transfer && categories.length > 0 && <Button label={`Change the Category of ${t.date}, ${money(t.amountMinor, t.currency)}`} onPress={() => setChanging(t.id)} disabled={busy} />}
            {changing === t.id && <CategoryPicker label={`Category of ${t.date}, ${money(t.amountMinor, t.currency)}`} categories={categories} current={t.category?.id ?? null} payee={t.payee?.name ?? null} save={(categoryId, always) => categorise(t.id, categoryId, always)} />}
            {t.transfer && <Button label={`Unlink the Transfer of ${t.date}, ${money(t.amountMinor, t.currency)}`} onPress={() => unlink(t.transfer!.id)} disabled={busy} />}
            <Link href={{ pathname: '/ask', params: { table: 'transaction', id: t.id } }} accessibilityLabel={`Ask about ${t.date}, ${money(t.amountMinor, t.currency)}`}>
              <Body>Ask about this</Body>
            </Link>
            {t.captures.slice(1).map((captureId, at) => (
              <Button key={captureId} label={`Undo merge: make alert ${at + 2} of ${t.date}, ${money(t.amountMinor, t.currency)}, its own Transaction`} onPress={() => unmerge(t.id, captureId)} disabled={busy} />
            ))}
          </View>
        ))}
      </View>
      <Problem>{refused}</Problem>
      <Problem>{problem}</Problem>
    </Screen>
  )
}

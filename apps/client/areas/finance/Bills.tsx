import { useCallback, useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api, refusal } from '../../core/api'
import { Body, Button, Choice, Field, Problem, Screen, size, useNewest, useSubmit } from '../../core/ui'
import { money, toMinor } from './money'
import { remindersChanged } from './reminders'

// Bills and their Cycles (CAT-16 to CAT-29): Finance → Bills, the Bills in Notifications, and the iOS app's reminders.

/** The Bills the Viewer sees, and the Almirah's today, which their statuses are worked out from (CAT-25). */
export const loadBills = (persons?: string) =>
  api()
    .api.finance.bills.$get({ query: persons === undefined ? {} : { persons } })
    .then(async (res) => {
      if (!res.ok) throw new Error()
      return res.json()
    })

type Bill = Awaited<ReturnType<typeof loadBills>>['bills'][number]
type Cycle = Bill['cycles'][number]

/** After a Bill or a Cycle changed: the phone's reminders are worked out again (review finding 12), and the screen reloads. */
const changed = (reload: () => void) => () => {
  remindersChanged()
  reload()
}

/** A Cycle's status in words: never colour alone (APP-23). */
const statusText: Record<Cycle['status'], string> = { upcoming: 'Upcoming', due: 'Due', paid: 'Paid', overdue: 'Overdue', skipped: 'Skipped' }
const scheduleText = (bill: Bill) => (bill.every === 'days' ? `every ${bill.everyDays} days` : { month: 'monthly', quarter: 'quarterly', year: 'yearly' }[bill.every] ?? bill.every)
/** The Cycles that need the Member now (CAT-25). */
const pressing = (bill: Bill) => bill.cycles.filter((cycle) => cycle.status === 'due' || cycle.status === 'overdue')

/** APP-9: how many Bills have a Cycle due or overdue (review finding 15), for Home's Finance card, in its scope (APP-8). */
export function useBillsDue(personId: string | undefined) {
  const [due, setDue] = useState<number>()
  const newest = useNewest()
  useEffect(() => {
    setDue(undefined)
    const count = loadBills(personId).then(({ bills }) => bills.filter((bill) => bill.status === 'confirmed' && pressing(bill).length > 0).length)
    newest(count, setDue, () => setDue(undefined))
  }, [personId, newest])
  return due
}

/** Notifications: Bill suggestions to confirm or dismiss (CAT-19), and Cycles that are due or overdue (CAT-25, CAT-28). */
export function BillNotices() {
  const [bills, setBills] = useState<Bill[]>()
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useNewest()
  const load = useCallback(() => newest(loadBills(), ({ bills }) => setBills(bills), () => setProblem('Bills could not be loaded.')), [newest])
  useEffect(load, [load])
  const done = changed(load)
  const suggested = bills?.filter((bill) => bill.status === 'suggested') ?? []
  const confirmed = bills?.filter((bill) => bill.status === 'confirmed' && pressing(bill).length > 0) ?? []
  return (
    <View style={{ gap: 16 }}>
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        Bills
      </Text>
      {bills && suggested.length === 0 && confirmed.length === 0 && <Body>No Bill needs you.</Body>}
      {suggested.map((bill) => (
        <Suggestion key={bill.id} bill={bill} onDone={done} />
      ))}
      {confirmed.flatMap((bill) => pressing(bill).map((cycle) => <CycleItem key={cycle.id} bill={bill} cycle={cycle} onDone={done} />))}
      <Problem>{problem}</Problem>
    </View>
  )
}

/** CAT-19: a suggested Bill, which a Member confirms, giving its due date when it has none, or dismisses for good. */
function Suggestion({ bill, onDone }: { bill: Bill; onDone: () => void }) {
  const [dueOn, setDueOn] = useState(bill.dueOn ?? '')
  const [amount, setAmount] = useState('')
  const { busy, problem, submit } = useSubmit()
  const confirm = () =>
    submit(async () => {
      const expectedMinor = amount.trim() ? toMinor(amount) : undefined
      if (expectedMinor === null) return 'Give the amount as a number, such as 1,250.50.'
      const json = { ...(dueOn.trim() && { dueOn: dueOn.trim() }), ...(expectedMinor !== undefined && { expectedMinor }) }
      const res = await api().api.finance.bills.suggestions[':id'].confirm.$post({ param: { id: bill.id }, json })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onDone()
      return null
    })
  const dismiss = () =>
    submit(async () => {
      const res = await api().api.finance.bills.suggestions[':id'].dismiss.$post({ param: { id: bill.id } })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onDone()
      return null
    })
  const amountSaid = bill.expectedMinor ? `${money(bill.expectedMinor, bill.currency)}, ` : ''
  return (
    <View style={{ gap: 8, borderWidth: 1, borderRadius: 8, padding: 12 }}>
      <Body>{`Suggested Bill: ${bill.name}, ${amountSaid}${scheduleText(bill)}${bill.dueOn ? `, next due ${bill.dueOn}` : ''}.`}</Body>
      <Field label={`First due date of ${bill.name}, such as 2026-12-20`} value={dueOn} onChangeText={setDueOn} />
      <Field label={`Expected amount of ${bill.name}${bill.expectedMinor ? ', if not that' : ''}`} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
      <Problem>{problem}</Problem>
      <Button label={`Confirm ${bill.name}`} onPress={confirm} disabled={busy} />
      <Button label={`Dismiss ${bill.name}`} onPress={dismiss} disabled={busy} />
    </View>
  )
}

/** CAT-26: a Cycle, with what a Member can do to one that is not settled: mark it paid, or skip it. */
function CycleItem({ bill, cycle, onDone }: { bill: Bill; cycle: Cycle; onDone: () => void }) {
  const { busy, problem, submit } = useSubmit()
  const settle = (status: 'paid' | 'skipped') =>
    submit(async () => {
      const res = await api().api.finance.cycles[':id'].$patch({ param: { id: cycle.id }, json: { status, transactionId: null } })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onDone()
      return null
    })
  const said = `${bill.name}: ${statusText[cycle.status]}. ${money(cycle.expectedMinor, bill.currency)}, due ${cycle.dueOn}.`
  const open = cycle.status !== 'paid' && cycle.status !== 'skipped'
  return (
    <View role="listitem" style={{ gap: 8 }}>
      <Body>{said}</Body>
      {open && (
        <>
          <Problem>{problem}</Problem>
          <Button label={`Mark ${bill.name} due ${cycle.dueOn} paid`} onPress={() => settle('paid')} disabled={busy} />
          <Button label={`Skip ${bill.name} due ${cycle.dueOn}`} onPress={() => settle('skipped')} disabled={busy} />
        </>
      )}
    </View>
  )
}

/** Finance → Bills: due and overdue first, then upcoming; each Bill with its past Cycles; and a Bill added by hand (CAT-21). */
export function Bills() {
  const [bills, setBills] = useState<Bill[]>()
  const [accounts, setAccounts] = useState<{ id: string; name: string }[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useNewest()
  const load = useCallback(() => {
    const answers = Promise.all([loadBills(), api().api.finance.accounts.$get()]).then(async ([b, a]) => {
      if (!a.ok) throw new Error()
      return { bills: b.bills, accounts: (await a.json()).accounts }
    })
    newest(
      answers,
      (loaded) => {
        setBills(loaded.bills.filter((bill) => bill.status === 'confirmed' || bill.status === 'paused'))
        setAccounts(loaded.accounts)
      },
      () => setProblem('Bills could not be loaded.'),
    )
  }, [newest])
  useEffect(load, [load])
  // Those with a Cycle due or overdue first, then by their next due date.
  const next = (bill: Bill) => bill.cycles.find((cycle) => cycle.status !== 'paid' && cycle.status !== 'skipped')?.dueOn ?? '9999'
  const sorted = [...(bills ?? [])].sort((a, b) => Number(pressing(b).length > 0) - Number(pressing(a).length > 0) || next(a).localeCompare(next(b)))
  return (
    <Screen title="Bills">
      {bills?.length === 0 && <Body>No Bills yet. Confirm a suggestion in Notifications, or add one below.</Body>}
      <View role="list" aria-label="Bills" style={{ gap: 16 }}>
        {sorted.map((bill) => (
          <BillItem key={bill.id} bill={bill} onDone={changed(load)} />
        ))}
      </View>
      <Problem>{problem}</Problem>
      {accounts.length > 0 && <NewBill accounts={accounts} onAdded={changed(load)} />}
    </Screen>
  )
}

function BillItem({ bill, onDone }: { bill: Bill; onDone: () => void }) {
  const { busy, problem, submit } = useSubmit()
  const change = (work: () => Promise<{ ok: boolean; json(): Promise<unknown> }>) =>
    submit(async () => {
      const res = await work()
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onDone()
      return null
    })
  const paused = bill.status === 'paused'
  const amount = bill.expectedMinor ? money(bill.expectedMinor, bill.currency) : 'amount not known yet'
  return (
    <View role="listitem" style={{ gap: 8, borderWidth: 1, borderRadius: 8, padding: 12 }}>
      <Text accessibilityRole="header" aria-level={3} style={{ fontSize: size(1.1), fontWeight: 'bold' }}>
        {bill.name}
      </Text>
      <Body>{`${amount}${bill.fixed ? ', fixed' : ''}, ${scheduleText(bill)}${paused ? '. Paused.' : '.'}`}</Body>
      <View role="list" aria-label={`Cycles of ${bill.name}`} style={{ gap: 8 }}>
        {[...bill.cycles].reverse().map((cycle) => (
          <CycleItem key={cycle.id} bill={bill} cycle={cycle} onDone={onDone} />
        ))}
      </View>
      <Problem>{problem}</Problem>
      <Button label={`${paused ? 'Resume' : 'Pause'} ${bill.name}`} onPress={() => change(() => api().api.finance.bills[':id'].$patch({ param: { id: bill.id }, json: { paused: !paused } }))} disabled={busy} />
      <Button label={`Delete ${bill.name}`} onPress={() => change(() => api().api.finance.bills[':id'].$delete({ param: { id: bill.id } }))} disabled={busy} />
    </View>
  )
}

const everyOptions = [
  { value: 'month', label: 'Monthly' },
  { value: 'quarter', label: 'Quarterly' },
  { value: 'year', label: 'Yearly' },
] as const

/** CAT-21: a Bill added by hand, paid from one of the Member's Accounts. */
function NewBill({ accounts, onAdded }: { accounts: { id: string; name: string }[]; onAdded: () => void }) {
  const [form, setForm] = useState({ accountId: accounts[0]!.id, name: '', amount: '', dueOn: '', every: 'month' as 'month' | 'quarter' | 'year', fixed: 'no' as 'yes' | 'no' })
  const set = (change: Partial<typeof form>) => setForm((was) => ({ ...was, ...change }))
  const { busy, problem, submit } = useSubmit()
  const add = () =>
    submit(async () => {
      const expectedMinor = toMinor(form.amount)
      if (!form.name.trim()) return 'Give the Bill a name.'
      if (expectedMinor === null || expectedMinor < 0) return 'Give the amount as a number, such as 1,250.50.'
      const json = { accountId: form.accountId, name: form.name.trim(), expectedMinor, dueOn: form.dueOn.trim(), every: form.every, fixed: form.fixed === 'yes' }
      const res = await api().api.finance.bills.$post({ json })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      set({ name: '', amount: '', dueOn: '' })
      onAdded()
      return null
    })
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        Add a Bill
      </Text>
      <Choice label="Paid from" options={accounts.map((account) => ({ value: account.id, label: account.name }))} value={form.accountId} onChange={(accountId) => set({ accountId })} />
      <Field label="Bill name" value={form.name} onChangeText={(name) => set({ name })} />
      <Field label="Expected amount" value={form.amount} onChangeText={(amount) => set({ amount })} keyboardType="decimal-pad" />
      <Field label="First due date, such as 2026-12-20" value={form.dueOn} onChangeText={(dueOn) => set({ dueOn })} />
      <Choice label="How often" options={everyOptions} value={form.every} onChange={(every) => set({ every })} />
      <Choice
        label="Is the amount always the same?"
        options={[
          { value: 'no', label: 'It varies' },
          { value: 'yes', label: 'Always the same' },
        ]}
        value={form.fixed}
        onChange={(fixed) => set({ fixed })}
      />
      <Problem>{problem}</Problem>
      <Button label="Add the Bill" onPress={add} disabled={busy} />
    </View>
  )
}

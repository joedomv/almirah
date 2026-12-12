import { Link } from 'expo-router'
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

/** APP-9: how many Bills have a Cycle due or overdue (review finding 15), for Home's Finance card, in its scope (APP-8), and whether a Bill is hidden from the Viewer (APP-10). */
export function useBillsDue(personId: string | undefined) {
  const [due, setDue] = useState<{ count: number; asVisibleToYou: boolean }>()
  const newest = useNewest()
  useEffect(() => {
    setDue(undefined)
    const count = loadBills(personId).then(({ bills, asVisibleToYou }) => ({ count: bills.filter((bill) => bill.status === 'confirmed' && pressing(bill).length > 0).length, asVisibleToYou }))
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

/** A payment on a Bill's Account, as linking a Cycle and choosing a Payee need it. */
interface Payment {
  id: string
  date: string
  amountMinor: number
  currency: string
  description: string | null
  payee: { id: string; name: string } | null
}

/** The Transactions of an Account, newest first, for its Bills' Payees and links (CAT-21, CAT-26). */
function usePayments(accountId: string) {
  const [payments, setPayments] = useState<Payment[]>([])
  const newest = useNewest()
  useEffect(() => {
    const answer = api()
      .api.finance.transactions.$get({ query: { accountId } })
      .then(async (res) => (res.ok ? (await res.json()).transactions : []))
    newest(answer, setPayments, () => setPayments([]))
  }, [accountId, newest])
  return payments
}

/** The Payees an Account's payments went to, once each: those on its side, the only ones its Bills may name. */
const payeesIn = (payments: readonly Payment[]) => [...new Map(payments.flatMap((p) => (p.payee ? [[p.payee.id, p.payee.name] as const] : []))).entries()].map(([value, label]) => ({ value, label }))

const DAY = 24 * 60 * 60_000
/** How far from its due date a payment is offered for a Cycle: as far as a notice may move one (CAT-23). */
const NEAR_DAYS = 15

/**
 * CAT-26: a Cycle, with what a Member can do: one not settled, mark it paid, link a payment near its due date (when
 * `payments` are given), or skip it; a paid or skipped one, open again.
 */
function CycleItem({ bill, cycle, onDone, payments }: { bill: Bill; cycle: Cycle; onDone: () => void; payments?: readonly Payment[] }) {
  const [paidBy, setPaidBy] = useState('')
  const { busy, problem, submit } = useSubmit()
  const settle = (status: 'paid' | 'skipped' | 'open', transactionId: string | null = null) =>
    submit(async () => {
      const res = await api().api.finance.cycles[':id'].$patch({ param: { id: cycle.id }, json: { status, transactionId } })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onDone()
      return null
    })
  const said = `${bill.name}: ${statusText[cycle.status]}. ${money(cycle.expectedMinor, bill.currency)}, due ${cycle.dueOn}.`
  const open = cycle.status !== 'paid' && cycle.status !== 'skipped'
  const named = `${bill.name} due ${cycle.dueOn}`
  const near = (payments ?? []).filter((p) => Math.abs(Date.parse(p.date) - Date.parse(cycle.dueOn)) <= NEAR_DAYS * DAY)
  return (
    <View role="listitem" style={{ gap: 8 }}>
      <Body>{said}</Body>
      <Problem>{problem}</Problem>
      {open ? (
        <>
          <Button label={`Mark ${named} paid`} onPress={() => settle('paid')} disabled={busy} />
          {near.length > 0 && (
            <>
              <Choice label={`Payment that paid ${named}`} options={near.map((p) => ({ value: p.id, label: `${p.date}. ${p.description ?? 'No description'}. ${money(p.amountMinor, p.currency)}` }))} value={paidBy} onChange={setPaidBy} />
              <Button label={`Link the payment to ${named}`} onPress={() => (paidBy ? settle('paid', paidBy) : undefined)} disabled={busy || !paidBy} />
            </>
          )}
          <Button label={`Skip ${named}`} onPress={() => settle('skipped')} disabled={busy} />
        </>
      ) : (
        payments && <Button label={`Reopen ${named}`} onPress={() => settle('open')} disabled={busy} />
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
  const payments = usePayments(bill.accountId)
  const [editing, setEditing] = useState(false)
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
      <Link href={{ pathname: '/ask', params: { table: 'bill', id: bill.id } }} accessibilityLabel={`Ask about ${bill.name}`}>
        <Body>Ask about this</Body>
      </Link>
      <View role="list" aria-label={`Cycles of ${bill.name}`} style={{ gap: 8 }}>
        {[...bill.cycles].reverse().map((cycle) => (
          <CycleItem key={cycle.id} bill={bill} cycle={cycle} onDone={onDone} payments={payments} />
        ))}
      </View>
      {editing ? (
        <EditBill bill={bill} payees={payeesIn(payments)} onSaved={() => {
          setEditing(false)
          onDone()
        }} />
      ) : (
        <Button label={`Edit ${bill.name}`} onPress={() => setEditing(true)} />
      )}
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
  { value: 'days', label: 'Every so many days' },
] as const
type Every = (typeof everyOptions)[number]['value']
const fixedOptions = [
  { value: 'no', label: 'It varies' },
  { value: 'yes', label: 'Always the same' },
] as const
// No Payee, among a Bill's Payees.
const NONE = ''

/** What a Bill's form holds, as typed. */
interface BillForm {
  name: string
  payeeId: string
  amount: string
  every: Every
  everyDays: string
  fixed: 'yes' | 'no'
}

/** The fields a Bill is added or edited with (CAT-16), each with its label; `label` gives each one's words. */
function BillFields({ form, set, payees, label }: { form: BillForm; set: (change: Partial<BillForm>) => void; payees: { value: string; label: string }[]; label: Record<keyof BillForm, string> }) {
  return (
    <>
      <Field label={label.name} value={form.name} onChangeText={(name) => set({ name })} />
      {payees.length > 0 && <Choice label={label.payeeId} options={[{ value: NONE, label: 'No Payee' }, ...payees]} value={form.payeeId} onChange={(payeeId) => set({ payeeId })} />}
      <Field label={label.amount} value={form.amount} onChangeText={(amount) => set({ amount })} keyboardType="decimal-pad" />
      <Choice label={label.every} options={everyOptions} value={form.every} onChange={(every) => set({ every })} />
      {form.every === 'days' && <Field label={label.everyDays} value={form.everyDays} onChangeText={(everyDays) => set({ everyDays })} keyboardType="number-pad" />}
      <Choice label={label.fixed} options={fixedOptions} value={form.fixed} onChange={(fixed) => set({ fixed })} />
    </>
  )
}

/** A Bill form's fields as the API takes them, or what is wrong. */
function checked(form: BillForm) {
  const expectedMinor = toMinor(form.amount)
  const everyDays = form.every === 'days' ? Number(form.everyDays) : null
  if (!form.name.trim()) return 'Give the Bill a name.'
  if (expectedMinor === null || expectedMinor < 0) return 'Give the amount as a number, such as 1,250.50.'
  if (everyDays !== null && !(Number.isSafeInteger(everyDays) && everyDays > 0)) return 'Give the days between as a whole number, such as 14.'
  return { name: form.name.trim(), expectedMinor, every: form.every, everyDays, fixed: form.fixed === 'yes' }
}

/** CAT-21, CAT-29: a Bill's name, Payee, amount, whether it is fixed, its interval, and for an Overdraft loan's interest its yearly rate. */
function EditBill({ bill, payees, onSaved }: { bill: Bill; payees: { value: string; label: string }[]; onSaved: () => void }) {
  const [form, setForm] = useState<BillForm>({ name: bill.name, payeeId: bill.payeeId ?? NONE, amount: (bill.expectedMinor / 100).toFixed(2), every: bill.every, everyDays: String(bill.everyDays ?? ''), fixed: bill.fixed ? 'yes' : 'no' })
  const [rate, setRate] = useState(bill.rateBp === null ? '' : (bill.rateBp / 100).toFixed(2))
  const set = (change: Partial<BillForm>) => setForm((was) => ({ ...was, ...change }))
  const { busy, problem, submit } = useSubmit()
  const interest = bill.kind === 'interest'
  const save = () =>
    submit(async () => {
      const fields = checked(form)
      if (typeof fields === 'string') return fields
      // A percentage typed as 9.5 is 950 basis points.
      const rateBp = interest && rate.trim() ? toMinor(rate) : null
      if (interest && rate.trim() && rateBp === null) return 'Give the rate as a percentage, such as 9.5.'
      const json = { ...fields, payeeId: form.payeeId || null, ...(interest && { rateBp }) }
      const res = await api().api.finance.bills[':id'].$patch({ param: { id: bill.id }, json })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onSaved()
      return null
    })
  const of = bill.name
  return (
    <View style={{ gap: 8 }}>
      <BillFields
        form={form}
        set={set}
        payees={payees}
        label={{ name: `Name of ${of}`, payeeId: `Payee of ${of}`, amount: `Expected amount of ${of}`, every: `How often ${of} is due`, everyDays: `Days between Cycles of ${of}`, fixed: `Is ${of} always the same amount?` }}
      />
      {interest && <Field label={`Yearly interest rate of ${of}, in percent`} value={rate} onChangeText={setRate} keyboardType="decimal-pad" />}
      <Problem>{problem}</Problem>
      <Button label={`Save ${of}`} onPress={save} disabled={busy} />
    </View>
  )
}

/** CAT-21: a Bill added by hand, paid from one of the Member's Accounts, perhaps to a Payee its payments went to. */
function NewBill({ accounts, onAdded }: { accounts: { id: string; name: string }[]; onAdded: () => void }) {
  const [accountId, setAccountId] = useState(accounts[0]!.id)
  const [dueOn, setDueOn] = useState('')
  const [form, setForm] = useState<BillForm>({ name: '', payeeId: NONE, amount: '', every: 'month', everyDays: '', fixed: 'no' })
  const set = (change: Partial<BillForm>) => setForm((was) => ({ ...was, ...change }))
  const payees = payeesIn(usePayments(accountId))
  const { busy, problem, submit } = useSubmit()
  const add = () =>
    submit(async () => {
      const fields = checked(form)
      if (typeof fields === 'string') return fields
      const { everyDays, ...rest } = fields
      const json = { ...rest, accountId, dueOn: dueOn.trim(), ...(everyDays !== null && { everyDays }), ...(form.payeeId && { payeeId: form.payeeId }) }
      const res = await api().api.finance.bills.$post({ json })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      set({ name: '', amount: '', payeeId: NONE })
      setDueOn('')
      onAdded()
      return null
    })
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        Add a Bill
      </Text>
      <Choice label="Paid from" options={accounts.map((account) => ({ value: account.id, label: account.name }))} value={accountId} onChange={(id) => {
        setAccountId(id)
        set({ payeeId: NONE })
      }} />
      <BillFields form={form} set={set} payees={payees} label={{ name: 'Bill name', payeeId: 'Payee', amount: 'Expected amount', every: 'How often', everyDays: 'Days between', fixed: 'Is the amount always the same?' }} />
      <Field label="First due date, such as 2026-12-20" value={dueOn} onChangeText={setDueOn} />
      <Problem>{problem}</Problem>
      <Button label="Add the Bill" onPress={add} disabled={busy} />
    </View>
  )
}

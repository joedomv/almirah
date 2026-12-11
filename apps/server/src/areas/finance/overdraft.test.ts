import { expect, test } from 'vitest'
import { madeUpPdf } from '../../core/documents/made-up-pdf.ts'
import { jsonInit, startWithAlerts } from '../../test-support.ts'
import { iciciOverdraft } from './statements/icici-overdraft.ts'

// Overdraft loans (TXN-32 to TXN-38): read from their monthly statement, owed as debt, "available to withdraw" shown, and
// interest as spending.

type As = Awaited<ReturnType<typeof startWithAlerts>>['signedIn']
type Overdraft = { limitMinor: number; limitOn: string; owedMinor: number; availableMinor: number; rateBp: number | null; interestMinor: number | null; interestSavedMinor: number | null }
type Account = { id: string; kind: string; balanceMinor: number | null; balanceOn: string | null; overdraft: Overdraft | null }

const [november, december] = iciciOverdraft.fixtures

async function start() {
  const s = await startWithAlerts()
  /** Asha (unless named) uploads a PDF, and the jobs run until nothing is due: statements are read every five minutes. */
  const uploads = async (pages: Parameters<typeof madeUpPdf>[0], as: As = s.signedIn) => {
    const form = new FormData()
    form.set('file', new File([new Uint8Array(await madeUpPdf(pages))], 'statement.pdf', { type: 'application/pdf' }))
    form.set('private', 'false')
    const res = await s.app.request('/api/documents', as({ method: 'POST', body: form }))
    expect(res.status).toBe(201)
    s.clock.now += 5 * 60_000
    for (let i = 0; i < 5; i++) await s.jobs.tick()
  }
  /** Asha confirms her one proposed Account as an open one of hers. */
  const confirm = async () => {
    const { proposed } = await s.get<{ proposed: { id: string; kind: string }[] }>('/api/finance/accounts/proposed')
    expect(proposed).toMatchObject([{ kind: 'overdraft_loan' }])
    const res = await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(jsonInit('POST', { name: 'Made-up home loan', ownerId: s.ashaPerson, private: false })))
    expect(res.status).toBe(200)
    return proposed[0]!.id
  }
  const account = async (id: string) => (await s.get<{ accounts: Account[] }>('/api/finance/accounts')).accounts.find((a) => a.id === id)!
  return { ...s, uploads, confirm, account }
}

test('an Overdraft loan statement keeps what is owed as the balance and its summary on the Account: the limit, the rate, the interest and the interest saved, and "available to withdraw" is the limit less what is owed (TXN-33, TXN-36, TXN-38, acceptance 14)', async () => {
  const s = await start()
  await s.uploads(november!.pages)
  const id = await s.confirm()
  expect(await s.account(id)).toMatchObject({
    kind: 'overdraft_loan',
    balanceMinor: 1_900_000_00,
    balanceOn: '2026-12-02',
    overdraft: { limitMinor: 2_500_000_00, limitOn: '2026-12-02', owedMinor: 1_900_000_00, availableMinor: 600_000_00, rateBp: 850, interestMinor: 13_273_97, interestSavedMinor: 2_873_42 },
  })
})

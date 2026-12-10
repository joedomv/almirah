import { expect, test } from 'vitest'
import { jsonInit, startSignedIn } from '../../test-support.ts'

interface Card {
  show: boolean
  dismissed: boolean
  steps: { key: string; title: string; href: string; state: 'to do' | 'done' | 'skipped'; detail: string }[]
}

type As = Awaited<ReturnType<typeof startSignedIn>>['signedIn']
const cardOf = async (s: Awaited<ReturnType<typeof startSignedIn>>, as: As = s.signedIn): Promise<Card> => (await s.app.request('/api/onboarding', as())).json()
const keys = (card: Card) => card.steps.map((step) => step.key)

test('the first Member starts at backups; an invited Member at "connect Gmail"; a Limited Member gets only what they can do (APP-24, APP-27)', async () => {
  const s = await startSignedIn()
  const asRavi = await s.join()
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  const first = await cardOf(s)
  expect(first.show).toBe(true)
  expect(keys(first)).toEqual(['backups', 'invite', 'dependents', 'gmail', 'senders', 'accounts', 'pdf-passwords', 'history'])
  expect(keys(await cardOf(s, asRavi))).toEqual(['gmail', 'senders', 'accounts', 'pdf-passwords', 'history'])
  expect(keys(await cardOf(s, asKavi))).toEqual(['gmail', 'accounts', 'pdf-passwords', 'history'])
  // Every step links to the screen that does the work.
  expect(first.steps.map((step) => step.href)).toEqual([
    '/manage/backups',
    '/manage/people',
    '/manage/people',
    '/manage/sources',
    '/manage/sources',
    '/notifications',
    '/manage/documents',
    '/manage/sources',
  ])
})

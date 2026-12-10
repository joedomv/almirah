// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { ScopeChips } from './ScopeChips'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('Home offers the Household, then each Person the Viewer can see, and says which is chosen (APP-8, finding 13)', async () => {
  fakeFetch(async () => Response.json({ people: [{ id: 'p1', name: 'Asha Example' }, { id: 'p2', name: 'Ravi Example' }] }))
  const chosen: (string | undefined)[] = []
  const { rerender } = render(<ScopeChips value={undefined} onChange={(scope) => chosen.push(scope)} />)
  await settled()
  const chips = within(screen.getByRole('radiogroup', { name: 'Whose figures' }))
  await settled()
  expect(chips.getByRole('radio', { name: 'Ravi Example' })).toBeTruthy()
  expect(chips.getByRole('radio', { name: 'Household' }).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(chips.getByRole('radio', { name: 'Ravi Example' }))
  rerender(<ScopeChips value="p2" onChange={(scope) => chosen.push(scope)} />)
  fireEvent.click(chips.getByRole('radio', { name: 'Household' }))
  expect(chosen).toEqual(['p2', undefined])
})

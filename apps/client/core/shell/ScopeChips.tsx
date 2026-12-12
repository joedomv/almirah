import { useEffect, useState } from 'react'
import { api } from '../api'
import { Choice, Problem } from '../ui'

// The Almirah scope: every Person the Viewer can see anything of.
const ALMIRAH = 'almirah'

/**
 * Home's scope chips (APP-8): the Almirah, then each Person the Viewer can see anything of. The chosen one applies to
 * every Area's card: a Person's id, or undefined for the Almirah. A scope narrows what the Viewer sees, never widens it.
 */
export function ScopeChips({ value, onChange }: { value: string | undefined; onChange: (scope: string | undefined) => void }) {
  const [people, setPeople] = useState<{ id: string; name: string }[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    api()
      .api.people.$get()
      .then(async (res) => {
        if (!res.ok) throw new Error()
        setPeople((await res.json()).people)
      })
      .catch(() => setProblem('The Persons could not be loaded.'))
  }, [])
  const options = [{ value: ALMIRAH, label: 'Almirah' }, ...people.map((person) => ({ value: person.id, label: person.name }))]
  return (
    <>
      <Choice label="Whose figures" options={options} value={value ?? ALMIRAH} onChange={(chosen) => onChange(chosen === ALMIRAH ? undefined : chosen)} />
      <Problem>{problem}</Problem>
    </>
  )
}

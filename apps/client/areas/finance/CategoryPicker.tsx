import { useState } from 'react'
import { Button, Choice, Problem, Toggle, useSubmit } from '../../core/ui'

export interface Category {
  id: string
  name: string
  parentId: string | null
}

/**
 * Choose a Transaction's Category (CAT-9, CAT-10): one of the list, and, when it has a Payee, whether it is always the
 * Category for that Payee. `save` returns what went wrong, in words, or null.
 */
export function CategoryPicker({ label, categories, current, payee, save }: { label: string; categories: Category[]; current: string | null; payee: string | null; save: (categoryId: string, always: boolean) => Promise<string | null> }) {
  const [choice, setChoice] = useState(current ?? '')
  const [always, setAlways] = useState(false)
  const { busy, problem, submit } = useSubmit()
  return (
    <>
      <Choice label={label} options={categories.map((category) => ({ value: category.id, label: category.name }))} value={choice} onChange={setChoice} />
      {payee && <Toggle label={`Always for ${payee}`} value={always} onChange={setAlways} />}
      <Problem>{problem}</Problem>
      <Button label="Save the Category" onPress={() => submit(() => (choice ? save(choice, always) : Promise.resolve('Choose a Category.')))} disabled={busy} />
    </>
  )
}

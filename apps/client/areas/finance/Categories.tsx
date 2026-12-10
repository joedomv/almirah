import { useCallback, useEffect, useState } from 'react'
import { View } from 'react-native'
import { api, refusal } from '../../core/api'
import { Body, Button, Choice, Field, Problem, Screen, useNewest, useSubmit } from '../../core/ui'
import type { Category } from './CategoryPicker'

// A new Category goes under a group; this choice makes a new group instead.
const GROUP = 'group'

/** Manage → Categories (CAT-5, CAT-11): the Almirah's two-level list, which a Full Member edits. Every state is said in words (APP-23). */
export function Categories() {
  const [categories, setCategories] = useState<Category[]>()
  const [problem, setProblem] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [where, setWhere] = useState(GROUP)
  const [renaming, setRenaming] = useState<Category>()
  const [newName, setNewName] = useState('')
  const newest = useNewest()
  const { busy, problem: refused, submit } = useSubmit()

  const load = useCallback(() => {
    const answer = api()
      .api.finance.categories.$get()
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return (await res.json()).categories
      })
    newest(answer, setCategories, () => setProblem('The Categories could not be loaded.'))
  }, [newest])
  useEffect(load, [load])

  /** Runs one change, then loads the list again. */
  const change = (work: () => Promise<{ ok: boolean; json(): Promise<unknown> }>, failed: string) =>
    submit(async () => {
      const res = await work()
      if (!res.ok) return (await refusal(res)) ?? failed
      load()
      return null
    })
  const add = () =>
    name.trim()
      ? change(() => api().api.finance.categories.$post({ json: { name: name.trim(), parentId: where === GROUP ? null : where } }), 'The Category could not be added. Try again.')
      : submit(() => Promise.resolve('Give the Category a name.'))
  const rename = (category: Category) =>
    change(() => api().api.finance.categories[':id'].$patch({ param: { id: category.id }, json: { name: newName } }), 'The Category could not be renamed. Try again.')
  // CAT-11: its Transactions move to its group, or to Uncategorised.
  const remove = (category: Category) => change(() => api().api.finance.categories[':id'].$delete({ param: { id: category.id } }), 'The Category could not be deleted. Try again.')

  const groups = (categories ?? []).filter((category) => category.parentId === null)
  return (
    <Screen title="Categories">
      <Body>Deleting a Category moves its Transactions to its group; deleting a group moves them to Uncategorised.</Body>
      <View role="list" aria-label="Categories" style={{ gap: 4 }}>
        {categories?.map((category) => (
          <View role="listitem" key={category.id}>
            <Body>{category.name}</Body>
            <Button label={`Rename ${category.name}`} onPress={() => setRenaming(category)} disabled={busy} />
            <Button label={`Delete ${category.name}`} onPress={() => remove(category)} disabled={busy} />
          </View>
        ))}
      </View>
      {renaming && (
        <>
          <Field label={`New name for ${renaming.name}`} value={newName} onChangeText={setNewName} />
          <Button label="Save the name" onPress={() => rename(renaming)} disabled={busy} />
        </>
      )}
      <Field label="New Category" value={name} onChangeText={setName} />
      <Choice label="Where it goes" options={[{ value: GROUP, label: 'As a new group' }, ...groups.map((group) => ({ value: group.id, label: `Under ${group.name}` }))]} value={where} onChange={setWhere} />
      <Button label="Add the Category" onPress={add} disabled={busy} />
      <Problem>{refused}</Problem>
      <Problem>{problem}</Problem>
    </Screen>
  )
}

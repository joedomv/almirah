import { useCallback, useEffect, useState, type ComponentType } from 'react'
import { Text, View } from 'react-native'
import { api, refusal } from '../api'
import { Body, Button, Problem, size, useNewest, useSubmit } from '../ui'

/** A Review item as Notifications lists it: its kind starts with the name of the Area that raised it (APP-14). */
export interface ReviewItem {
  id: string
  kind: string
}

/**
 * The view an Area supplies for its own Review items: it shows one, and calls `onDecided` once the Member has decided it.
 * `answersOnly`: its items, or those of the kinds it lists, take one of the view's own answers, and are offered no Dismiss.
 */
export type ReviewView = ComponentType<{ item: ReviewItem; onDecided: () => void }> & { answersOnly?: true | readonly string[] }

const answersOnly = (view: ReviewView | undefined, item: ReviewItem) => view?.answersOnly === true || (view?.answersOnly?.includes(item.kind) ?? false)

const counted = new Set<(waiting: number) => void>()

/** APP-13: hears how many items wait each time Review loads them, so the bar's count follows a decision at once. */
export function onWaiting(listener: (waiting: number) => void) {
  counted.add(listener)
  return () => {
    counted.delete(listener)
  }
}

/** The Review group of Notifications (APP-11): the Viewer's own items, each in the view of the Area that raised it (APP-14). */
export function Review({ views }: { views: Record<string, ReviewView> }) {
  const [items, setItems] = useState<ReviewItem[]>()
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useNewest()

  const load = useCallback(() => {
    const answer = api()
      .api.review.$get()
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return (await res.json()).items
      })
    newest(
      answer,
      (loaded) => {
        setItems(loaded)
        for (const listener of counted) listener(loaded.length)
      },
      () => setProblem('The Review items could not be loaded.'),
    )
  }, [newest])
  useEffect(load, [load])

  return (
    <View style={{ gap: 16 }}>
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        Review
      </Text>
      {items?.length === 0 && <Body>Nothing needs a decision.</Body>}
      <View role="list" aria-label="Review items" style={{ gap: 16 }}>
        {items?.map((item) => {
          const AreaView = views[item.kind.split('.')[0] ?? '']
          return (
            <View role="listitem" key={item.id} style={{ gap: 8, borderWidth: 1, borderRadius: 8, padding: 12 }}>
              {AreaView ? <AreaView item={item} onDecided={load} /> : <Body>This app cannot show this item yet.</Body>}
              {!answersOnly(AreaView, item) && <Dismiss id={item.id} onDismissed={load} />}
            </View>
          )
        })}
      </View>
      <Problem>{problem}</Problem>
    </View>
  )
}

/** Sets the item's Capture aside: it is kept, and makes nothing. */
function Dismiss({ id, onDismissed }: { id: string; onDismissed: () => void }) {
  const { busy, problem, submit } = useSubmit()
  const dismiss = () =>
    submit(async () => {
      const res = await api().api.review[':id'].$delete({ param: { id } })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onDismissed()
      return null
    })
  return (
    <>
      <Problem>{problem}</Problem>
      <Button label="Dismiss" onPress={dismiss} disabled={busy} />
    </>
  )
}

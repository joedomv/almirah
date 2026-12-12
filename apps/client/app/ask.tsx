import { useLocalSearchParams } from 'expo-router'
import { Ask } from '../core/ask/Ask'

/** Ask, from the bar, or as `/ask?table=…&id=…` from "Ask about this" on a record (ASK-2). */
export default function AskRoute() {
  const { table, id } = useLocalSearchParams<{ table?: string; id?: string }>()
  return <Ask about={table && id ? { table, id } : undefined} />
}

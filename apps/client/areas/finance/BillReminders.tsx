import { usePathname } from 'expo-router'
import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import { scheduleReminders } from '../../core/device'
import { useMe } from '../../core/shell/session'
import { loadBills } from './Bills'
import { onRemindersChanged, reminders } from './reminders'

// Each refresh takes the next number; only the newest may hand its reminders to the phone, so an older answer that comes
// last never puts back what a later one, or a sign-out, replaced (review finding 3).
let latest = 0

/**
 * CAT-27: the iOS app schedules a local notification for each Cycle the Viewer can see, when it becomes due and when it
 * becomes overdue: again on every move between sections, when the app comes to the front, and after a Bill or a Cycle
 * changes (review finding 12). Signing out, or another Member signing in, clears them. The web app shows them in
 * Notifications and on Home (CAT-28).
 */
export function BillReminders() {
  const pathname = usePathname()
  const { personId } = useMe().member
  const [changes, setChanges] = useState(0)
  useEffect(() => onRemindersChanged(() => setChanges((n) => n + 1)), [])
  useEffect(() => {
    const front = AppState.addEventListener('change', (state) => state === 'active' && setChanges((n) => n + 1))
    return () => front.remove()
  }, [])
  useEffect(() => {
    const mine = ++latest
    loadBills()
      .then(({ reminders: due }) => (mine === latest ? scheduleReminders(reminders(due, Date.now())) : undefined))
      // A reminder that could not be scheduled is no reason to stop the app: Notifications still lists the Cycle.
      .catch(() => undefined)
  }, [pathname, changes, personId])
  // Nothing of one Member's Bills stays on the phone once they are no longer signed in on it.
  useEffect(
    () => () => {
      latest++
      scheduleReminders([]).catch(() => undefined)
    },
    [personId],
  )
  return null
}

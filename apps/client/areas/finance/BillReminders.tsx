import { usePathname } from 'expo-router'
import { useEffect } from 'react'
import { scheduleReminders } from '../../core/device'
import { loadBills } from './Bills'
import { reminders } from './reminders'

/**
 * CAT-27: the iOS app schedules a local notification for each Cycle the Viewer can see, when it becomes due and when it
 * becomes overdue, again whenever the app moves between sections. The web app shows them in Notifications (CAT-28).
 */
export function BillReminders() {
  const pathname = usePathname()
  useEffect(() => {
    loadBills()
      .then(({ today, bills }) => scheduleReminders(reminders(bills, today)))
      // A reminder that could not be scheduled is no reason to stop the app: Notifications still lists the Cycle.
      .catch(() => undefined)
  }, [pathname])
  return null
}

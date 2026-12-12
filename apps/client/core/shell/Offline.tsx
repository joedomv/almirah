import { useEffect } from 'react'
import { View } from 'react-native'
import { COPY_DAYS, expireIfDue } from '../copy'
import { Body, Button, useOffline } from '../ui'

/**
 * APP-19, APP-20: said above every screen while the server cannot be reached: how old the copy shown is, why nothing can
 * be changed, and how long the copy can be behind the server. In words, never colour alone (APP-23). While it shows, the
 * copy is taken down once it expires (#63 review finding 8).
 */
export function OfflineNotice({ onRetry }: { onRetry: () => void }) {
  const offline = useOffline()
  useEffect(() => {
    if (!offline) return
    const every = setInterval(() => {
      expireIfDue().catch(() => undefined)
    }, 60_000)
    return () => clearInterval(every)
  }, [offline])
  if (!offline) return null
  return (
    <View role="status" style={{ borderWidth: 2, borderRadius: 8, padding: 12, margin: 8, gap: 8 }}>
      <Body>{offline.updated === null ? 'Offline. The server cannot be reached.' : `Offline. Last updated ${new Date(offline.updated).toLocaleString()}.`}</Body>
      <Body>
        {`This is the copy kept on this device, as it was then. Nothing can be changed until the server can be reached. Changes made on the server, such as a device signed out or an Account made Private, reach this device when it next connects, or after ${COPY_DAYS} days at the latest, when this copy is no longer shown.`}
      </Body>
      <Button label="Try again" onPress={onRetry} worksOffline />
    </View>
  )
}

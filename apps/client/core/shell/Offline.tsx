import { View } from 'react-native'
import { Body, Button, useOffline } from '../ui'

/**
 * APP-19, APP-20: said above every screen while the app shows its offline copy: how old it is, and why nothing can be
 * changed. In words, never colour alone (APP-23).
 */
export function OfflineNotice({ onRetry }: { onRetry: () => void }) {
  const offline = useOffline()
  if (!offline) return null
  return (
    <View role="status" style={{ borderWidth: 2, borderRadius: 8, padding: 12, margin: 8, gap: 8 }}>
      <Body>{`Offline. Last updated ${new Date(offline.updated).toLocaleString()}.`}</Body>
      <Body>This is the copy kept on this device, as it was then. Nothing can be changed until the server can be reached.</Body>
      <Button label="Try again" onPress={onRetry} worksOffline />
    </View>
  )
}

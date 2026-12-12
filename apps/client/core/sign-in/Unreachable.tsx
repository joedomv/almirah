import { Body, Button, Screen } from '../ui'

/** The saved server did not answer. `onChangeServer` is left out on the web, which is served by its server (APP-2). */
export function Unreachable({ onRetry, onChangeServer }: { onRetry: () => void; onChangeServer?: () => void }) {
  return (
    <Screen title="Almirah">
      <Body>The server cannot be reached.</Body>
      <Button label="Try again" onPress={onRetry} worksOffline />
      {onChangeServer && <Button label="Use another server" onPress={onChangeServer} worksOffline />}
    </Screen>
  )
}

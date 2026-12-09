import { useMe } from '../core/shell/session'
import { Body, Screen } from '../core/ui'

export default function Home() {
  const { almirah } = useMe()
  return (
    <Screen title={almirah.name}>
      <Body>Nothing here yet.</Body>
    </Screen>
  )
}

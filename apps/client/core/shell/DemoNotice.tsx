import { View } from 'react-native'
import { Body } from '../ui'

// Review finding 1: a demo Almirah says so on every screen, in words, for a screen reader too.
export const DEMO_LINE = 'Demo Almirah: made-up family'

export function DemoNotice() {
  return (
    <View role="note" aria-label={DEMO_LINE} style={{ padding: 8, alignSelf: 'center' }}>
      <Body>{DEMO_LINE}</Body>
    </View>
  )
}

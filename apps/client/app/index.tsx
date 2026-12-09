import { useEffect, useState } from 'react'
import { Link } from 'expo-router'
import { Text, View } from 'react-native'
import { api } from '../core/api'

export default function Home() {
  const [version, setVersion] = useState('…')

  useEffect(() => {
    api.api.version
      .$get()
      .then((res) => res.json())
      .then((body) => setVersion(body.version))
      .catch(() => setVersion('unavailable'))
  }, [])

  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <Text accessibilityRole="header" style={{ fontSize: 32 }}>
        Almirah
      </Text>
      <Text>Server version {version}</Text>
      {/* shortcut: a bare link until the app shell builds Manage (APP-15). */}
      <Link href="/manage/ai-models">Manage: AI models</Link>
    </View>
  )
}

import { Link } from 'expo-router'
import { useEffect, useState } from 'react'
import { serverVersion } from '../../core/api'
import { useMe } from '../../core/shell/session'
import { Body, Screen } from '../../core/ui'

export default function Manage() {
  const { member } = useMe()
  const [version, setVersion] = useState('…')
  useEffect(() => {
    serverVersion().then(setVersion, () => setVersion('unavailable'))
  }, [])

  return (
    <Screen title="Manage">
      <Body>Signed in as {member.name}.</Body>
      {/* shortcut: bare links until Manage lists its sections (APP-15). */}
      <Link href="/manage/people" accessibilityLabel="People">
        <Body>People</Body>
      </Link>
      <Link href="/manage/accounts" accessibilityLabel="Accounts">
        <Body>Accounts</Body>
      </Link>
      <Link href="/manage/sources" accessibilityLabel="Sources">
        <Body>Sources</Body>
      </Link>
      <Link href="/manage/devices" accessibilityLabel="Devices and sign-in">
        <Body>Devices and sign-in</Body>
      </Link>
      <Link href="/manage/ai-models" accessibilityLabel="AI models">
        <Body>AI models</Body>
      </Link>
      <Body>Server version {version}</Body>
    </Screen>
  )
}

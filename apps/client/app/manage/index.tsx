import { useEffect, useState } from 'react'
import { serverVersion } from '../../core/api'
import { Sections } from '../../core/manage/Sections'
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
      <Sections member={member} />
      <Body>Server version {version}</Body>
    </Screen>
  )
}

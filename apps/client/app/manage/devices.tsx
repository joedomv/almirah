import { safety } from '../../core/api'
import { DevicesAndSignIn } from '../../core/manage/DevicesAndSignIn'
import { useMe, useRefresh } from '../../core/shell/session'

export default function Devices() {
  const { member } = useMe()
  return <DevicesAndSignIn safety={safety} totpOn={member.totp} full={member.role === 'full'} onSignedOut={useRefresh()} />
}

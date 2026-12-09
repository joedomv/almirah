import { safety } from '../../core/api'
import { DevicesAndSignIn } from '../../core/manage/DevicesAndSignIn'
import { useMe, useRefresh } from '../../core/shell/session'

export default function Devices() {
  return <DevicesAndSignIn safety={safety} totpOn={useMe().member.totp} onSignedOut={useRefresh()} />
}

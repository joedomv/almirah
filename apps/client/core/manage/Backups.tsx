import { Link } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { View } from 'react-native'
import type { BackupCalls, BackupStatus, BackupTarget } from '../api'
import { Body, Button, Field, Problem, Screen, Toggle, useNewest, useSubmit } from '../ui'

/** Who can read a restored Snapshot (review finding 13): said before the password is set, and with how to restore. */
const WHO_CAN_RESTORE = "A Snapshot holds every Member's records, Private ones included, and the master key: anyone with the backup password and access to a target can restore the whole Almirah."

/** A time in the Almirah's time zone, named, so every device shows the same day (OPS-6). */
const when = (at: number, timeZone: string) => `${new Date(at).toLocaleString(undefined, { timeZone })} (${timeZone})`

/** How a target is doing, in words (APP-23, OPS-35). */
export function TargetState({ target, timeZone }: { target: Omit<BackupTarget, 'id' | 'folder'>; timeZone: string }) {
  const status = target.failing ? 'Failing for over a day' : target.failingSince !== null ? `Failing since ${when(target.failingSince, timeZone)}` : 'Working'
  return (
    <>
      <Body>{status}</Body>
      <Body>{target.lastSnapshotAt === null ? 'No snapshot yet' : `Last snapshot: ${when(target.lastSnapshotAt, timeZone)}`}</Body>
      <Body>{target.lastCopyAt === null ? 'No Document copied yet' : `Last Document copied: ${when(target.lastCopyAt, timeZone)}`}</Body>
      {target.checkedAt !== null && <Body>{target.missing ? `${target.missing} Documents missing from it at the last check; they are being sent again` : `Every Document was on it at the last check, ${when(target.checkedAt, timeZone)}`}</Body>}
    </>
  )
}

/** Manage → Backups (OPS-14 to OPS-16, APP-26): the password step, targets and their state, "back up now", how to restore. */
export function Backups({ calls }: { calls: BackupCalls }) {
  const [status, setStatus] = useState<BackupStatus | null>(null)
  const [loadProblem, setLoadProblem] = useState<string | null>(null)
  const [password, setPassword] = useState('')
  const [saved, setSaved] = useState(false)
  const [target, setTarget] = useState({ name: '', folder: '', config: '' })
  const action = useSubmit()
  const newest = useNewest()
  const load = useCallback(() => newest(calls.load(), setStatus, () => setLoadProblem('Backups could not be loaded. Try again.')), [calls, newest])
  useEffect(load, [load])

  /** Sends a change, then loads again when it worked. */
  const change = (work: () => Promise<string | null>) =>
    action.submit(async () => {
      const problem = await work()
      if (!problem) load()
      return problem
    })

  if (!status) return <Screen title="Backups">{loadProblem ? <Problem>{loadProblem}</Problem> : <Body>Loading…</Body>}</Screen>
  return (
    <Screen title="Backups">
      <Body>
        {status.state === 'ready'
          ? 'Backups are set up. New Documents are copied within minutes, and the database is sent every night.'
          : status.state === 'later'
            ? 'You chose to set up backups later. Until you do, a disk failure loses everything.'
            : 'Set up backups before connecting Gmail: choose a target and set the backup password, or choose to do it later.'}
      </Body>

      <Body>Backup password</Body>
      {status.passwordSet ? (
        <Body>The backup password is set. It is never shown again, and cannot be changed.</Body>
      ) : (
        <View style={{ gap: 8 }}>
          <Body>Everything sent to a target is encrypted with this password. Without it, no backup can ever be restored. Save it now: you will not see it again.</Body>
          <Body>{WHO_CAN_RESTORE} Keep the password where only the people who may do that can reach it.</Body>
          <Field label="Backup password" value={password} onChangeText={setPassword} autoCapitalize="none" autoCorrect={false} autoComplete="off" />
          <Toggle label="I have saved this password somewhere safe, such as a password manager" value={saved} onChange={setSaved} />
          <Button label="Set the backup password" disabled={!saved || password.length < 12 || action.busy} onPress={() => change(() => calls.setPassword(password))} />
        </View>
      )}

      <Body>Targets</Body>
      {status.targets.length === 0 && <Body>No target yet.</Body>}
      {status.targets.map((t) => (
        <View key={t.id} role="group" aria-label={t.name} style={{ gap: 4 }}>
          <Body>
            {t.name}: {t.folder}
          </Body>
          <TargetState target={t} timeZone={status.timeZone} />
          {/* Final review, privacy 9: the last target goes only with "later" chosen, unless it is already. */}
          {status.targets.length === 1 && status.state === 'ready' ? (
            <Button label={`Remove ${t.name} and set up backups later`} disabled={action.busy} onPress={() => change(() => calls.removeTarget(t.id, true))} />
          ) : (
            <Button label={`Remove ${t.name}`} disabled={action.busy} onPress={() => change(() => calls.removeTarget(t.id, false))} />
          )}
        </View>
      ))}

      <View role="group" aria-label="Add a target" style={{ gap: 8 }}>
        <Body>Add a target: any rclone remote, such as Google Drive, Backblaze B2, SFTP or a USB disk. Make it with `rclone config` on your computer, and paste its lines here.</Body>
        <Field label="Name of the target" value={target.name} onChangeText={(name) => setTarget({ ...target, name })} />
        <Field label="Folder on the target" value={target.folder} onChangeText={(folder) => setTarget({ ...target, folder })} autoCapitalize="none" />
        <Field label="The remote, as rclone config shows it" value={target.config} onChangeText={(config) => setTarget({ ...target, config })} multiline autoCapitalize="none" autoCorrect={false} secureTextEntry={false} />
        <Button label="Add the target" disabled={!status.passwordSet || action.busy} onPress={() => change(() => calls.addTarget(target))} />
      </View>

      {status.state === 'ready' && <Button label="Back up now" disabled={action.busy} onPress={() => change(calls.runNow)} />}
      {status.state === 'none' && <Button label="Set up backups later" disabled={action.busy} onPress={() => change(calls.later)} />}
      <Problem>{action.problem}</Problem>

      <Body>To restore onto a new server: stop the Almirah, put your rclone config file in data/, then run `docker compose run --rm keys almirah restore --from remote:folder --config /data/rclone.conf`, and type the backup password when asked.</Body>
      <Body>{WHO_CAN_RESTORE}</Body>
    </Screen>
  )
}

/**
 * Home's and Notifications' word on backups, for a Full Member (APP-26, OPS-22, OPS-23): not set up, a target failing
 * for a day, or Documents missing from one. Nothing when all is well.
 */
export function BackupNotice({ load }: { load: () => Promise<BackupStatus> }) {
  const [status, setStatus] = useState<BackupStatus>()
  useEffect(() => {
    load().then(setStatus, () => setStatus(undefined))
  }, [load])
  if (!status) return null
  const lines = [
    ...(status.state === 'ready' ? [] : ['Backups are not set up. Until they are, a disk failure loses everything.']),
    ...status.targets.filter((t) => t.failing).map((t) => `Backing up to ${t.name} has failed for over a day.`),
    ...status.targets.filter((t) => t.missing).map((t) => `${t.missing} Documents are missing from ${t.name}.`),
  ]
  if (!lines.length) return null
  return (
    <View role="group" aria-label="Backups" style={{ gap: 8 }}>
      {lines.map((line) => (
        <Body key={line}>{line}</Body>
      ))}
      <Link href="/manage/backups" accessibilityLabel={status.state === 'ready' ? 'Open Backups' : 'Set up backups'}>
        <Body>{status.state === 'ready' ? 'Open Backups' : 'Set up backups'}</Body>
      </Link>
    </View>
  )
}

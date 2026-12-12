import { useEffect, useState } from 'react'
import { ScrollView, View } from 'react-native'
import type { Status as StatusAnswer } from '../api'
import { Body, Problem, Screen } from '../ui'
import { TargetState } from './Backups'

/** A Gmail connection's state in words (APP-23). */
const CONNECTION = { connected: 'connected', rejected: 'needs connecting again', disconnected: 'disconnected' } as const

/** Whether a newer release exists, in words (OPS-30). */
function ReleaseState({ status }: { status: StatusAnswer }) {
  if (status.releaseCheck === 'off')
    return <Body>Checking for a newer release is off. To turn it on, set RELEASE_CHECK=on in .env and restart the Almirah. It then sends one request a day to GitHub, which sees this server's address and the time, and nothing else.</Body>
  if (status.releaseCheck === 'failed') return <Body>The last check for a newer release did not get an answer from GitHub. It is tried again a day later.</Body>
  if (status.newerRelease) return <Body>{`Version ${status.newerRelease} is out. Nothing updates by itself: to upgrade, run docker compose pull, then docker compose up -d.`}</Body>
  return <Body>This is the newest release.</Body>
}

/** Free space, in the unit a person reads it in. */
const space = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.floor(bytes / 1024 ** 2)} MB`)

/** Manage → Status (OPS-30, OPS-35): how the server is doing. It only reads; nothing here changes anything. */
export function Status({ load }: { load: () => Promise<StatusAnswer> }) {
  const [status, setStatus] = useState<StatusAnswer | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    load().then(setStatus, () => setProblem('Status could not be loaded. Try again.'))
  }, [load])

  if (!status) return <Screen title="Status">{problem ? <Problem>{problem}</Problem> : <Body>Loading…</Body>}</Screen>
  return (
    // A large text size makes it longer than the screen (APP-23).
    <ScrollView>
      <Screen title="Status">
        {status.demo && <Body>{status.demo}. Its people and money are made up; for real data, start a fresh Almirah.</Body>}
        {!status.jobsRunning && <Body>Background jobs are not running: nothing has moved for over ten minutes. Restart the Almirah; if it happens again, look at its log.</Body>}
        <Body>Free disk space: {space(status.freeBytes)}</Body>

        <Body>Backups</Body>
        {status.targets.length === 0 && <Body>No backup target yet.</Body>}
        {status.targets.map((target) => (
          <View key={target.id} role="group" aria-label={`${target.name}: ${target.folder}`} style={{ gap: 4 }}>
            <Body>{`${target.name}: ${target.folder}`}</Body>
            <TargetState target={target} timeZone={status.timeZone} />
          </View>
        ))}

        <Body>Connections</Body>
        {status.connections.length === 0 && <Body>No Gmail connected.</Body>}
        {status.connections.map((c) => (
          <Body key={c.id}>{`Gmail, ${c.name} (${c.address}): ${CONNECTION[c.status]}`}</Body>
        ))}
        {/* The Member's own only: no other Member's INDmoney, or whether they connected it, is ever shown (HLD-23). */}
        <Body>{status.indmoney ? `Your INDmoney: ${CONNECTION[status.indmoney.status]}` : 'Your INDmoney: not connected.'}</Body>

        <Body>Recent failed jobs</Body>
        {status.failedJobs.length === 0 && <Body>No job has failed recently.</Body>}
        {status.failedJobs.map((job, i) => (
          <Body key={i}>{`${job.job} failed. ${job.reason}`}</Body>
        ))}

        <Body>{status.latestPrices ? `Latest prices: ${status.latestPrices}` : 'No prices yet.'}</Body>

        <Body>{`Version ${status.version}.`}</Body>
        <ReleaseState status={status} />
      </Screen>
    </ScrollView>
  )
}

import { useEffect, useState } from 'react'
import { View } from 'react-native'
import type { Status as StatusAnswer } from '../api'
import { Body, Problem, Screen } from '../ui'
import { TargetState } from './Backups'

/** A Gmail connection's state in words (APP-23). */
const CONNECTION = { connected: 'connected', rejected: 'needs connecting again', disconnected: 'disconnected' } as const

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
    <Screen title="Status">
      <Body>Free disk space: {space(status.freeBytes)}</Body>

      <Body>Backups</Body>
      {status.targets.length === 0 && <Body>No backup target yet.</Body>}
      {status.targets.map((target) => (
        <View key={target.name} role="group" aria-label={target.name} style={{ gap: 4 }}>
          <Body>{target.name}</Body>
          <TargetState target={target} />
        </View>
      ))}

      <Body>Connections</Body>
      {status.connections.length === 0 && <Body>No Gmail connected.</Body>}
      {status.connections.map((c) => (
        <Body key={c.address}>{`Gmail, ${c.name} (${c.address}): ${CONNECTION[c.status]}`}</Body>
      ))}
      <Body>No INDmoney connection.</Body>

      <Body>Failed jobs</Body>
      {status.failedJobs.length === 0 && <Body>No job has failed.</Body>}
      {status.failedJobs.map((job, i) => (
        <Body key={i}>{`${job.job} failed. ${job.reason}`}</Body>
      ))}

      <Body>{status.latestPrices ? `Latest prices: ${status.latestPrices}` : 'No prices yet.'}</Body>

      <Body>{`Version ${status.version}.`}</Body>
      <Body>
        {status.newerRelease
          ? `Version ${status.newerRelease} is out. Nothing updates by itself: to upgrade, run docker compose pull, then docker compose up -d.`
          : status.releaseChecked
            ? 'This is the newest release.'
            : 'Whether a newer release exists could not be checked.'}
      </Body>
    </Screen>
  )
}

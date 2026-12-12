import { useCallback, useEffect, useState } from 'react'
import { Linking, Text, View } from 'react-native'
import { api, refusalOf } from '../api'
import { Body, Button, Problem, size, useNewest, useSubmit } from '../ui'

interface State {
  connection: { status: string; checkedAt: number | null } | null
  /** The sign-in waiting for this Member's confirm, by its attempt (#59 review finding 1). */
  pending: string | null
  shares: string
}

const REFUSED = 'INDmoney no longer accepts this connection, so your holdings are not being checked. Reconnect INDmoney.'

/** The connection's state in words (APP-23): never a colour alone. */
const stateOf = (connection: State['connection']) =>
  connection?.status === 'connected'
    ? `INDmoney: connected. ${connection.checkedAt ? `Last checked ${new Date(connection.checkedAt).toLocaleDateString('en-CA')}.` : 'Not checked yet.'}`
    : connection?.status === 'rejected'
      ? REFUSED
      : 'Your INDmoney is not connected. It is optional: connected, your holdings are checked against it once a day.'

/**
 * Manage → Sources, INDmoney (HLD-23, HLD-27): the Member's own connection only, for every Member, a Limited one too
 * (HH-30). Connecting opens INDmoney's sign-in; back here, the account waits until the Member confirms what it shares.
 * `outcome` is what the server said when INDmoney sent them back: `confirm` or `failed`.
 */
export function Indmoney({ open = Linking.openURL, outcome }: { open?: (url: string) => unknown; outcome?: string }) {
  const [state, setState] = useState<State>()
  const { busy, problem, setProblem, submit } = useSubmit()
  const newest = useNewest()

  const load = useCallback(() => {
    newest(
      api()
        .api.sources.indmoney.$get()
        .then(async (res) => {
          if (!res.ok) throw new Error()
          return res.json()
        }),
      setState,
      () => setProblem('INDmoney could not be loaded.'),
    )
  }, [newest, setProblem])
  useEffect(load, [load])

  // Runs one change, then reloads; its problem, if any, in words.
  const change = (run: () => Promise<string | null>) =>
    submit(async () => {
      const failed = await run()
      load()
      return failed
    })
  const connect = () =>
    submit(async () => {
      const res = await api().api.sources.indmoney.connect.$post()
      if (res.status !== 200) return (await refusalOf(res)).error ?? 'INDmoney could not be reached. Try again.'
      await open((await res.json()).url)
      return null
    })
  const confirm = (attempt: string) => change(async () => ((await api().api.sources.indmoney.confirm.$post({ json: { attempt } })).ok ? null : 'INDmoney could not be connected. Connect it again.'))
  const discard = () => change(async () => ((await api().api.sources.indmoney.pending.$delete()).ok ? null : 'The sign-in could not be discarded. Try again.'))
  const disconnect = () => change(async () => ((await api().api.sources.indmoney.$delete()).ok ? null : 'INDmoney could not be disconnected. Try again.'))

  const status = state?.connection?.status
  const attempt = state?.pending
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        INDmoney
      </Text>
      {outcome === 'failed' && (
        <Text accessibilityRole="alert" style={{ fontSize: size(1) }}>
          INDmoney could not be connected. Try again.
        </Text>
      )}
      {state && <Body>{stateOf(state.connection)}</Body>}
      {state && attempt && (
        <View role="group" aria-label="INDmoney sign-in waiting to be connected" style={{ gap: 8 }}>
          <Body>{state.shares}</Body>
          <Button label="Connect this INDmoney account" onPress={() => confirm(attempt)} disabled={busy} />
          <Button label="Discard this sign-in" onPress={discard} disabled={busy} />
        </View>
      )}
      {state &&
        (status === 'connected' ? (
          <Button label="Disconnect my INDmoney" onPress={disconnect} disabled={busy} />
        ) : (
          <Button label={status === 'rejected' ? 'Reconnect INDmoney' : 'Connect my INDmoney'} onPress={connect} disabled={busy} />
        ))}
      <Problem>{problem}</Problem>
    </View>
  )
}

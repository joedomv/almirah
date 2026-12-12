import { Link } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { AppState, ScrollView, Text, View } from 'react-native'
import type { ModelCalls, ModelSettings, Usage } from '../api'
import { Body, Button, Field, Problem, Screen, Toggle, useNewest, useSubmit } from '../ui'
import { ProviderKeys } from './ProviderKeys'

// Manage → AI models (ASK-20 to ASK-24): a row for each job the server lists, this month's spend against the cap, and the
// provider keys. Full Members only (the route wraps it in FullOnly, and the server refuses anyone else).

const JOB_NAMES: Record<string, string> = { ask: 'Ask', categorise: 'Categorise', discovery: 'Discovery', 'parse-fallback': 'Parse fallback', eval: 'Eval runs' }
const nameOf = (job: string) => JOB_NAMES[job] ?? job
/** The cap and a trial's cost are counted in millionths of a US dollar. */
const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`

type Row = ModelSettings['jobs'][number]
type Prices = ModelSettings['prices']

// Anything on this screen that may move spend or the cap tells the standing notice to look again (review finding 15).
const watchers = new Set<() => void>()
const spendChanged = () => watchers.forEach((watch) => watch())

export function AiModels({ calls }: { calls: ModelCalls }) {
  const [settings, setSettings] = useState<ModelSettings>()
  const [usage, setUsage] = useState<Usage>()
  const [failed, setFailed] = useState(false)
  const newest = useNewest()
  const reload = useCallback(() => {
    newest(
      Promise.all([calls.load(), calls.usage()]),
      ([loaded, spent]) => {
        setSettings(loaded)
        setUsage(spent)
        setFailed(false)
        spendChanged()
      },
      () => setFailed(true),
    )
  }, [calls, newest])
  useEffect(reload, [reload])

  return (
    <ScrollView>
      <Screen title="AI models">
        <Body>Each job has its own model, written provider:model. A local-only job never sends anything to a cloud model. A fallback is tried when the model does not answer.</Body>
        {failed && <Text accessibilityRole="alert">Could not load the AI settings. Try again later.</Text>}
        {usage && <Spend usage={usage} calls={calls} onSaved={reload} />}
        {settings && <Body>{`Providers: ${settings.providers.map((p) => `${p.name} (${p.local ? 'local, at the address the server was started with' : `cloud, key ${p.keySet ? 'set' : 'not set'}`})`).join(', ')}.`}</Body>}
        {settings?.jobs.map((row) => (
          // A new key when the setting changes, so the fields show what is now saved.
          <JobRow key={`${row.job} ${row.model} ${row.fallback} ${row.localOnly}`} row={row} prices={settings.prices} providers={settings.providers} trialLimitMicros={settings.trialLimitMicros} calls={calls} onChanged={reload} />
        ))}
        <ProviderKeys />
      </Screen>
    </ScrollView>
  )
}

/** This month's spend against the cap, per job, as of the end of yesterday in whole dollars, and the cap itself (ASK-24). */
function Spend({ usage, calls, onSaved }: { usage: Usage; calls: ModelCalls; onSaved: () => void }) {
  const [cap, setCap] = useState(String(usage.capMicros / 1_000_000))
  const { busy, problem, submit } = useSubmit()
  const save = () =>
    submit(async () => {
      const usd = Number(cap)
      if (cap.trim() === '' || !Number.isFinite(usd) || usd < 0) return 'Write the cap as a number of US dollars, such as 10.'
      const refused = await calls.setCap(usd)
      if (!refused) onSaved()
      return refused
    })
  return (
    <View role="group" aria-label="Spending" style={{ gap: 8 }}>
      {usage.problem && <Text accessibilityRole="alert">{usage.problem}</Text>}
      <Body>{usage.asOf ? `This month (${usage.month}), to the end of ${usage.asOf}: about $${usage.totalDollars} of the ${dollars(usage.capMicros)} cap.` : `This month (${usage.month}) has just begun: what it spends is shown from tomorrow. The cap is ${dollars(usage.capMicros)}.`}</Body>
      {Object.entries(usage.byJob).map(([job, whole]) => (
        <Body key={job}>{`${nameOf(job)}: about $${whole}`}</Body>
      ))}
      <Body>Spend is shown in whole dollars, up to the end of yesterday, so no one’s questions today can be told from it. The cap itself counts every call as it is made.</Body>
      {usage.pricesUpdated && <Body>{`These are estimates, worked out from what each provider says a call used and a price table last updated on ${usage.pricesUpdated}. Your provider’s bill is the true figure.`}</Body>}
      {usage.reached && <Body>This month’s cap is reached: no cloud model is asked until next month or a higher cap.</Body>}
      <Body>At 80% of the cap every Full Member is told. At the cap no cloud model is asked until next month or a higher cap: whatever is set to a cloud model waits, and local models keep working.</Body>
      <Field label="Monthly cap, in US dollars" value={cap} onChangeText={setCap} keyboardType="decimal-pad" />
      <Button label="Save the cap" onPress={save} disabled={busy} />
      <Problem>{problem}</Problem>
    </View>
  )
}

/** One job's model, local-only switch and fallback, and a model waiting on its eval (ASK-20 to ASK-23). */
function JobRow({ row, prices, providers, trialLimitMicros, calls, onChanged }: { row: Row; prices: Prices; providers: ModelSettings['providers']; trialLimitMicros: number; calls: ModelCalls; onChanged: () => void }) {
  const name = nameOf(row.job)
  const [model, setModel] = useState(row.model)
  const [fallback, setFallback] = useState(row.fallback ?? '')
  const [localOnly, setLocalOnly] = useState(row.localOnly)
  const { busy, problem, submit } = useSubmit()
  const act = (work: () => Promise<string | null>) =>
    submit(async () => {
      const refused = await work()
      if (!refused) onChanged()
      return refused
    })
  // A cloud model the price table does not list, and no Full Member has said to count at the dearest rate (review finding 5).
  const unpriced = [model.trim(), fallback.trim()].filter((name) => {
    const provider = providers.find((p) => p.name === name.split(':')[0])
    return name.includes(':') && provider && !provider.local && !prices.listed.includes(name) && !prices.dearest.includes(name)
  })
  const trial = row.trial
  return (
    <View role="group" aria-label={`${name} model`} style={{ gap: 8, borderTopWidth: 1, paddingTop: 12 }}>
      <Text accessibilityRole="header">{name}</Text>
      {row.localOrNothing && <Body>{`${name} reads personal mail, so it only ever uses a local model: with a cloud model chosen, it asks none.`}</Body>}
      {row.evaluated && <Body>{`A new model is first tried on a made-up family’s questions, alone, and used only once you have seen its score and confirmed it. A try may spend up to ${dollars(trialLimitMicros)}, and never more than is left under the cap. While ${name} is local-only no cloud model is tried: turn local-only off first, on its own.`}</Body>}
      <Field label={`${name}: model, written provider:model`} value={model} onChangeText={setModel} autoCapitalize="none" autoCorrect={false} />
      <Toggle label={`${name}: local models only`} value={localOnly} onChange={setLocalOnly} />
      <Field label={`${name}: fallback model, empty for none`} value={fallback} onChangeText={setFallback} autoCapitalize="none" autoCorrect={false} />
      {unpriced.map((model) => (
        <View key={model} style={{ gap: 8 }}>
          <Body>{`${model} is not in the price table, so its cost cannot be known. It can be used only if it is counted at the dearest rate${prices.unlisted ? `, $${prices.unlisted.input} a million tokens in and $${prices.unlisted.output} out` : ''}, which may count more than it costs.`}</Body>
          <Button label={`Count ${model} at the dearest rate`} onPress={() => act(() => calls.priceAtDearest(model))} disabled={busy} />
        </View>
      ))}
      <Button label={`Save ${name}`} onPress={() => act(() => calls.save(row.job, { model: model.trim(), localOnly, fallback: fallback.trim() || null }))} disabled={busy} />
      <Problem>{problem}</Problem>
      {trial && (
        <View role="group" aria-label={`${name}: models being tried`} style={{ gap: 8 }}>
          {trial.results.map((tried) => (
            <Body key={tried.model}>{tried.failed ? `${tried.model}: not scored. ${tried.failed} Cost about ${dollars(tried.costMicros)}.` : `${tried.model}: answered ${tried.passed} of ${tried.total} eval questions right. Cost about ${dollars(tried.costMicros)}.`}</Body>
          ))}
          {trial.state === 'running' && (
            <>
              <Body>{`Trying ${[trial.model, trial.fallback].filter((m) => m !== null && m !== row.model && m !== row.fallback).join(' and ')} on the made-up family’s questions before it is used, spending up to ${dollars(trial.allowanceMicros)}. ${name} keeps ${row.model} until you confirm.`}</Body>
              <Button label="Check again" onPress={onChanged} />
              <Button label="Cancel the eval" onPress={() => act(() => calls.cancel(row.job, trial.run))} disabled={busy} />
            </>
          )}
          {trial.state === 'scored' && (
            <>
              <Button label={`Use ${trial.model}${trial.fallback ? ` with ${trial.fallback} as fallback` : ''} for ${name}`} onPress={() => act(() => calls.confirm(row.job, trial.run))} disabled={busy} />
              <Button label={`Keep ${row.model}`} onPress={() => act(() => calls.cancel(row.job, trial.run))} disabled={busy} />
            </>
          )}
          {(trial.state === 'failed' || trial.state === 'expired') && (
            <>
              <Text accessibilityRole="alert">{trial.message}</Text>
              <Button label="Dismiss" onPress={() => act(() => calls.cancel(row.job, trial.run))} disabled={busy} />
            </>
          )}
        </View>
      )}
    </View>
  )
}

/**
 * Home's and Notifications' word on AI spending, for a Full Member: at 80% of the cap, and once it is reached (ASK-24). It
 * looks again when the app comes back to the front and when this screen changes anything (review finding 15).
 */
export function SpendNotice({ load }: { load: () => Promise<Usage> }) {
  const [usage, setUsage] = useState<Usage>()
  useEffect(() => {
    const look = () => {
      load().then(setUsage, () => setUsage(undefined))
    }
    look()
    watchers.add(look)
    const front = AppState.addEventListener('change', (state) => {
      if (state === 'active') look()
    })
    return () => {
      watchers.delete(look)
      front.remove()
    }
  }, [load])
  if (!usage || (!usage.reached && !usage.nearCap)) return null
  return (
    <View role="group" aria-label="AI spending" style={{ gap: 8 }}>
      <Body>
        {usage.reached
          ? `This month’s AI spending cap of ${dollars(usage.capMicros)} is reached. No cloud model is asked until next month or a higher cap: whatever is set to a cloud model waits, and local models keep working.`
          : `AI spending this month is at 80% or more of the ${dollars(usage.capMicros)} cap.`}
      </Body>
      <Link href="/manage/ai-models" accessibilityLabel="Open AI models">
        <Body>Open AI models</Body>
      </Link>
    </View>
  )
}

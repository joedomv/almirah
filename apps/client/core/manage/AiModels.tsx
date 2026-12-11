import { Link } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import type { ModelCalls, ModelSettings, Usage } from '../api'
import { Body, Button, Field, Problem, Screen, Toggle, useNewest, useSubmit } from '../ui'
import { ProviderKeys } from './ProviderKeys'

// Manage → AI models (ASK-20 to ASK-24): a row for each job the server lists, this month's spend against the cap, and the
// provider keys. Full Members only (the route wraps it in FullOnly, and the server refuses anyone else).

const JOB_NAMES: Record<string, string> = { ask: 'Ask', categorise: 'Categorise', discovery: 'Discovery', 'parse-fallback': 'Parse fallback', eval: 'Eval runs' }
const nameOf = (job: string) => JOB_NAMES[job] ?? job
/** Spend is counted in millionths of a US dollar. */
const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`

type Row = ModelSettings['jobs'][number]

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
          <JobRow key={`${row.job} ${row.model} ${row.fallback} ${row.localOnly}`} row={row} calls={calls} onChanged={reload} />
        ))}
        <ProviderKeys />
      </Screen>
    </ScrollView>
  )
}

/** This month's spend against the cap, per job, and the cap itself (ASK-24). */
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
      <Body>{`This month (${usage.month}): ${dollars(usage.spentMicros)} of the ${dollars(usage.capMicros)} cap.`}</Body>
      {Object.entries(usage.byJob).map(([job, micros]) => (
        <Body key={job}>{`${nameOf(job)}: ${dollars(micros)}`}</Body>
      ))}
      <Body>{`These are estimates, worked out from what each provider says a call used and a price table last updated on ${usage.pricesUpdated}. Your provider’s bill is the true figure.`}</Body>
      <Body>At 80% of the cap every Full Member is told. At the cap no cloud model is asked until next month or a higher cap: Ask is refused, other jobs wait, and local models keep working.</Body>
      <Field label="Monthly cap, in US dollars" value={cap} onChangeText={setCap} keyboardType="decimal-pad" />
      <Button label="Save the cap" onPress={save} disabled={busy} />
      <Problem>{problem}</Problem>
    </View>
  )
}

/** One job's model, local-only switch and fallback, and a model waiting on its eval (ASK-20 to ASK-23). */
function JobRow({ row, calls, onChanged }: { row: Row; calls: ModelCalls; onChanged: () => void }) {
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
  const trial = row.trial
  return (
    <View role="group" aria-label={`${name} model`} style={{ gap: 8, borderTopWidth: 1, paddingTop: 12 }}>
      <Text accessibilityRole="header">{name}</Text>
      {row.localOrNothing && <Body>{`${name} reads personal mail, so it only ever uses a local model: with a cloud model chosen, it asks none.`}</Body>}
      {row.evaluated && <Body>A new model is first tried on a made-up family’s questions, and used only once you have seen its score and confirmed it.</Body>}
      <Field label={`${name}: model, written provider:model`} value={model} onChangeText={setModel} autoCapitalize="none" autoCorrect={false} />
      <Toggle label={`${name}: local models only`} value={localOnly} onChange={setLocalOnly} />
      <Field label={`${name}: fallback model, empty for none`} value={fallback} onChangeText={setFallback} autoCapitalize="none" autoCorrect={false} />
      <Button label={`Save ${name}`} onPress={() => act(() => calls.save(row.job, { model: model.trim(), localOnly, fallback: fallback.trim() || null }))} disabled={busy} />
      <Problem>{problem}</Problem>
      {trial?.state === 'running' && (
        <>
          <Body>{`Trying ${trial.model} on the made-up family’s questions before it is used. ${name} keeps ${row.model} until you confirm.`}</Body>
          <Button label="Check again" onPress={onChanged} />
          <Button label="Cancel the eval" onPress={() => act(() => calls.cancel(row.job))} disabled={busy} />
        </>
      )}
      {trial?.state === 'scored' && (
        <>
          <Body>{`${trial.model} answered ${trial.passed} of ${trial.total} eval questions right. The eval cost about ${dollars(trial.costMicros)}.`}</Body>
          <Button label={`Use ${trial.model} for ${name}`} onPress={() => act(() => calls.confirm(row.job))} disabled={busy} />
          <Button label={`Keep ${row.model}`} onPress={() => act(() => calls.cancel(row.job))} disabled={busy} />
        </>
      )}
      {trial?.state === 'failed' && (
        <>
          <Text accessibilityRole="alert">{trial.message}</Text>
          <Button label="Dismiss" onPress={() => act(() => calls.cancel(row.job))} disabled={busy} />
        </>
      )}
    </View>
  )
}

/** Home's and Notifications' word on AI spending, for a Full Member: at 80% of the cap, and once it is reached (ASK-24). */
export function SpendNotice({ load }: { load: () => Promise<Usage> }) {
  const [usage, setUsage] = useState<Usage>()
  useEffect(() => {
    load().then(setUsage, () => setUsage(undefined))
  }, [load])
  if (!usage) return null
  const reached = usage.spentMicros >= usage.capMicros
  if (!reached && usage.spentMicros < usage.capMicros * 0.8) return null
  return (
    <View role="group" aria-label="AI spending" style={{ gap: 8 }}>
      <Body>
        {reached
          ? `This month’s AI spending cap of ${dollars(usage.capMicros)} is reached. Cloud models are not asked until next month or a higher cap; Ask is refused, and local models keep working.`
          : `AI spending this month is at ${Math.floor((usage.spentMicros / usage.capMicros) * 100)}% of the ${dollars(usage.capMicros)} cap.`}
      </Body>
      <Link href="/manage/ai-models" accessibilityLabel="Open AI models">
        <Body>Open AI models</Body>
      </Link>
    </View>
  )
}

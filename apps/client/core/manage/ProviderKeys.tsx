import { useEffect, useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import { api } from '../api'
import { useLocked } from '../ui'

const providers = [
  { name: 'anthropic-api-key', label: 'Anthropic' },
  { name: 'openai-api-key', label: 'OpenAI' },
] as const

/** Manage → AI models: set a provider key. A key is never shown again, only whether it is set (OPS-11). */
export function ProviderKeys() {
  const { set, failed, saved } = useSetKeys()

  return (
    <View style={{ flex: 1, padding: 16, gap: 16 }}>
      <Text accessibilityRole="header">Provider keys</Text>
      <Text>A key is saved encrypted and is never shown again. To change one, save a new one over it.</Text>
      {failed && <Text accessibilityRole="alert">Could not load which keys are set.</Text>}
      {providers.map((provider) => (
        <ProviderKey
          key={provider.name}
          {...provider}
          status={set === undefined ? '…' : set.includes(provider.name) ? 'Set' : 'Not set'}
          onSaved={() => saved(provider.name)}
        />
      ))}
    </View>
  )
}

/** Which Almirah keys are set (never their values), and a way to note one just saved. */
function useSetKeys() {
  const [set, setSet] = useState<string[]>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    api().api.secrets
      .$get()
      .then((res) => res.json())
      .then((body) => setSet(body.set))
      .catch(() => setFailed(true))
  }, [])
  return { set, failed, saved: (name: string) => setSet((names) => [...(names ?? []), name]) }
}

/**
 * Manage → Sources: the self-hoster's own Tiingo key for US prices (HLD-14). Tiingo is the one market data feed told what the
 * family holds, so the screen says so where the key is set.
 */
export function TiingoKey() {
  const { set, failed, saved } = useSetKeys()
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header">US prices</Text>
      <Text>Tiingo is asked for the prices of each US share or fund the family holds, one ticker at a time, with this key, from 1 January of the year it was first held: so Tiingo learns which US tickers are held, and that year. Every other price comes from whole public files fetched every day, which say nothing about what is held. Without a key, US holdings are valued from their last statement.</Text>
      {failed && <Text accessibilityRole="alert">Could not load whether the key is set.</Text>}
      <ProviderKey name="tiingo-api-key" label="Tiingo" status={set === undefined ? '…' : set.includes('tiingo-api-key') ? 'Set' : 'Not set'} onSaved={() => saved('tiingo-api-key')} />
    </View>
  )
}

function ProviderKey(props: { name: (typeof providers)[number]['name'] | 'tiingo-api-key'; label: string; status: string; onSaved: () => void }) {
  const [value, setValue] = useState('')
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')

  async function save() {
    setState('saving')
    try {
      const res = await api().api.secrets[':name'].$put({ param: { name: props.name }, json: { value } })
      if (!res.ok) throw new Error()
      setValue('')
      setState('saved')
      props.onSaved()
    } catch {
      setState('failed')
    }
  }

  // Offline nothing can be saved (APP-20).
  const offline = useLocked()
  const disabled = value === '' || state === 'saving' || offline
  return (
    <View role="group" aria-label={`${props.label} key`} style={{ gap: 8 }}>
      <Text>{props.label}</Text>
      <Text>{props.status}</Text>
      <TextInput
        accessibilityLabel={`New ${props.label} key`}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        value={value}
        onChangeText={setValue}
        style={{ borderWidth: 1, padding: 8 }}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Save ${props.label} key`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={save}
        style={{ borderWidth: 1, padding: 8, alignSelf: 'flex-start' }}
      >
        <Text>{state === 'saving' ? 'Saving…' : 'Save'}</Text>
      </Pressable>
      {state === 'saved' && <Text accessibilityLiveRegion="polite">Saved.</Text>}
      {state === 'failed' && <Text accessibilityRole="alert">Could not save the key. Try again.</Text>}
    </View>
  )
}

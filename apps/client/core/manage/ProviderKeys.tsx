import { useEffect, useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import { api } from '../api'
import { useOffline } from '../ui'

const providers = [
  { name: 'anthropic-api-key', label: 'Anthropic' },
  { name: 'openai-api-key', label: 'OpenAI' },
] as const

/** Manage → AI models: set a provider key. A key is never shown again, only whether it is set (OPS-11). */
export function ProviderKeys() {
  const [set, setSet] = useState<string[]>()
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    api().api.secrets
      .$get()
      .then((res) => res.json())
      .then((body) => setSet(body.set))
      .catch(() => setFailed(true))
  }, [])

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
          onSaved={() => setSet((names) => [...(names ?? []), provider.name])}
        />
      ))}
    </View>
  )
}

function ProviderKey(props: { name: (typeof providers)[number]['name']; label: string; status: string; onSaved: () => void }) {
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
  const offline = useOffline() !== null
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

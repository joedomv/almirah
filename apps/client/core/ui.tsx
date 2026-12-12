import { useCallback, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Platform, Pressable, Text, TextInput, View, type TextInputProps, type TextStyle } from 'react-native'
import { offline, onOffline } from './copy'
import { useSignedIn } from './shell/session'

// APP-23: text follows the reader's text size. iOS scales points by itself; the web needs rem.
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- react-native-web takes a rem string where React Native's types say number
export const size = (rem: number) => (Platform.OS === 'web' ? `${rem}rem` : rem * 16) as number

const text: TextStyle = { fontSize: size(1) }

export function Screen({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <View style={{ flex: 1, padding: 24, gap: 16, width: '100%', maxWidth: 480, alignSelf: 'center' }}>
      <Text accessibilityRole="header" style={{ fontSize: size(1.75), fontWeight: 'bold' }}>
        {title}
      </Text>
      {children}
    </View>
  )
}

export function Body({ children }: { children: ReactNode }) {
  return <Text style={text}>{children}</Text>
}

/** A text box with a visible label, which is also what a screen reader says. */
export function Field({ label, ...input }: { label: string } & TextInputProps) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={text} aria-hidden>
        {label}
      </Text>
      <TextInput accessibilityLabel={label} style={[text, { borderWidth: 1, borderRadius: 6, padding: 10 }]} {...input} />
    </View>
  )
}

/** Null while the server is reached; offline, when the copy shown was last updated, if it is shown (APP-19). */
export const useOffline = (): { updated: number | null } | null => useSyncExternalStore(onOffline, offline)

/** Whether changes are locked here: offline, on a signed-in screen (APP-20). Sign-in itself never is. */
export function useLocked(): boolean {
  const offline = useOffline()
  const signedIn = useSignedIn()
  return offline !== null && signedIn
}

const OFFLINE_HINT = 'Offline: nothing can be changed until the server can be reached.'

/**
 * A button. Offline it is disabled (APP-20), unless it `worksOffline`: it changes nothing on the server, or only this device (signing out).
 */
export function Button({ label, onPress, disabled: refused, worksOffline = false }: { label: string; onPress: () => void; disabled?: boolean; worksOffline?: boolean }) {
  const offline = useLocked()
  const disabled = refused || (offline && !worksOffline)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      // VoiceOver says why it cannot be used (#63 review finding 6).
      accessibilityHint={offline && !worksOffline ? OFFLINE_HINT : undefined}
      disabled={disabled}
      onPress={onPress}
      style={{ borderWidth: 2, borderRadius: 6, padding: 12, alignItems: 'center', opacity: disabled ? 0.5 : 1 }}
    >
      <Text style={[text, { fontWeight: 'bold' }]}>{label}</Text>
    </Pressable>
  )
}

/**
 * What a button does when it talks to the server: `submit(work)` sets `busy` while `work` runs, then `problem` to
 * what it resolved to (null when it worked). If `work` throws, such as on a lost connection, that is said in words,
 * and the button can be pressed again. Nothing it starts is left unhandled.
 */
export function useSubmit() {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const submit = (work: () => Promise<string | null>): void => {
    setBusy(true)
    setProblem(null)
    work()
      .finally(() => setBusy(false))
      .then(setProblem, () => setProblem('The server could not be reached. Try again.'))
  }
  return { busy, problem, setProblem, submit }
}

/**
 * For a screen that loads more than once: `newest(answer, keep, fail)` passes on an answer only if no later load has
 * started since, so a slow, older answer that finishes last never replaces a newer one.
 */
export function useNewest() {
  const latest = useRef(0)
  return useCallback(<T,>(answer: Promise<T>, keep: (value: T) => void, fail: () => void): void => {
    const mine = ++latest.current
    answer.then(
      (value) => void (mine === latest.current && keep(value)),
      () => void (mine === latest.current && fail()),
    )
  }, [])
}

/** A problem, said in words and announced by screen readers: never colour alone (APP-23). */
export function Problem({ children }: { children: string | null }) {
  if (!children) return null
  return (
    <Text accessibilityRole="alert" style={text}>
      Not done: {children}
    </Text>
  )
}

/** One choice out of a few. The chosen one is marked with a filled dot, never colour alone (APP-23). */
export function Choice<T extends string>({ label, options, value, onChange }: { label: string; options: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void }) {
  return (
    <View role="radiogroup" aria-label={label} style={{ gap: 4 }}>
      <Text style={text} aria-hidden>
        {label}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {options.map((option) => {
          const chosen = option.value === value
          return (
            <Pressable
              key={option.value}
              role="radio"
              aria-checked={chosen}
              accessibilityLabel={option.label}
              onPress={() => onChange(option.value)}
              style={{ borderWidth: chosen ? 2 : 1, borderRadius: 6, padding: 8 }}
            >
              <Text style={[text, { fontWeight: chosen ? 'bold' : 'normal' }]}>
                <Text aria-hidden>{chosen ? '◉ ' : '○ '}</Text>
                {option.label}
              </Text>
            </Pressable>
          )
        })}
      </View>
    </View>
  )
}

/** An on-or-off setting, shown as a ticked or empty box with its name (APP-23). */
export function Toggle({ label, value, onChange, disabled: refused }: { label: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  // Offline a switch is disabled too: some save as soon as they are switched (APP-20).
  const offline = useLocked()
  const disabled = refused || offline
  return (
    <Pressable role="switch" aria-checked={value} aria-disabled={disabled} disabled={disabled} accessibilityLabel={label} onPress={() => onChange(!value)} style={{ padding: 8 }}>
      <Text style={text}>
        <Text aria-hidden>{value ? '☑ ' : '☐ '}</Text>
        {label}
      </Text>
    </Pressable>
  )
}

/** HH-26: said wherever a Member marks something Private (APP-17). */
export const PRIVATE_MEANS = "Private hides this from other Members in Almirah. It doesn't hide it from whoever runs the server."

/** APP-16: the lock mark a Private record carries wherever it appears. */
export function Lock() {
  return (
    <Text role="img" aria-label="Private" style={text}>
      {'\u{1F512} '}
    </Text>
  )
}

/** APP-10: said beside a total or list that leaves out something this Viewer cannot see. */
export function AsVisibleToYou({ when }: { when: boolean }) {
  return when ? <Body>As visible to you</Body> : null
}

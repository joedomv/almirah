import type { ReactNode } from 'react'
import { Platform, Pressable, Text, TextInput, View, type TextInputProps, type TextStyle } from 'react-native'

// APP-23: text follows the reader's text size. iOS scales points by itself; the web needs rem.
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

export function Button({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{ borderWidth: 2, borderRadius: 6, padding: 12, alignItems: 'center', opacity: disabled ? 0.5 : 1 }}
    >
      <Text style={[text, { fontWeight: 'bold' }]}>{label}</Text>
    </Pressable>
  )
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

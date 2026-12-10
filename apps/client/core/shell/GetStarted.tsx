import { Link } from 'expo-router'
import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import type { Onboarding, OnboardingCalls } from '../api'
import { Body, Button, Problem, size } from '../ui'

/**
 * The "Get started" card (APP-24, APP-25). On Home (`home`) it shows while a step is left to do and the Member has not
 * dismissed it; Manage → Get started always shows it and can bring it back. Each step only links to the screen that does it.
 */
export function GetStarted({ calls, home = false }: { calls: OnboardingCalls; home?: boolean }) {
  const [card, setCard] = useState<Onboarding>()
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    calls.load().then(setCard, () => setProblem('Get started could not be loaded.'))
  }, [calls])
  const change = (patch: Parameters<OnboardingCalls['change']>[0]) => {
    setProblem(null)
    calls.change(patch).then(setCard, (e: unknown) => setProblem(e instanceof Error && e.message ? e.message : 'The server could not be reached. Try again.'))
  }
  if (home && !card?.show) return <Problem>{problem}</Problem>
  const skipped = card?.steps.filter((step) => step.state === 'skipped').map((step) => step.key) ?? []
  return (
    <View style={{ borderWidth: 1, borderRadius: 8, padding: 16, gap: 8 }}>
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        Get started
      </Text>
      <View role="list" aria-label="Get started" style={{ gap: 12 }}>
        {card?.steps.map((step) => (
          <View role="listitem" key={step.key} style={{ gap: 4 }}>
            {/* The state is in the words and the mark, never colour alone (APP-23). */}
            <Link href={step.href} accessibilityLabel={`${step.title}: ${step.state}`}>
              <Body>{`${step.state === 'done' ? '✓' : step.state === 'skipped' ? '–' : '○'} ${step.title} (${step.state})`}</Body>
            </Link>
            <Body>{step.detail}</Body>
            {/* APP-25, APP-26: backups is the one step that cannot be skipped. */}
            {step.state === 'to do' && step.key !== 'backups' && <Button label={`Skip ${step.title}`} onPress={() => change({ skipped: [...skipped, step.key] })} />}
            {step.state === 'skipped' && <Button label={`Undo skipping ${step.title}`} onPress={() => change({ skipped: skipped.filter((key) => key !== step.key) })} />}
          </View>
        ))}
      </View>
      {card && !card.dismissed && <Button label="Dismiss Get started" onPress={() => change({ dismissed: true })} />}
      {card?.dismissed && <Button label="Show Get started on Home" onPress={() => change({ dismissed: false })} />}
      <Problem>{problem}</Problem>
    </View>
  )
}

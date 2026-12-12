import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { api } from '../../core/api'
import { Body } from '../../core/ui'

interface Failing {
  feed: string
  words: string
  since: string
}

/**
 * Notifications, for a Full Member (HLD-31): each market data feed that has failed on three days in a row, in words. Nothing
 * while every feed answers, or when the list cannot be had (Status shows the failed job itself).
 */
export function PriceFeedNotice() {
  const [failing, setFailing] = useState<Failing[]>([])
  useEffect(() => {
    api()
      .api.finance.prices.feeds.$get()
      .then(async (res) => (res.ok ? (await res.json()).failing : []))
      .then(setFailing, () => setFailing([]))
  }, [])
  if (!failing.length) return null
  return (
    <View role="list" aria-label="Market data feeds failing" style={{ gap: 4 }}>
      {failing.map((feed) => (
        <View role="listitem" key={feed.feed}>
          <Body>{`${feed.words} could not be fetched since ${feed.since}. Holdings it prices keep their last value and are marked as having no current price.`}</Body>
        </View>
      ))}
    </View>
  )
}

import type { HomeArea } from '../core/shell/Home'
import { FinanceCard } from './finance/FinanceCard'

/** The compiled-in Areas, as Home shows them (APP-18, ADR 0009). A new Area adds its line here. */
export const areas: readonly HomeArea[] = [{ name: 'Finance', Card: FinanceCard }]

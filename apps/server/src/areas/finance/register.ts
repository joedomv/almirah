import type { Core } from '../../core/core.ts'
import { billsDaily, BILLS_EVERY_MS } from './bills-daily.ts'
import { asking } from './ask-tools.ts'
import { categoriseRun } from './categorise-job.ts'
import { capturing, confirmAccounts } from './proposed.ts'
import { crossChecked } from './cross-check.ts'
import { questioned } from './questions.ts'
import { routes } from './routes.ts'
import { investing } from './us-stocks.ts'
import { casStatements } from './statements/holdings.ts'
import { readStatements, registerStatementReader, STATEMENTS_EVERY_MS } from './statements/statements.ts'
import { BALANCE_CHECKS_EVERY_MS, balanceChecks, bankStatementReaders } from './statements/reading.ts'
import { tables, type Tables } from './schema/tables.ts'
import { MARKET_EVERY_MS, MARKET_TABLES, marketRun } from './prices/market.ts'
import { storedValues, VALUES_EVERY_MS } from './prices/values-job.ts'

export { migrations } from './schema/migrations.ts'

/** The Finance Area's one entry (ADR 0009): declares its tables and its rules, and returns its routes, mounted at `/api/finance`. */
export function register(core: Core) {
  core.declare(tables)
  // CAT-13: what the inbox's Member is asked about the payments a batch of their mail made, worked out once for the batch.
  core.captures({ ...capturing, settled: (write) => questioned(write, core.today()) })
  // HLD-7: INDmoney's US stock emails, as investment Transactions.
  core.captures(investing)
  // CAT-2, CAT-7, CAT-8: the model step, hourly, with its own model setting (ASK-20).
  core.modelJob('categorise', categoriseRun(core.today))
  // CAT-17, CAT-18, CAT-20, CAT-29: suggesting Bills and starting their next Cycles, daily, as each Member.
  core.memberJob('bills-daily', BILLS_EVERY_MS, billsDaily(core.today))
  // HLD-8, HLD-10: the one statements job: each new PDF Document, as its Owner, offered to each kind of statement in turn.
  registerStatementReader(casStatements)
  // TXN-25, TXN-26: a reader for each bank and card statement format.
  for (const reader of bankStatementReaders(core.today)) registerStatementReader(reader)
  // TXN-24: balance checks that waited on Review, caught up however its rows left it.
  core.memberJob('statement-balances', BALANCE_CHECKS_EVERY_MS, balanceChecks)
  core.memberJob('statements', STATEMENTS_EVERY_MS, readStatements(core))
  // HLD-11 to HLD-15, HLD-33: the day's prices and rates, once a day, for the Instruments held; then their history.
  core.almirahJob<Tables>('market-prices', MARKET_EVERY_MS, MARKET_TABLES, marketRun(core.today, core.now))
  // HLD-22, HLD-32: each Account's value for each day, stored, and worked out again from any day a fact behind it changed.
  core.memberJob('account-values', VALUES_EVERY_MS, storedValues(core.today, core.homeCurrency))
  // OPS-35: Status shows the day of the newest price of anything the Viewer sees held, never one only a hidden Holding explains.
  core.latestPrices<Tables>(async (scoped) => (await scoped.selectFrom('price').select((eb) => eb.fn.max('on_date').as('day')).where('instrument_id', 'in', scoped.selectFrom('holding').select('instrument_id')).executeTakeFirst())?.day ?? null)
  // ASK-5: the spending tool Ask may call, and the records Ask about this starts from.
  core.ask(asking(core))
  // HLD-24 to HLD-28: each connected Member's INDmoney holdings, compared daily as that Member.
  core.crossCheck(crossChecked(core))
  // APP-24: "Confirm Accounts" on the Get started card.
  core.gettingStarted(confirmAccounts)
  return routes(core)
}

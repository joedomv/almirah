import type { Core } from '../../core/core.ts'
import { billsDaily, BILLS_EVERY_MS } from './bills-daily.ts'
import { asking } from './ask-tools.ts'
import { categoriseRun } from './categorise-job.ts'
import { capturing, confirmAccounts } from './proposed.ts'
import { questioned } from './questions.ts'
import { routes } from './routes.ts'
import { casStatements } from './statements/holdings.ts'
import { readStatements, registerStatementReader, STATEMENTS_EVERY_MS } from './statements/statements.ts'
import { BALANCE_CHECKS_EVERY_MS, balanceChecks, bankStatementReaders } from './statements/reading.ts'
import { tables } from './schema/tables.ts'

export { migrations } from './schema/migrations.ts'

/** The Finance Area's one entry (ADR 0009): declares its tables and its rules, and returns its routes, mounted at `/api/finance`. */
export function register(core: Core) {
  core.declare(tables)
  // CAT-13: what the inbox's Member is asked about the payments a batch of their mail made, worked out once for the batch.
  core.captures({ ...capturing, settled: (write) => questioned(write, core.today()) })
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
  // ASK-5: the spending tool Ask may call, and the records Ask about this starts from.
  core.ask(asking(core))
  // APP-24: "Confirm Accounts" on the Get started card.
  core.gettingStarted(confirmAccounts)
  return routes(core)
}

# Spec: Holdings and net worth

**Status:** approved by the owner on 2026-12-09. Decisions come from [ADR 0003](../adr/0003-finance-data-model.md) and [ADR 0005](../adr/0005-v1-capture-sources.md). Sources of data are in [`research/indian-investments.md`](../../research/indian-investments.md), [`research/us-stocks-fx.md`](../../research/us-stocks-fx.md), [`research/parsers.md`](../../research/parsers.md) and [`research/indmoney.md`](../../research/indmoney.md).

## Purpose

Show what the family owns and owes, what it is worth today and over time, and how its investments have done, with INDmoney as an independent check.

## Scope

- **In:** Instruments, Holdings, CAS and US broker statements, investment Transactions, prices and exchange rates, valuation, returns, net worth, the INDmoney Cross-check.
- **Out:** bank and card Accounts' Transactions (see *Accounts and Transactions*), Gmail and uploads (see *Sources and capture*), planning and tax.

## Requirements

### Instruments and Holdings

- **HLD-1** An Instrument is a stock, an ETF, a mutual fund scheme or a bond. It has an ISIN where one exists, otherwise a ticker and exchange, plus a name, an asset class and a currency.
- **HLD-2** A Holding is a number of units of one Instrument in one investment Account on one date. A mutual fund Holding also carries its folio number.
  (Built as, #56: units are kept exactly as the statement prints them, as text, so none is rounded. Each Holding keeps its own statement's label for the Instrument, shown to whoever sees the Holding; the shared Instrument keeps only the ISIN and a name taken from that label when it has the shape of a security's name (letters, digits, spaces and a few marks, at most 120 characters), else the ISIN, until #57 names Instruments from public data. A Holding also keeps the value its statement states (HLD-30) and, for a folio, the amount the statement says was invested: a CDSL CAS prints a "Cumulative Amount Invested" column the spec had not expected. That amount is shown, never used for a return (HLD-17).)
- **HLD-3** All of a Person's mutual funds sit in one investment Account. Their demat holdings sit in one Account per depository account.
  (Built as, #56: a demat account's Account is found by its BO ID, kept as an identifier of type `demat`, and named "<DP name> demat"; the mutual fund Account, "Mutual funds", by any of its folios, kept as identifiers of type `folio`. Both are the statement's Owner's own; a new one takes its Document's Owner and Private flag. An Account is made only to hold something: a demat account the CAS lists as holding nothing, or a CAS with no folios, makes none.)
- **HLD-4** Each statement adds a dated set of Holdings. Earlier sets are kept as history.
  (Built as, #56: each set is a Holding set: one statement's Holdings in one Account on one day, with the value it states, the Balance snapshot of source `statement` it wrote, the Document it came from, the depository's statement id and the file's hash. A set may be empty: a CAS with no folios records the fund Account as holding nothing that day. Net worth counts the Account at the stated value until prices arrive (#57). The same statement (same statement id, or same file) is never read twice, wherever its Accounts are now. Another statement for a day an Account already has is not put over it: its Owner is asked (`finance.statement-conflict`), and placing it replaces that day's set and only the Balance snapshot that set wrote.)

### Statements

- **HLD-5** A depository CAS (NSDL or CDSL) gives Holdings for demat securities and mutual fund folios.
  (Built as, #56: CDSL only. NSDL's CAS is not built, as no real one has been seen; its reader goes beside CDSL's in `areas/finance/statements/cas.ts`. A CAS is read whole or not at all: every ISIN's check digit; every ISIN in a table belongs to a row with all its figures; a row that holds no units is worth nothing; each row's units at its price against its value; amounts and totals worked out exactly, and none past what a number holds exactly; each demat account printed once; every section valued on the statement's last day; each demat account's holdings against its "Portfolio Value", the folios against their "Grand Total", and all of them against the statement's grand total. Rows are matched to their lines in one pass. Holdings are grouped by what the Instrument is, from its ISIN: `INF` a fund or ETF, `INE` with security type 01 a share, `IN0` a government bond, anything else other; on the real statement this gave the same totals as the CAS's own Equity, Mutual Funds Held in Demat Form and Others. It is not exposure by asset class: an equity ETF is a fund here.)
- **HLD-6** A CAMS or KFintech detailed CAS gives investment Transactions (purchase, SIP, redemption, switch, dividend) for mutual funds.
- **HLD-7** A US broker's monthly statement, uploaded by a Member, gives Holdings and trades for US stocks.
- **HLD-8** CAS parsing is a TypeScript port of casparser on a PDFium build that opens encrypted PDFs. Each statement type has a made-up fixture.
  (Built as, #56: on pdf.js (unpdf), which the Almirah already uses and which opens RC4 and AES PDFs, inside the PDF child process with its memory and time limits (CAP-30), so no PDFium build is added. One extraction per Document gives every reader both shapes: each page's pieces of text with their positions (`{ x, y, text }`, points from the page's bottom left) and the same pieces merged in reading order. The reply is capped at 16 MB of text; past it, neither is sent. The password never leaves the Documents module. The fixture is a made-up CAS laid out where CDSL prints each piece.)
- **HLD-9** A statement belongs to the Person whose PAN, or whose inbox, it came from. The PAN is stored as a secret, never on the Person.
  (Built as, #56: a statement belongs to its Document's Owner: the inbox's Person, or the Member who uploaded it. A CAS uploaded by hand whose holder is not that Person (every word of the Person's name among the holder's) is not read until its uploader says it is theirs (`finance.statement-holder`). A CDSL CAS's password is the first holder's PAN in capitals, so the PAN is kept only as that Person's PDF password secret (CAP-31); the PAN printed in the CAS is not read into any record.)
- **HLD-10** A statement no parser can read is kept as a Document and raises a Review item.
  (Built as, #56: the one `statements` job, every 5 minutes, takes each Member's open PDF Documents not read yet, as that Member: one extraction, then each registered reader (`registerStatementReader`) is asked in turn whether it knows the Document, and the first that does reads it. A Document no reader knows is left as it was, still new, with no Review item, for a reader added later. One a reader knows but cannot read raises `finance.statement-unread` for its Owner, who can have it read again or dismiss it. A failure stays with its Document: the others are still read. A statement goes on an existing Account only when everyone who sees the Account sees the Document (ADR 0003); otherwise nothing is written and its Owner is asked (`finance.statement-private`), and may place it there anyway. Making a Document Private after it has been read does not hide what it put on an Account others see.)

### Prices and exchange rates

- **HLD-11** Once a day the Almirah fetches: AMFI's NAV file; NSE and BSE daily price files; NPS Trust's NAV file; Tiingo end-of-day prices for the US tickers held; the RBI reference rate for USD/INR.
  (Built as, #57, after review: one Almirah job, `market-prices`, every 24 hours. It has no Viewer: it reads and writes only the tables it names (Instruments, prices, rates, feeds' days and state; ADR 0004). **Nothing it asks says what is held:** every public file is fetched each day whether or not anything is held; history is asked over a fixed window, from 1 January of last year, whoever holds what since when; files are filtered on the server. NSE and BSE give one closing-price file per trading day, AMFI one NAV report per day: each day since the last file a feed gave (at most ten days back), and a past weekday with no file is that feed's holiday. Only the documented no-data answer is a holiday: NSE's 404, BSE's no-file page, AMFI's header with no rows (AMFI publishes some NAVs even on 25 December); any other unreadable reply is a failure, except for today's file, which may not be out yet (AMFI then answers with its web page, seen 2026-12-11) and is asked again the next day. Rows dated another day than the one asked, or after today, are refused. NPS Trust publishes only its latest file. Each feed is tried once a day; a run stops after five minutes, within the job runner's lease, and the next carries on. Each feed is one adapter (`areas/finance/prices/`) with a made-up sample in its real layout; a reply is read whole within 8 MB and 60 seconds, over https, a redirect followed only on the same host; a row without its shape is skipped and counted. Checked against the real files on 2026-12-11: AMFI, NSE (with the server's own User-Agent), NPS Trust, RBI, FBIL (four business days behind RBI) and the ECB's whole-history archive were reached and read. **BSE cannot be read by the server as it stands**: since 2026-12-11 it answers with a header Node's HTTP parser refuses, files included, so every BSE request fails and BSE is shown as a failing feed; NSE and AMFI cover most holdings, and an Instrument only BSE lists is valued from its statement and tagged "valued from statement" (HLD-30). No lenient parser is used. **Tiingo is unverified**: it refuses requests without a key, and the Almirah has none; its adapter follows Tiingo's documented layout. `MARKET_DATA=off` in `.env` turns every one of these requests off; the README lists each host.)
- **HLD-12** Only prices for Instruments the Almirah holds are stored, with their date.
  (Built as, #57: an Instrument is priced by the first feed that lists it, NSE before BSE before AMFI, and keeps that feed. Prices are kept only for Instruments some Holding names. The feed's public name replaces the statement's label as the Instrument's name, shown for every Holding of it, when it has the shape of a security's name (#56's rule, `%` now allowed for bonds).)
- **HLD-13** A Holding with no price for the most recent trading day is tagged "No current price". It shows its last known value and that value's date, marked as old. A price from the last trading day is current on a weekend or a market holiday.
  (Built as, #57: a price is current on a day when it is from that feed's trading day: the weekday on or before the day, or for today the weekday before it, since a day's file comes out in the evening; a feed's holidays are skipped. On a Sunday, Friday's price is current.)
- **HLD-29** A tagged Holding's last known value stays in every total. A total that includes one says so: "includes 3 holdings without a current price". The `holdings` and `net_worth` tools carry the same note, and an answer repeats it.
  (Built as, #57: the total, the Holdings view and Home say "includes N holdings without a current price", and count what is not valued apart. Ask's `net_worth` and `holdings` tools carry the note in their result; an answer that leaves it out has it added below it, so every answer repeats it.)
- **HLD-30** A Holding that no feed covers is valued from the value printed on its latest statement, and tagged "valued from statement". With no statement value either, it is tagged "not valued" and left out of totals.
  (Built as, #57: a Holding no feed has a price for on or before the day is valued at the value its statement printed, converted at the day's rate; an investment Account with Holdings is valued from them alone, so the Balance snapshot its statement wrote is not counted beside them.)
- **HLD-31** A feed that has failed for three days raises an item for all Full Members.
  (Built as, #57, after review: a feed counts the distinct days it failed on (tried once a day); one failing on three days is listed in Notifications by `GET /api/finance/prices/feeds` until it answers again: one standing notice, not one per run. The public feeds' failures are shown to every Full Member, since they are asked whatever is held; Tiingo's only to a Member who sees a Holding it prices.)
- **HLD-14** The Tiingo key is the self-hoster's own, stored as a secret. Without it, US holdings are valued at their last statement price.
  (Built as, #57, after review: the key is the Almirah-owned secret `tiingo-api-key`, set by a Full Member in Manage → Sources. Tiingo is the one feed asked only for what is held: each US ticker held, once a day, its history from 1 January of the year it was first held, so **Tiingo learns the tickers held and those years**; the screen where the key is set says so. The key is sent in a header, never in an address. A US Instrument is a ticker on a US exchange, in USD. Without the key, Tiingo is never asked.)
- **HLD-15** When the RBI rate is unavailable, the Almirah falls back to FBIL's published rate, then to the ECB's.
  (Built as, #57, after review: USD/INR, over the fixed window from 1 January of last year. A weekday after the newest rate kept, or before the oldest, is a gap: RBI's archive form is posted for the whole window; what it leaves is asked of FBIL, then filled from the ECB's whole-history archive (INR and USD euro rates divided, exactly, to six places). Each is tried once a day, so a gap nobody filled is asked again the next day. RBI's rate replaces a fallback's; a weekday between two kept rates is a holiday.)

### Value and returns

- **HLD-16** A Holding's value on a date is its units times the Instrument's price on that date, converted to the Home currency at that date's rate.
  (Built as, #57, after review: units, prices and rates are exact decimals; a conversion is the ratio of two INR rates, never a rounded inverse; a value is worked out in BigInt and rounded once, to minor units, halves away from zero; sums are BigInt. A Holding whose value no number holds exactly is tagged "too large to value exactly" and left out of totals; a total of that size is refused (422), never rounded. On a day with no rate, the last one before it.)
- **HLD-17** Cost basis and XIRR are computed in code from investment Transactions. Where a Holding has no Transactions (a depository CAS only), the Almirah shows its value and marks the return as unavailable.
- **HLD-18** A balance-only Account (EPF, PPF, NPS, deposits, plain loans, other assets) is valued from its latest Balance snapshot. An Overdraft loan is valued from its Transactions, checked against each statement's balance (TXN-32).
  (Built as, #57: any Account without Holdings by its latest Balance snapshot on or before the day, in its currency at the day's rate; an Overdraft loan by that snapshot plus what was drawn less what was paid in since, as what is owed. An Account with no rate for its currency counts as not valued.)

### Net worth

- **HLD-19** Net worth is the sum of the values of the Accounts the Viewer can see that are flagged "include in household totals", with loans and card balances negative. An Account owned by the Almirah counts once.
  (Built as, #57: in the Home currency, one total. Today's is worked out as it is read, from what the Viewer sees through `scoped(viewer)`; a past day's is the stored values, HLD-34.)
- **HLD-20** A scope of Persons filters on Owner. Accounts owned by the Almirah appear only in the Almirah scope.
- **HLD-21** When the Viewer's total leaves out an Account they cannot see, it is labelled "As visible to you". It never says what is hidden.
  (Built as, #57, after review: said only when an Account the Viewer cannot see would have been in this very total: of this scope, counted in household totals. A Limited Member is always told, whatever is hidden.)
- **HLD-22** The Almirah stores each Account's value once a day. A day's value is built from what was held on that day and that day's own prices and rates, so a later change in prices never alters it.
  (Built as, #57: table `account_value`, which inherits its Account, so it is seen exactly as the Account is; the job `account-values`, every hour as each Member, stores each Account it sees, from its first dated fact to today. A day stored as today is worked out again once it is past, so its own prices then count.)
- **HLD-32** When anything dated in the past is added or corrected, the affected Account's stored values are worked out again from that date forward. This covers a Holding added with an earlier date, a statement that arrives late, a Transaction or Balance snapshot that is added, merged or corrected, and a price that arrives late (HLD-13).
  (Built as, #57: triggers in the database note the earliest day changed for each Account (`value_due`), whatever wrote the fact: a Holding set or Holding, a Balance snapshot, an Overdraft loan's Transaction, an Account's kind or currency, a price, a rate, or a feed's day. The `account-values` job works the Account out again from that day, at most 400 days a run, and carries on at its next run; never inside a request.)
- **HLD-33** When an Instrument is first held, the Almirah fetches its price history back to the earliest date it was held. A past day with no price is tagged as in HLD-13.
  (Built as, #57, after review: history is fetched over a fixed window, from 1 January of last year, for every Instrument a file feed prices, whenever it was first held, newest day first; a day already fetched is fetched again for an Instrument held later. Days before the window have no price, so a Holding there is valued from its statement. Tiingo's history starts on 1 January of the year a ticker was first held (HLD-14). NPS keeps no past files, so its past days have no price.)
- **HLD-34** Net worth for a past date is always the sum of the stored Account values for that date, so a recalculation shows in the trend at once, for every Viewer who can see that Account.
  (Built as, #57: `GET /api/finance/net-worth` with `on` answers a past day's sum of stored values; its trend is each day's sum over the last year (or since `from`). Both count only the Accounts the Viewer sees, in the scope, that count in totals.)

### INDmoney Cross-check

- **HLD-23** A Member can connect their own INDmoney account through its MCP server's OAuth flow. The Almirah requests the `portfolio:read` and `market:read` scopes only.
- **HLD-24** Once a day, for each connected Member, the Almirah fetches INDmoney's holdings for each asset type and compares them, holding by holding, with its own.
- **HLD-25** A difference in units, or a difference in value above 1% or ₹500, whichever is larger, raises a Review item for that Member showing both figures.
- **HLD-26** For EPF, NPS and PPF, INDmoney's value is stored as a Balance snapshot marked "from INDmoney". INDmoney never creates or changes a Transaction or a Holding.
- **HLD-27** When INDmoney rejects the token, the Almirah stops checking for that Member and raises "Reconnect INDmoney".
- **HLD-28** INDmoney's holding codes are its own, not ISINs. A US stock is matched by its ticker. An Indian stock or a mutual fund is matched by name, after both names are normalised. A holding that matches nothing in the Almirah, or matches more than one, raises a Review item, and the Member's choice is remembered for that code.

## Data

| Table | Holds | Visibility |
|---|---|---|
| `instrument` | ISIN or ticker, name, asset class, currency | not family data: every Member reads the list; no route lists it, so an Instrument is shown only through the Holdings a Viewer sees |
| `holding_set` | Account, date, the value the statement states, its Balance snapshot, the Document, the depository's statement id, the file's hash (built, #56) | inherits from `account` |
| `holding` | Holding set, Instrument, the statement's label, units (as printed), folio, the value the statement states, the amount it says was invested | inherits from `holding_set` |
| `investment_transaction` | Account, Instrument, date, type, units, amount | inherits from `account` |
| `price` | Instrument, date, price, source (built, #57) | not family data: every Member reads it; shown only through the Holdings a Viewer sees |
| `fx_rate` | currency, date, INR for one unit, source (built, #57) | not family data |
| `price_day`, `price_feed` | each feed's trading days and holidays; when it last answered, since when it fails (built, #57) | not family data |
| `account_value` | Account, date, value in the Home currency, and how many of its Holdings had no current price, were valued from a statement or not at all (built, #57) | inherits from `account` |
| `value_due` | Account, the day its stored values are worked out again from (built, #57) | inherits from `account` |
| `indmoney_connection` | Member, encrypted tokens, status | visible to that Member |
| `cross_check` | Member, date, Instrument or Account, both figures, status | visible to that Member |

## API

| Endpoint | Does |
|---|---|
| `GET /api/finance/holdings` | Holdings as of a date, by asset class, with value and return. Built (#56): `on` (a day; each Account's latest set on or before it, else its latest) and `persons` (APP-8); each Holding has its statement's label, ISIN, units, folio, Account, date, the statement's value, the invested amount and currency; no return yet (HLD-17). #57: each Holding also has its value on that day in the Home currency (`valueMinor`), the day of its price or statement (`valuedOn`), its `tag` (`no-current-price`, `from-statement`, `not-valued`) and the statement's own value (`statementValueMinor`); the answer counts `stale` and `unvalued` |
| `POST /api/finance/statements/review/:id` | Built (#56): the Owner's answer to a statement's Review item held for them: `{ choice: "retry" }` reads an unread one again, `{ choice: "place" }` places a held-back one anyway, recorded on its Capture; answers `{ outcome }` (`merged`, `ignored`, `review` or `waiting`). Dismissing the item leaves it unread |
| `GET /api/finance/net-worth` | A total as of a date, or a series, for a scope. Built (#57): `on`, `from`, `persons`; answers `currency`, `totalMinor`, `stale`, `fromStatement`, `unvalued`, `trend` (stored days, then today), `asVisibleToYou`, `hasAccounts` |
| `GET /api/finance/prices/feeds` | Built (#57), Full Members: the feeds failing on three distinct days, with since when and on how many days; Tiingo's only for a Member who sees a Holding it prices (HLD-31) |
| `GET /api/finance/instruments/:id` | An Instrument and its price history. Not built (#57): no screen asks for it |
| `POST /api/sources/indmoney/connect`, `DELETE /api/sources/indmoney` | Connect and disconnect INDmoney |
| `GET /api/finance/cross-checks` | Differences found |

## Screens

- **Finance → Investments:** Holdings by asset class, with value, invested amount, return and "as of".
  (#57: each Holding at the day's price, or "No current price" with its last value and the day it is from, marked old, or valued from its statement, or not valued and left out, each in words.)
  (Built, #56: from the Finance card on Home; Holdings grouped by what the Instrument is (Shares, Funds and ETFs, Government bonds, Other securities), each group a labelled list with its total; each Holding in words with its units, Account, folio, the value its statement states and that statement's date, and the invested amount where the statement gives one. It says when it is loading, and once that returns are not available from a depository CAS. No scope chips yet. Manage → Documents says, beside Private, that making a statement Private after it has been read does not hide what it put on an Account others see.)
- **Finance → Net worth:** the total, its trend, and the Accounts behind it, with "As visible to you" where it applies.
  (Built, #57, on Home's Finance card rather than a screen of its own: the total, the change over the last 90 days in words and as bars a screen reader reads as those words, "As visible to you", and how many holdings lack a current price or are not valued. The Accounts behind it are Manage → Accounts.)
- **Notifications:** Cross-check differences, unreadable statements, a failing price feed, "Reconnect INDmoney".
  (Built, #56: a statement waiting for its Owner says why in words, with its one choice: read it again; place a Private statement on the shared Accounts; "it is mine" for one naming someone else; use it for a day already read. Dismissing leaves it unread.)
- **Manage → Sources:** INDmoney connection per Member, the Tiingo key.
  (#57: the Tiingo key, for Full Members, with what Tiingo learns from it.)

## Acceptance

1. A depository CAS fixture produces the expected Holdings on the statement's date.
2. A detailed CAS fixture produces the expected investment Transactions, and XIRR matches a value computed by hand.
3. A password-protected CAS opens with the stored password, for RC4 and AES fixtures.
4. A US holding is valued in INR at the price and rate of the chosen date.
5. With a price feed unavailable on a trading day, the Holdings it covers are tagged "No current price", their last values stay in net worth, and the total says how many holdings lack a current price. On a Sunday with Friday's prices, nothing is tagged.
6. Yesterday's stored net worth does not change when today's prices arrive. A day stored with a missing price is corrected when that day's price arrives.
13. Adding a Holding dated six months ago raises net worth on every day since that date, each day at its own price, and leaves earlier days unchanged.
14. A statement that arrives late changes the stored values from its date forward only.
12. A Holding no feed covers shows its statement value tagged "valued from statement". One with no value at all is tagged "not valued" and is absent from the total.
7. Member B's net worth excludes Member A's Private Account and is labelled "As visible to you". Member A's is not labelled.
8. An Account owned by the Almirah is counted once in the Almirah scope and not at all in a Person scope.
9. A Cross-check with a unit difference raises a Review item for the connected Member only.
10. An INDmoney EPF value becomes a Balance snapshot marked "from INDmoney", and no Transaction or Holding changes.
11. No request to INDmoney asks for a scope beyond the two read scopes.

## Open questions

1. **Matching INDmoney holdings.** A check on the owner's account on 2026-12-07 found that INDmoney's codes are not ISINs: mutual funds carry a numeric id, Indian stocks an INDmoney key, and US stocks a ticker. INDmoney's fund and stock detail tools may return an ISIN for a code, which would make HLD-28 exact. That has not been checked.
2. **INDmoney session length.** A sign-in on the owner's account was still valid after 2.9 days of daily use, with no new OTP asked for. Where it ends has not been observed yet.
3. **One sign-in for the family.** INDmoney's tools accept a `family_member` argument. Should one Member's connection also check another Member's holdings, when that Member has agreed inside INDmoney? Proposal: no in v1; each Member connects their own, so consent is given inside the Almirah.
4. **Which encryption real CAS PDFs use.** Checked on 2026-12-11 on one real CDSL CAS: AES-256 (revision 6), opened by the PAN in capitals. NSDL's is unchecked.
5. **US broker statement format** is unknown until the owner uploads one.
6. **NSDL CAS.** Not built (#56): no real NSDL CAS has been seen. Its reader needs one to check its layout against.
7. **Tiingo's reply** has not been seen: the adapter follows its documentation (#57). Check it once a self-hoster sets a key.

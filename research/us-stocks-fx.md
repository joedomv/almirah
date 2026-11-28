# Where can Almirah get US stock holdings, prices and USD/INR rates?

Ticket: [#20](https://github.com/joedomv/almirah/issues/20). Checked on **2026-11-28**. Endpoints were called without an account unless noted. Prices and rates quoted below are public market data, not household data.

**Answer:**
- **Holdings and trades:** no fully automatic, attachment-bearing email feed is confirmed. INDmoney's US accounts sit at **DriveWealth LLC or Alpaca Securities LLC**. Both brokers produce PDF trade confirmations (available T+1) and monthly statements (available after the first weekend, by the 10th). They are served from a portal or the partner app. DriveWealth sends no emails itself. Alpaca requires the partner (INDmoney) to email users. For v1, take a **monthly statement PDF upload** as the source of truth, and parse any INDmoney order-execution emails once a real sample has been checked.
- **Prices:** **Tiingo EOD** (free key, 1,000 requests/day, adjusted close plus splits and dividends, internal/personal use) as the primary source. **Massive (ex-Polygon) grouped daily** is the backup. Stooq is no longer usable headless.
- **USD/INR:** **RBI Reference Rate Archive** (FBIL rates, current to T-1) as the primary source. FBIL's own JSON is a clean history backfill, but on 2026-11-28 its public feed **lagged about 5 business days**. ECB rates via Frankfurter are a last-resort cross rate.

## Sources table

| Need | Source | Access | Limits / terms | Fragility | Verdict |
|---|---|---|---|---|---|
| Holdings, trades | DriveWealth monthly statement + trade confirms (PDF) | Portal `client.drivewealth.com` (magic-link email login) or partner app | Statements by the 10th; confirms T+1 | Low (regulatory docs), but manual download | **v1: manual upload** |
| Holdings, trades | Alpaca statement + confirms (PDF) | Partner must email users (Alpaca BCC'd); also in partner app | Same cadence | Low | Parse if INDmoney emails them |
| Trades | INDmoney order-execution email/SMS | Email or SMS after execution | Content not verified | Medium (layout changes) | Check a sample first |
| Tax / cost basis | INDmoney Tax Centre "Tax P&L" | In-app download | Yearly or quarterly; uses SBI TT buy rate | Low | Year-end cross-check |
| Daily prices | **Tiingo** `/tiingo/daily/<ticker>/prices` | Free API token | 50/h, 1,000/day, 500 unique symbols/month, 1 GB/month; "Internal Use Only" | Low | **Primary** |
| Daily prices | **Massive** `/v2/aggs/grouped/locale/us/market/stocks/{date}` | Free key | 5 calls/min, 2 years history, EOD only, individual use | Low | **Backup**; one call covers all US stocks for a date |
| Daily prices | Alpha Vantage `TIME_SERIES_DAILY` | Free key | 25 requests/day; `compact` (100 days) only; adjusted series is premium | Low | Third fallback |
| Daily prices | Finnhub | Free key | 60 calls/min, but `/stock/candle` is premium (403 on free) | n/a | No |
| Daily prices | Stooq CSV | Was keyless | Now needs a CAPTCHA-issued key; JS proof-of-work challenge observed | High | No |
| Daily prices | `api.nasdaq.com` historical, Yahoo `v8/finance/chart` | Keyless, undocumented | No published API terms | High | Emergency only |
| USD/INR | **RBI Reference Rate Archive** | ASP.NET form POST (or Excel download) | Public; up to date (T-1 on 2026-11-28) | Medium (viewstate form) | **Primary** |
| USD/INR | **FBIL** `https://www.fbil.org.in/wasdm/refrates/fetchfiltered` | Keyless JSON | "No commercial use without written permission"; history from 2018-07-10 | Medium (undocumented SPA backend; public feed lagged) | **Backfill / cross-check** |
| USD/INR | Frankfurter v2 (`providers=FBIL` or `ECB`) | Keyless JSON, self-hostable | No quotas, rate-limited, no SLA | Low-medium | Convenience mirror |
| USD/INR | ECB `eurofxref-daily.xml` / `eurofxref-hist.zip` | Keyless | Cross rate via EUR, 14:15 CET | Low | Last resort |

## 1. Holdings and transactions

### INDmoney US stocks

- INDmoney "works with Alpaca Securities LLC and DriveWealth LLC (regulated by SEC and FINRA in the US) as well as GTN Europe". [INDmoney US stocks FAQ][ind-faq] The Global Access Provider is INDmoney Global (IFSC) Pvt Ltd at GIFT City. [INDmoney IFSC policy centre][ind-ifsc] Which broker holds a given account isn't shown in the docs. **Check the household's app or emails to find out.**
- INDmoney's Global Access T&Cs: "Online confirmation will be sent to the Customer by electronic mail or SMS after the execution of the order". The customer "is solely responsible for maintaining adequate records, trade statements, contract notes, confirmations… for the purposes of computing capital gains". [Global Access T&C][ind-tnc] So INDmoney sends *something* per trade, but whether it carries ticker, quantity and price, or comes as a PDF, is **not documented**.
- The Tax Centre offers a downloadable "Tax P&L report" covering US stocks. It converts at the SBI TT buy rate and classifies LTCG/STCG. Format and password are not stated. [INDmoney tax reports blog][ind-tax] [Tax Centre][ind-taxc]
- **Depository CAS does not cover these holdings.** US shares sit in a US broker account, not an NSDL/CDSL demat account. (This is an inference from the account structure above; no source says it outright.)

### DriveWealth (INDmoney, Vested)

- Trade confirmations are "made available T+1". Month-end statements are "uploaded… the first weekend of every month; no later than the 10th". Both are PDFs. [DriveWealth official documents][dw-docs]
- "DriveWealth does not send out direct notifications to customers when these official documents are made available." When partners notify users, "the physical document is not included". You get a link, not an attachment. [DriveWealth official documents][dw-docs]
- The customer portal is `https://client.drivewealth.com/login`. Electronic delivery can be "by posting to a website… within your Introducing Firm's application, or other electronic means". [DriveWealth e-delivery disclosure][dw-edel] Login is passwordless: enter the registered email, then "Get my Login Link". [Vested KB: DriveWealth statement][vested-dw]
- **Email automation:** with DriveWealth there is no PDF in any email, and the portal login is an emailed magic link. In principle Almirah could follow the magic link from the IMAP mailbox and scrape the portal. That is fragile and acts on the household's brokerage login. **Not recommended.**
- Password on the PDFs: **not documented**. Check against a real download.

### Alpaca (INDmoney)

- Alpaca's FAQ (US and GIFT City docs): trade confirmations and account statements "need to be mailed to users with auto-archive-bd@mailer.alpaca.markets in BCC". Confirms are available the next day after 02:15–02:30 ET, and statements "after the 1st weekend of the next month". [Alpaca Broker FAQ (US)][alp-faq] [Alpaca Broker FAQ (GIFT City)][alp-faq-in]
- The PDFs come from the Documents API. Partners can brand them, and Alpaca says "the actual communication and delivery do not have to be done by Alpaca directly". [Alpaca statements and confirms][alp-sc] Whether INDmoney attaches the PDF or sends a link is **unverified**.

### Vested and others

- Vested's broker-dealer is VF Securities Inc., with DriveWealth handling custody and execution. [Vested on US broker-dealers][vested-bd] Statements are in-app under "Profile > US Stocks > History > Account Statement" and in the DriveWealth back office. [Vested KB][vested-dw] [Vested monthly statements][vested-ms]
- Dhan US stocks lists past trades, contract notes, monthly account statements and tax documents (1042-S, dividend statement, Form 67) as app downloads. [Dhan US stocks reports][dhan]
- The pattern across Indian platforms: **documents live in the app or portal, not in email attachments.**

## 2. Daily prices

- **Tiingo (recommended).** The endpoint is `https://api.tiingo.com/tiingo/daily/<ticker>/prices` and returns `close`, `adjClose`, `divCash` and `splitFactor`. It covers stocks, ETFs and mutual funds. "Most US Equity prices are available at 5:30 PM EST… corrections until 8 PM EST." [Tiingo EOD docs][tiingo-eod] The free Starter plan allows 50 requests/hour, 1,000/day, 500 unique symbols/month, 1 GB/month and 30+ years of history, for "Internal Use Only" (personal, no sharing of data). The paid plan is $30/month individual or $50/month commercial. [Tiingo pricing][tiingo-price] A household holding fewer than 50 tickers fits comfortably. Each self-hoster must register **their own** key. Almirah must never ship a shared key, because redistribution would breach "internal use".
- **Massive, formerly Polygon (backup).** The free "Basic" plan is $0, 5 calls/min, end of day, 2 years history, "Individual use". [Massive stocks][massive] The grouped daily endpoint returns OHLC for **all US stocks on one date** in one call, split-adjusted by default, and is "included in all Stocks plans". [Massive daily market summary][massive-grouped] That makes it ideal for a nightly cron, but backfills older than 2 years need another source.
- **Alpha Vantage.** Free use is "25 API requests per day". [AV premium][av-premium] `outputsize=full` and `TIME_SERIES_DAILY_ADJUSTED` are premium, so free keys get only the latest 100 daily points, unadjusted. [AV docs][av-docs] Fine as a third fallback, too thin for backfill.
- **Finnhub.** The free tier is 60 calls/min, but stock candles are premium and return 403 on free keys. [finnhub-js issue][finnhub-issue] Not usable for history.
- **Stooq: dead for headless use.** Since early 2026 a CAPTCHA-issued API key is required, and pandas-datareader dropped its Stooq reader. [pandas-datareader #1012][pdr-1012] [pandas-datareader what's new][pdr-new] On 2026-11-28, `/q/d/l/?s=aapl.us&i=d` returned a JavaScript SHA-256 proof-of-work page instead of CSV. [observed]
- **Unofficial keyless.** `api.nasdaq.com/api/quote/<T>/historical?assetclass=etf|stocks` returned clean JSON on 2026-11-28, and so did Yahoo `query1.finance.yahoo.com/v8/finance/chart/<T>`. [observed] Neither is a documented API, and neither has terms that permit programmatic use. Keep them as emergency fallbacks only.

## 3. USD/INR rates

### FBIL reference rate

- FBIL has computed and disseminated the USD/INR reference rate since 2018-07-10, taking over from RBI, "on every week-day (excluding Saturdays, Sundays and Bank Holidays in Mumbai)". [RBI press release 2018][rbi-pr]
- The website is an Angular SPA backed by keyless JSON at base `https://www.fbil.org.in/wasdm` (found in the site's JS bundle). [observed]
  - `GET /refrates/fetch?authenticated=false` returns the latest two days.
  - `GET /refrates/fetchfiltered?fromDate=YYYY-MM-DD&toDate=YYYY-MM-DD&authenticated=false` returns a range. History starts 2018-07-10.
  - Row shape: `{"processRunDate":"2026-11-20 00:00:00","subProdName":"INR / 1 USD","displayTime":"2026-11-20 13:00:00","rate":92.969900,"comments":""}`. Rates have 4 decimals and are published at about 13:00 IST. Pairs are USD, GBP, EUR, 100 JPY, AED, 10000 IDR and RUB (RUB at 15:00).
  - `/refrates/download` returned HTTP 500 without a session.
- **Lag:** on Saturday 2026-11-28 the newest public FBIL row was **2026-11-20**, while RBI's archive already had 23, 25, 26 and 27 Nov. Frankfurter's FBIL provider also shows `end_date` 2026-11-20. [observed] [Frankfurter providers][ff-prov] I found no FBIL notice explaining the lag. It may be deliberate delayed dissemination to unauthenticated users. Do not depend on FBIL for same-day rates.
- **Terms:** every rates page says "[FBIL does not authorize commercial use of the data available in its website without written permission]" (text from the JS bundle). [observed] A self-hosted household app is non-commercial.

### RBI

- `https://www.rbi.org.in/scripts/ReferenceRateArchive.aspx` publishes the FBIL reference rates (USD, GBP, EUR, JPY, AED, IDR, RUB) with a date range and Excel download. [RBI archive][rbi-arch] It is an ASP.NET form. A POST with `__VIEWSTATE`, `__VIEWSTATEGENERATOR`, `__EVENTVALIDATION`, `chkUSD=on`, `txtFromDate=16/11/2026`, `txtToDate=27/11/2026` (**dd/mm/yyyy**) and `btnSubmit=Submit` returned an HTML table up to **27/11/2026 92.9139**. [observed] Values match FBIL exactly where both have data (e.g. 20/11 92.9699).
- This is the most current free official source. The price is a GET-then-POST viewstate dance, which breaks if RBI redesigns the page. RBI is mid-migration to `website.rbi.org.in`. [RBI new website PR][rbi-pr]

### ECB via Frankfurter

- Frankfurter is open source and self-hostable (Docker). It needs no key: "no quotas… rate-limited to prevent abuse", with no SLA. v1 is deprecated but "remains available indefinitely". [Frankfurter][ff]
- v2 aggregates 112 providers, **including FBIL** (`/v2/rate/USD/INR?providers=FBIL` returned 92.9699 for 2026-11-20) and ECB. The default **blended** rate returned a value dated Saturday 2026-11-28. Always pin `providers=`. [observed] [Frankfurter providers][ff-prov]
- ECB publishes INR against EUR (`eurofxref-daily.xml`, 2026-11-27: USD 1.0957, INR 101.9040, i.e. 93.00 INR/USD). [ECB daily XML][ecb] The USD/INR cross differs from FBIL by up to about 0.3% (20 Nov: ECB cross 92.68 vs FBIL 92.9699). That is acceptable for a fallback and wrong for tax.

## 4. Recommendation

| Need | Primary | Fallback |
|---|---|---|
| Holdings + trades | Monthly broker statement PDF, uploaded by the user (DriveWealth portal or INDmoney app), parsed into trades and positions | Parse INDmoney order emails *after* a real sample confirms they carry ticker/qty/price. INDmoney MCP snapshot after v1. Tax P&L at year end |
| Daily close | Tiingo EOD (user's own free key) | Massive grouped daily, then Alpha Vantage |
| USD/INR (valuation) | RBI Reference Rate Archive, daily after about 13:30 IST | FBIL JSON (backfill from 2018), then Frankfurter `providers=ECB` |

Tax-grade conversion (Rule 115: SBI TT buying rate) is a separate source and was not researched here.

## Facts later decisions depend on

1. INDmoney US accounts sit at DriveWealth LLC or Alpaca Securities LLC (also GTN Europe). The household's actual broker is unknown until checked in the app.
2. DriveWealth never emails documents. Its PDFs (confirms T+1, statements by the 10th) are behind a portal with a magic-link login. Alpaca requires the partner to email confirms and statements. Whether INDmoney attaches PDFs, and whether those are password-protected, is **unverified**. Check one real INDmoney US trade email and one statement PDF before designing the parser.
3. Depository CAS does not include US holdings, so a separate US-holdings ingestion path is needed in v1.
4. Tiingo's free tier is "Internal Use Only", with 1,000 requests/day and 500 symbols/month. Each install needs its own key, entered in settings.
5. Massive's free grouped daily covers all US stocks per date in one call, with only 2 years of history.
6. Stooq and Finnhub are not viable free sources for daily history (as of 2026-11-28).
7. FBIL publishes USD/INR at about 13:00 IST on Mumbai business days. Its public JSON is keyless with history from 2018-07-10, but lagged about 5 business days on 2026-11-28. RBI's archive had T-1. No rates exist on weekends or holidays: carry the last rate forward and store the rate date.
8. FBIL forbids commercial use without written permission. Fine for a household, but worth a line in the README.
9. Store the rate's source and date with every INR valuation. Sources disagree by up to about 0.3% (ECB cross vs FBIL), and Frankfurter's blended rate can carry weekend dates.
10. INDmoney's tax report uses the SBI TT buying rate, not FBIL. Valuation and tax will use different FX series.

[ind-faq]: https://indmoney.com/us-stocks-faq
[ind-ifsc]: https://www.indmoney.com/page/policy-center?type=ifsc
[ind-tnc]: https://www.indmoney.com/page/global-access-tnc
[ind-tax]: https://www.indmoney.com/blog/us-stocks/how-to-find-us-stocks-tax-reports-on-in-dmoney-for-income-tax-return-filing
[ind-taxc]: https://www.indmoney.com/features/tax-centre
[dw-docs]: https://developer.drivewealth.com/apis/docs/official-documents
[dw-edel]: https://legal.drivewealth.com/electronic-signature-and-delivery-disclosure
[vested-dw]: https://support.vestedfinance.com/portal/en/kb/articles/can-i-get-a-holdings-statement-from-drivewealth
[vested-ms]: https://support.vestedfinance.com/portal/en/kb/articles/how-can-i-get-monthly-statements-of-my-holdings-8-10-2025
[vested-bd]: https://vestedfinance.com/in/updates/understanding-us-broker-dealers-why-vested-is-not-just-a-wrapper-on-top-of-a-foreign-broker/
[alp-faq]: https://docs.alpaca.markets/us/docs/broker-api-faq
[alp-faq-in]: https://docs.alpaca.markets/in-giftcity/docs/broker-api-faq.md
[alp-sc]: https://docs.alpaca.markets/us/docs/statements-and-confirms.md
[dhan]: https://dhan.co/support/platforms/us-stocks/what-statements-and-reports-are-available/
[tiingo-eod]: https://www.tiingo.com/documentation/end-of-day
[tiingo-price]: https://www.tiingo.com/about/pricing
[massive]: https://massive.com/stocks
[massive-grouped]: https://massive.com/docs/rest/stocks/aggregates/daily-market-summary
[av-premium]: https://www.alphavantage.co/premium/
[av-docs]: https://www.alphavantage.co/documentation/
[finnhub-issue]: https://github.com/Finnhub-Stock-API/finnhub-js/issues/2
[pdr-1012]: https://github.com/pydata/pandas-datareader/issues/1012
[pdr-new]: https://pandas-datareader.readthedocs.io/en/latest/whatsnew.html
[rbi-pr]: https://website.rbi.org.in/web/rbi/-/press-releases/computation-and-dissemination-of-reference-rate-taking-over-by-financial-benchmarks-india-private-limited-fbil-44393
[rbi-arch]: https://www.rbi.org.in/scripts/ReferenceRateArchive.aspx
[ff]: https://frankfurter.dev/
[ff-prov]: https://api.frankfurter.dev/v2/providers
[ecb]: https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml

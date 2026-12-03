# Where can Almirah get Indian investment holdings and performance data?

Ticket: [#6](https://github.com/joedomv/almirah/issues/6). Checked on **2026-11-27**; all prices and terms are as of that date.

## Answer

- **Holdings come from emailed PDFs, not APIs.** The monthly depository CAS (NSDL or CDSL) covers demat equities, ETFs, bonds *and* SOA mutual-fund folios. It arrives automatically, and its password is the holder's PAN in capitals. The CAMS/KFintech detailed CAS adds the full MF transaction history needed for cost basis and XIRR, but you have to request it through a CAPTCHA form (with a password you choose).
- **Valuation is free.** AMFI publishes one daily NAV text file for every scheme, NSE/BSE publish daily ISIN-keyed bhavcopy CSVs, and NPS Trust publishes a daily NAV file. Unauthenticated `GET`s with no keys.
- **Broker APIs are optional extras.** Kite Personal, Dhan and Upstox are free for holdings, and Groww charges ₹499/month. Upstox's 1-year read-only Analytics Token is the only one that works without a daily login.
- **EPF, PPF and FDs have no API.** Use a manual PDF upload, or derive balances from SMS/emails and published interest rates.

## Sources table

| Source | What it gives | Automation | Cost | Fragility |
|---|---|---|---|---|
| **Depository CAS (NSDL/CDSL)** | Monthly holdings + transactions across all demat accounts for a PAN, plus MF folios in SOA form | **Yes.** Emailed monthly if there were transactions, half-yearly (Mar/Sep) otherwise. Gmail forward → casparser | Free | Low. SEBI-mandated, stable PDF layout, parsed by casparser. Password = PAN in CAPS |
| **CAMS / KFintech CAS** (one request covers both RTAs) | Detailed MF transactions + holdings across all AMCs | **Partly.** Web form with CAPTCHA, emailed in roughly 15 min to 12 h. Ask the user to request it once at onboarding (and at year end). | Free | Medium. CAPTCHA forms; password chosen by the user, so Almirah must store it |
| **AMFI NAVAll.txt** | Latest NAV for every MF scheme (about 14,300 ISIN rows) | **Yes**, daily cron | Free | Low. Same format for years; `www` now 302-redirects to `portal.amfiindia.com` |
| **AMFI NAV history** | NAVs for a date range | **Yes** | Free | Low-medium. Column order differs from NAVAll.txt |
| **NSE / BSE bhavcopy (UDiFF)** | Daily OHLC/close per ISIN for equities, ETFs, SGBs, bonds | **Yes**, daily cron after market close | Free | Medium. NSE changes URLs/format occasionally and may block non-browser clients. No file on holidays |
| **Zerodha Kite Connect Personal** | Holdings, positions, today's orders/trades | Partly. Token dies at 6 AM daily, so someone has to log in every day | Free (₹500/month for market data) | Medium-high. Daily login; no trade history beyond today |
| **Upstox API + Analytics Token** | Holdings, positions, orders, MF, trade P&L | **Yes**, a 1-year read-only token with no daily login | Free | Low-medium. Must regenerate yearly; one token per account |
| **Dhan (DhanHQ)** | Holdings, positions, orders | Partly. 24 h token, though the API key+secret flow can renew it | Trading API free; Data API ₹499/month | Medium |
| **Groww Trade API** | Holdings, positions (equity + F&O only) | Partly. Token expires 6 AM daily; TOTP/key+secret flows exist | ₹499/month + tax (yearly ₹4,999) | Medium. Paid subscription; no MF endpoints documented |
| **EPF passbook** | Monthly contributions, interest, balance | **Manual upload** of the PDF from passbook.epfindia.gov.in (UAN + password + CAPTCHA) | Free | High for scraping (CAPTCHA). Good enough as a manual upload |
| **NPS (CRA + NPS Trust)** | Units per scheme from the transaction statement; NAVs from NPS Trust | Holdings: **partly** (emailed on request via IVR/app, or download after CRA login). NAVs: **yes** | Free | Low for NAVs. Statement layout varies by CRA (Protean/KFin/CAMS) |
| **PPF** | Balance | **Manual** (bank or post-office passbook/statement). Compute interest from the published rate (7.1% for Oct–Dec 2026) | Free | Low, since you compute it yourself |
| **Fixed deposits** | Principal, rate, maturity | **Partly.** Parse bank FD-advice emails, or enter by hand. AIS shows interest earned yearly | Free | Medium. Every bank's email layout differs |
| **AIS (Income Tax)** | Annual cross-check: interest, dividends, securities/MF sales | Manual download (PDF/JSON/CSV) after e-filing login | Free | Low. A yearly reconciliation source, not live data |

## Details by source

### Mutual funds: CAMS / KFintech CAS

- The KFintech form (https://mfs.kfintech.com/investor/General/ConsolidatedAccountStatement) issues one consolidated statement covering funds serviced by **both CAMS and KFintech**. The CAMS equivalent is at https://www.camsonline.com/Investors/Statements/Consolidated-Account-Statement.
- Form options:
  - Statement type: **Summary** or **Detailed**.
  - Period: current FY, previous FY or a specific period, with an option to include zero-balance folios.
  - Identity: the email address registered in the folios, with PAN optional.
  - Password: "Minimum 8 characters" with uppercase, lowercase, a number and a special character.
  - CAPTCHA, then delivery "in a secure PDF format" by email.
- **Password scheme:** the user chooses it (unlike depository CAS). Almirah should ask the user for it, or tell them to reuse a fixed one.
- **Automation:** submitting the form can't reasonably be automated because of the CAPTCHA. The email that arrives *can* be forwarded automatically. Treat it as a once-at-onboarding, then annual, manual trigger, and rely on depository CAS for monthly updates.
- MFCentral (CAMS+KFintech joint venture) runs a "MFC CAS Flow" for "Calling Applications" (https://mfc-cas.mfcentral.com/demo). It looks like an integration route for registered intermediaries. There is no public self-serve documentation, so assume it is unavailable to self-hosters (unverified).

### Equities: NSDL / CDSL depository CAS

- If a PAN has accounts at both depositories, "the depository having the demat account which has been opened earlier shall be the default depository" and sends one CAS covering both ([NSDL FAQ on CAS](https://investor.nsdl.com/portal/en/kb/articles/faqs-on-cas-26-10-2023)).
- **Frequency:** monthly if there were transactions; otherwise half-yearly (March and September), or annually for nil-balance accounts with no activity (same FAQ).
- **Password:** "PAN of the first/sole demat account holder in CAPITAL letters" for both NSDL and CDSL e-CAS. The PDFs are digitally signed ([NSDL FAQ](https://investor.nsdl.com/portal/en/kb/articles/faqs-on-cas-26-10-2023); [CDSL CAS FAQ](https://www.cdslindia.com/cas/FAQ.html), which returned 403 to the fetcher, so this comes from the search-indexed text).
- **Contents:** demat holdings and transactions, plus MF units in demat *and* SOA form, shown separately (NSDL FAQ).
- **Backfill:** NSDL IDeAS (https://eservices.nsdl.com) lets you download duplicate e-CAS for the last twelve months. CDSL easi/easiest users get the same from a "CAS" tab. NSDL also has a 2025 circular making CAS available through DigiLocker (nsdl.co.in policy 2025-0055; the PDF wouldn't fetch, so the details are unverified).
- Multi-holder or joint accounts: each PAN gets its own CAS, so a family of N PANs means N passwords (each one's PAN).

### Broker APIs

**Zerodha Kite Connect** ([charges](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/what-are-the-charges-for-kite-apis), [Personal API announcement](https://kite.trade/forum/discussion/14868/introducing-kite-connect-personal-apis-free-apis-for-personal-use), [docs](https://kite.trade/docs/connect/v3/))
- **Personal (Free):** "Full-fledged order, GTT, alerts management", "portfolio management", "No historical or real-time data included". Meant for personal use on your own account, one user per app (launched March 2025).
- **Connect:** ₹500 per app per month, adding WebSocket live data and historical candles. Effective November 2026, paid users with ₹500 or more of monthly brokerage get 500 Developer Credits that cover renewal. A secondary source quoted a ₹2,000 threshold, but the support page says ₹500.
- Endpoints: `/portfolio/holdings` and `/portfolio/positions`. `/orders` and `/trades` cover **the current day only** ("transient as it only lives for a day").
- The access token expires "at 6 AM on the next day (regulatory requirement)", so it needs a daily interactive login. Automating the login with TOTP isn't covered in the docs; treat it as against the spirit of the rules.

**Upstox** ([pricing](https://upstox.com/trading-api/), [Analytics Token](https://upstox.com/developer/api-documentation/analytics-token/), [token expiry](https://upstox.com/developer/api-documentation/get-token/))
- "All trading + data APIs are free of cost". Orders placed through the API cost ₹10 each until 31 Dec 2026.
- A normal access token lasts until 3:30 AM the next day.
- The **Analytics Token** is "a long-lived access token (1-year validity)" with read-only access. It works for User, Orders, Portfolio, **Mutual Fund** and Trade P&L APIs without a static IP; market quotes and historical data need a static IP. One token per account.
- **The best fit for unattended sync of a broker account.**

**Dhan** ([docs](https://docs.dhanhq.co/api/v2/), [token validity](https://dhan.co/support/platforms/dhanhq-api/what-is-the-maximum-validity-of-an-api-access-token-in-dhan-apis/))
- The Trading API is free; the Data API costs ₹499 + tax per 30 days.
- The access token lasts 24 hours. The API key + secret flow lets an app generate fresh tokens programmatically.

**Groww** ([API page](https://groww.in/trade-api), [docs](https://groww.in/trade-api/docs/curl))
- ₹499 + tax per month ("Early Bird"). Search results also show a ₹4,999/year plan and a free trial without live data; the plan names are inconsistent across pages.
- All access methods need "an active Trading API Subscription". Tokens expire daily at 6:00 AM.
- `GET /v1/holdings/user`. Only equity (CASH) and F&O are supported, with no MF endpoints documented.

### EPF

- Passbook portal: https://passbook.epfindia.gov.in. Login is UAN + password + CAPTCHA. The PDF is under Download → Download Passbook ([EPFO UAN member FAQ](https://www.epfindia.gov.in/site_docs/PDFs/UAN_PDFs/UAN_ForMembers/FAQ-Member-Ver1.1.pdf)).
- There is no API. Members get SMS alerts when contributions are credited (general knowledge, not re-verified).
- **Approach:** manual PDF upload every few months. Optionally estimate monthly contributions in between from salary slips.

### NPS

- **NAVs:** https://npstrust.org.in/nav-report-excel returns a file named `daily_nav_data_*.xls` that is really **tab-separated text**. Columns: `ID, DATE OF NAV, PFM NAME, SCHEME ID, SCHEME NAME, NAV VALUE`. On 2026-11-27 it held NAVs dated 2026-11-26. It is also available per PFM at https://www.npscra.proteantech.in/nav-search.php. A multiple-NAV framework took effect on 1 Apr 2026, so scheme IDs may multiply.
- **Holdings:** the transaction statement, downloaded after CRA login (PRAN + I-PIN/OTP) or emailed on request via the IVR or the NPS app ([Protean CRA FAQ](https://www.npscra.proteantech.in/all-faq-service-request.php)). The annual statement is as of 31 March. The statement password comes with the email. The layout depends on the CRA (Protean, KFintech or CAMS).
- **Approach:** manual upload or forwarded email for units, plus the daily NAV file for valuation.

### PPF and FDs

- **PPF:** no API. The balance comes from a bank or post-office passbook or statement. The interest rate for Q3 FY27 (Oct–Dec 2026) is **7.1%**, unchanged for 10 quarters (Ministry of Finance announcement of 30 Sep 2026, via [Business Today](https://www.businesstoday.in/personal-finance/story/small-savings-scheme-interest-rates-unchanged-for-q3-fy27-check-ppf-scss-ssy-rates-558892-2026-09-30); secondary source). Almirah can compute PPF interest itself (monthly balance on the lowest balance between the 5th and month end, credited yearly; general knowledge).
- **FDs:** no aggregator without AA. Parse bank FD-opening or renewal emails (the bank-email pipeline already planned), or let the user type in principal, rate and maturity. Maturity value is pure arithmetic.
- **AIS cross-check:** the Income Tax AIS downloads as PDF, JSON or CSV after e-filing login, and covers TDS/TCS and SFT data, which includes interest and dividends ([AIS FAQ](https://www.incometax.gov.in/iec/foportal/ais-faq)). Use it for a yearly reconciliation, not live data.

### Price and NAV feeds (verified by direct download on 2026-11-27)

**AMFI latest NAVs:** `https://portal.amfiindia.com/spages/NAVAll.txt` (`www.amfiindia.com/spages/NAVAll.txt` 302-redirects there). The file is about 1.5 MB and was last modified 2026-11-27 03:14 GMT. It is semicolon-delimited, with category and AMC header lines mixed in:
```
Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date
135762;INF846K01WO1;-;Axis Children's Fund;Direct Plan;Growth Option;31.5996;26-Nov-2026
```
Join on ISIN, since CAS lists ISINs. Skip any line without `;`.

**AMFI history:** `https://portal.amfiindia.com/DownloadNAVHistoryReport_Po.aspx?frmdt=20-Nov-2026&todt=21-Nov-2026`. It is semicolon-delimited, but the **column order differs**: `Scheme Code;NAV Name;Plan;Option;ISIN Div Payout/ISIN Growth;ISIN Div Reinvestment;Net Asset Value;Date`.

**mfapi.in** (`https://api.mfapi.in/mf/<scheme_code>`) is a free third-party JSON wrapper over AMFI. It is convenient, but it's an extra dependency on a volunteer service; prefer AMFI directly.

**NSE bhavcopy (UDiFF):** `https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_YYYYMMDD_F_0000.csv.zip`. It is a zipped CSV of about 200 KB. Columns include `TradDt, ISIN, TckrSymb, SctySrs, FinInstrmNm, ClsPric, PrvsClsgPric`, and it covers equities, ETFs and SGBs. A browser User-Agent was sent; NSE has historically blocked bare clients. The older bhavcopy format was discontinued in July 2024 (from memory, not re-verified).

**BSE bhavcopy:** `https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_YYYYMMDD_F_0000.CSV`. It is a plain CSV of about 875 KB in the same UDiFF column set, keyed by ISIN. Use it as a fallback for BSE-only scrips.

**NPS NAVs:** see the NPS section above.

## Facts later decisions depend on

1. **Depository CAS is the backbone.** It is SEBI-mandated, emailed, password = PAN in CAPS, and covers demat equities, ETFs, bonds and SOA MF folios for each PAN. No credentials beyond the PAN need storing.
2. **The CAMS/KFintech detailed CAS is needed once** (and yearly) for full MF cost basis. It can't be requested automatically (CAPTCHA), and its password is user-chosen, so Almirah must store it.
3. **Valuation needs no paid feed.** AMFI NAVAll.txt, NSE/BSE UDiFF bhavcopy and the NPS Trust NAV file are free, keyless and ISIN- or scheme-keyed. One daily cron of about 3 HTTP GETs (about 2.5 MB total) is enough.
4. **ISIN is the universal join key** across CAS, AMFI and the bhavcopies. NPS uses its own scheme IDs (e.g. `SM001003`).
5. **Broker APIs give holdings only, not history.** Kite `/trades` covers today only. Upstox's Analytics Token (1 year, read-only, free) is the only broker route that works without a daily login. Kite, Groww and Dhan all need daily token renewal.
6. **Broker API cost:** Kite Personal free, Upstox free, Dhan free (data ₹499/month), Groww ₹499/month.
7. **EPF, PPF and FDs need a manual-upload path** (PDF passbook/statement or entered by hand). EPF's portal has a CAPTCHA, so don't plan on scraping it.
8. **PPF and FD values can be computed** from principal and the published rate (PPF 7.1% for Oct–Dec 2026, reset quarterly by the Ministry of Finance).
9. **The NPS NAV file is TSV despite the `.xls` name**, and NPS moved to multiple NAVs from 1 Apr 2026.
10. Fragile points to monitor:
    - NSE URL or format changes, and bot blocking.
    - The AMFI domain redirect.
    - CAS PDF layout changes (casparser upstream).
    - Broker token policies, which depend on SEBI rules (not researched here).

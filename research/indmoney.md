# What can Almirah pull from INDmoney, and on what terms?

Researched 2026-11-28 for issue #19. Endpoint metadata was fetched on 2026-11-28 without signing in.

**Answer:** **Later, not v1.** INDmoney runs an official, read-only MCP server at `https://mcp.indmoney.com/mcp`. It uses standard OAuth 2.1 with open dynamic client registration and refresh tokens, so the protocol does not stop a self-hosted MCP client from connecting. What it returns is a **net-worth and holdings snapshot**: every asset class INDmoney tracks, with units, value, invested amount, P&L and XIRR. It returns **no transactions or history**, apart from market candles. INDmoney presents it as a Claude feature ("primarily means Claude"), does not publish token lifetimes or rate limits, and says users must sign in again (OTP + MPIN) when a session expires. That makes it useful as an optional "snapshot and cross-check" source after v1. It cannot replace CAS PDFs and bank alert emails. INDmoney has no export of the aggregated data. Reverse engineering its app API is explicitly banned by its terms, and it would be fragile.

## 1. The official MCP server

### What it exposes

INDmoney's MCP page lists 14 tools in three groups. [INDmoney MCP][mcp-page]

| Group | Tools | Notes for Almirah |
|---|---|---|
| Portfolio | `networth_snapshot`, `networth_allocation_breakdown`, `networth_holdings`, `lookup_ind_keys` | `networth_snapshot` covers total net worth across Indian stocks, MFs, US stocks, bonds, EPF, NPS, savings, FDs, crypto, real estate, PMS, AIF and PPF, plus liabilities (loans, credit card dues). `networth_holdings` returns rows for one asset class: units, unit price, current value, invested amount, P&L, P&L %, XIRR, broker. |
| Investment products | `mf_sips`, `indian_stocks_sips`, `get_mf_by_category`, `get_mf_funds_details` | Active SIPs with next execution date, plus fund research data. |
| Market data | `indian_stocks_ohlc`, `get_indian_stocks_details`, `get_indian_stocks_option_chain`, `get_indian_stocks_greeks_history`, `get_us_stocks_details`, `user_watchlist` | Candles from 1 day to 1 year back; Greeks for 1 or 7 days; up to 10 instruments per call. |

- **No transaction tools.** The page does not mention transaction history, bank statements or per-bank transactions. Savings balances only appear as part of net worth. [INDmoney MCP][mcp-page]
- **History depth:** holdings are point-in-time only. Any history would have to come from Almirah saving its own snapshots over time. Market candles go back at most 1 year. [INDmoney MCP][mcp-page]
- **External brokers:** the FAQ warns that invested amounts for holdings at external brokers may show as "unknown". [INDmoney MCP][mcp-page]

### Read-only?

- The page says it "cannot place trades, transfer money, redeem investments, or change any setting". [INDmoney MCP][mcp-page]
- However, the OAuth metadata advertises three scopes: `portfolio:read`, `market:read` and **`insights:write`**. The page does not explain the write scope. Almirah should request only the two read scopes. [protected-resource metadata][prm] [AS metadata][asm]

### Auth (from unauthenticated discovery, 2026-11-28)

- An unauthenticated `POST /mcp` returns `401` with a `WWW-Authenticate: Bearer ... resource_metadata=".../.well-known/oauth-protected-resource/mcp"` header. This is the standard MCP authorization flow. [observed][prm]
- The authorization server metadata at `/.well-known/oauth-authorization-server` shows: [AS metadata][asm]
  - `authorization_endpoint` `/authorize`, `token_endpoint` `/token`, `revocation_endpoint` `/revoke`
  - **`registration_endpoint` `/register`**, i.e. RFC 7591 dynamic client registration is advertised. `OPTIONS /register` returns `access-control-allow-origin: *`, and `GET` returns `405 (allow: POST, OPTIONS)`. I did not POST a registration, so I have not verified whether it accepts arbitrary redirect URIs.
  - `grant_types_supported`: `authorization_code`, **`refresh_token`**
  - `code_challenge_methods_supported`: `S256` (PKCE)
  - `token_endpoint_auth_methods_supported`: `client_secret_post`, `client_secret_basic`. This means confidential clients, which suits a server such as Almirah.
- The user signs in on INDmoney's own page with mobile number, OTP and MPIN, then approves a consent screen listing the data requested. [INDmoney MCP][mcp-page]
- **Token lifetime is not published.** The page only says tokens are "short-lived and rotated automatically", that they are stored encrypted on INDmoney's side, and that on session expiry the user is asked to authenticate again. [INDmoney MCP][mcp-page]
- Revocation: users can disconnect from INDmoney settings or from the client. [INDmoney MCP][mcp-page]
- Every tool call is logged with a request ID for "SEBI-aligned" audit. [INDmoney MCP][mcp-page]
- The site root `https://mcp.indmoney.com/` returns a Cloudflare bot challenge (`403`, `cf-mitigated: challenge`). The `/mcp` and `/.well-known/*` paths do not. [observed]

### Who may connect

- The FAQ, asked whether ChatGPT, Gemini or other tools can connect, answers that it is published as a standard MCP server but "as of now, that primarily means Claude". Documented setups cover Claude Web, Desktop and Code only. [INDmoney MCP][mcp-page]
- No client allowlist is documented, and dynamic registration is advertised. Technically a self-hosted MCP client should work. INDmoney does not endorse that use, and it could restrict it at any time.
- The terms of use are the general INDmoney T&Cs. There are no separate MCP terms. [INDmoney MCP][mcp-page] [ToS][tos]
- The privacy framing is "used only to answer your questions in your Claude session". A scheduled background sync into another database goes beyond the use INDmoney describes. [INDmoney MCP][mcp-page]
- **Rate limits:** "per-user rate limits". No numbers are published. [INDmoney MCP][mcp-page]
- It is free for INDmoney users. No launch date is shown on the page. [INDmoney MCP][mcp-page]

### What this means for a headless server

- A refresh token lets Almirah poll without a person present until INDmoney forces a fresh sign-in. How often that happens is unknown. Expect a "reconnect INDmoney" prompt in the UI that a family member clears with OTP + MPIN.
- Each family member with an INDmoney account would connect separately, because the OAuth grant is per user.

## 2. Other official routes

- **No API or export of the aggregated net worth.** The net-worth page describes automatic sync "through depositories and account aggregators", plus manual entries. It says nothing about downloads. [INDmoney net worth][nw]
- **Tax Centre reports** (Tax P&L, Holding Statement, Dividend report) cover **only investments held on INDmoney's own platform**: "Investments held with other brokers or platforms that are not on INDmoney will not be included." [INDmoney Tax Centre][tax] For holdings at INDmoney's own broker, the CAS already covers the same data.

## 3. Reverse engineering the app API (assessed, not attempted)

- **Terms:** the T&Cs (last updated 2025-04-29, INDmoney Tech Pvt Ltd) prohibit attempts to "reverse engineer, decompile, disassemble or otherwise attempt to discover the source code of INDmoney Platform". They limit use to "personal use and purpose only" and allow the account to be suspended or disabled for violations. Disputes go to courts in New Delhi. [ToS][tos]
- **Precedent:** a community project (May 2026) drives the INDmoney web app with Playwright, captures the JWT from the browser cookie store, and calls internal endpoints. [dev.to write-up][devto] This shows it can be done, and also shows how it would be built: browser automation, scraped session cookies, and undocumented endpoints that change without notice. All of that falls under the prohibited conduct above.
- **Risk:** the main risk is losing the household's INDmoney account, which also holds its INDstocks broker account. Breakage is likely with every app release, and INDmoney's edge runs Cloudflare bot mitigation. Because the user would act on their own account, criminal exposure looks low. I did not get a legal opinion, and the contractual risk is clear. **Not recommended.**

## 4. Comparable aggregators and apps

| Product | Official MCP or API? | Data | Auth and terms | Fit for Almirah |
|---|---|---|---|---|
| **Fold** (AA-based tracker) | Yes, MCP at `https://mcp.fold.money/mcp`. 39 tools, **including writes** (`create_transaction`, `split_transaction` and others). Paid: Fold Plus or Believer subscription only. Fold is invite-only. [Fold MCP][fold] | Banking, **spending (transactions)**, MFs, stocks, savings, credit, net worth | OAuth with DCR, PKCE, public clients (`none`), `mcp:read` + `offline_access` scopes, `client_id_metadata_document_supported`. [Fold AS metadata][fold-asm] Supports Claude, ChatGPT, Cursor and Codex. | Richer than INDmoney because it includes transactions, and `offline_access` suggests long-lived refresh. It is also a paid subscription on another aggregator. A later option. |
| **Fi Money** | Had a "Fi MCP (beta)" with net worth across banks, MFs, stocks, EPF and loans. Passcode sessions expire after 30 minutes. [Fi MCP][fi] | n/a | Fi shut down in-app banking in March 2026 and pivoted to B2B AI. [TechCrunch][fi-tc] | Not dependable. |
| **Zerodha Kite** | Official MCP, hosted at `mcp.kite.trade` (trading tools removed) or self-hostable (MIT, Go). [Kite MCP README][kite] Kite Connect **Personal API is free** (holdings, positions, orders; no market data). [Kite forum][kite-free] | Only that broker's holdings and positions | Daily Kite login (standard Kite Connect session) | A clean official API **if** the family has a Zerodha account. It covers one broker, not aggregation. |
| **Bajaj Finserv** | Read-only MCP for a customer's own Bajaj Finserv account (seen in search; page not reviewed). [Bajaj MCP][bajaj] | Own Bajaj loans and products | n/a | Single institution. |
| Major banks (HDFC, ICICI, SBI, Axis) | None found. Their "all accounts" views run on AA inside the bank app, with no export or API. | n/a | n/a | No. |
| Finart | No public API or MCP found. | n/a | n/a | No. |

Pattern: several Indian fintechs now expose user data **only through MCP, intended for AI assistants**. MCP has become the de facto personal-data API in India. It is OAuth-gated and per user, and it is not covered by the AA framework.

## 5. Verdict

- **v1: no.** CAS PDFs and bank alert emails remain the baseline. They give transactions and a full history, which INDmoney MCP does not.
- **Later: yes, as an optional connector.** Almirah would act as a standard MCP client (the MCP TypeScript SDK handles OAuth, DCR and refresh). It would request `portfolio:read` and pull `networth_snapshot` and `networth_holdings` on a schedule, saving each result as a dated snapshot. The connector would be used for coverage Almirah lacks (EPF, NPS, US stocks, crypto, loans and credit cards as INDmoney sees them) and to reconcile against CAS. It must never be the system of record. First do a 10-minute manual check, run by the user with their own account: register a client, sign in, and note the redirect URI rules and how long the refresh token lasts.
- **Reverse engineering: no.**

## Facts later decisions depend on

1. INDmoney MCP is read-only for holdings, snapshot-only, and has **no transactions**. Historical net worth exists only if Almirah stores snapshots.
2. OAuth 2.1 + PKCE, open DCR at `/register`, `refresh_token` grant, confidential-client auth (`client_secret_post` / `client_secret_basic`). Scopes: `portfolio:read`, `market:read`, `insights:write` (unexplained).
3. Token and refresh lifetimes and rate limits are **not published**. Plan for periodic human re-authentication with OTP + MPIN, per family member.
4. INDmoney says MCP support "primarily means Claude", and its privacy framing is "your Claude session". Third-party client use works at protocol level but is not endorsed, and the redirect URI policy is unverified.
5. There is no INDmoney export of aggregated data. Tax Centre reports cover INDmoney-held assets only.
6. INDmoney's T&Cs ban reverse engineering. Violations can get the account suspended.
7. Fold's MCP (paid, invite-only) includes transactions and `offline_access`. Zerodha's Kite Personal API is free and official for one broker. Fi's MCP is not dependable after the March 2026 wind-down.
8. All of this was checked on 2026-11-28. Fintech MCP offerings are changing fast, so check again before building.

[mcp-page]: https://www.indmoney.com/mcp
[prm]: https://mcp.indmoney.com/.well-known/oauth-protected-resource/mcp
[asm]: https://mcp.indmoney.com/.well-known/oauth-authorization-server
[tos]: https://www.indmoney.com/terms-of-services
[nw]: https://www.indmoney.com/networth
[tax]: https://www.indmoney.com/features/tax-centre
[devto]: https://dev.to/vigneshwaran_m/i-built-an-mcp-server-for-indmoney-ask-claude-about-your-portfolio-in-plain-english-431i
[fold]: https://fold.money/mcp
[fold-asm]: https://mcp.fold.money/.well-known/oauth-authorization-server
[fi]: https://fi.money/features/getting-started-with-fi-mcp
[fi-tc]: https://techcrunch.com/2026/03/11/india-neobank-fi-winds-down-banking-services-on-its-platform
[kite]: https://github.com/zerodha/kite-mcp-server
[kite-free]: https://kite.trade/forum/discussion/14868/introducing-kite-connect-personal-apis-free-apis-for-personal-use
[bajaj]: https://www.bajajfinserv.in/docs/mcp-server-overview

---
status: accepted
---

# v1 capture: read Gmail directly, parse our own Sources, use INDmoney only as a Cross-check

From 2027-01-01, Indian banks must email an alert for every electronic transaction, so email is the backbone of capture. We read each Member's Gmail directly instead of relying on forwarding filters. With filters, every new parser or sender would need each Member to edit their filter, and old mail would never be backfilled. The server is the family's own, and ADR 0004 already accepts that its operator can read its data. Our own parsing is the system of record. INDmoney, an Aggregator fed by Account Aggregator, only checks it.

## Decision

- **Gmail API** with the `gmail.modify` scope (read and label, never delete). Each self-hoster sets up their own Google Cloud OAuth client once, published "In production".
  - Almirah searches only for **Tracked senders** (one shared list) and fetches only matching messages. When a sender is added, its history is backfilled.
  - It labels what it handled with `Almirah/Processed` or `Almirah/Failed`. Members steer it with `Almirah/Include` and `Almirah/Skip`. Duplicates are caught by Message-ID.
  - **Discovery:** a daily job reads From and Subject only (never bodies) for new mail. A keyword and domain check in code decides which unknown senders are likely. Discovery reads a whole inbox, so its subjects are personal mail: it never calls a cloud model. Only when the Discovery job's model is local may that model classify a likely sender, from its address and masked subjects. A sender at a personal mailbox domain (gmail.com, outlook.com, yahoo and the like) is never suggested and never sent anywhere. Likely senders become Review items for the inbox's owner (Track, Ignore, Ask later). Each Member can turn discovery off. (Amended after review of #46: a cloud model was allowed before.)
- **Document types in v1:** bank, card and UPI alerts; bank and card statements; depository CAS; CAMS/KFintech detailed CAS; US broker monthly statements (uploaded); biller emails, which fill in Bill Cycles.
  (Amended 2026-12-11, #58, by the owner's decision: the owner receives no detailed CAS and no US broker statement. The monthly CDSL eCAS's own transactions give investment Transactions; INDmoney's US stock emails (buy, SIP instalment, deposit, dividends) are read as parsing rules (ADR 0013). INDmoney's one-off holdings spreadsheet is an old Excel file that would need a spreadsheet library to read, so it is not read: a Member enters an opening position by hand.)
  - **PDF passwords:** PAN, DOB patterns and the like are stored encrypted with a server key.
  - **Uploads:** web drag-and-drop and an iOS file picker.
  - **Parsers needed for v1:** HDFC, ICICI, IDFC and Kotak.
- **Market data** (not Sources): AMFI, NSE/BSE, NPS Trust, Tiingo (each self-hoster's own key), and the RBI reference rate. All fetched daily.
  (Amended 2026-12-11, #57, after review: every public file is fetched each day whether or not anything is held, and history over a fixed window, from 1 January of last year, whatever is held since when; files are filtered on the server, so no request says what the family holds. Tiingo is the one exception: asked only for held tickers, from 1 January of the year each was first held, so it learns the tickers and those years; the screen where its key is set says so. FBIL, then the ECB's whole-history archive, fill what RBI leaves. The operator turns every market data request off with `MARKET_DATA=off`; the README lists every host the server asks.)
- **INDmoney Cross-check:** optional per Member. Each day Almirah compares its holdings against INDmoney's snapshot, and a difference above the threshold becomes a Review item. INDmoney may also supply Balance snapshots for balance-only Accounts (EPF, NPS, PPF). It never writes Transactions or Holdings. This is in v1 if the INDmoney task confirms that a self-hosted MCP client works; otherwise it moves to after v1.
  (Amended 2026-12-12, #59 review: a connection is exactly one Member's, to exactly one service: INDmoney's redirect must come back to a browser signed in as the Member who began that sign-in, and the confirm names that attempt; the OAuth endpoints are taken once, from one recorded origin, and kept with the connection; a disconnect or reconnect cancels a check running. An imported value goes on by itself only on the Member's own Private Account; on an Account others see it waits for the Member's decision, the same one a Private statement gets (TXN-25, `finance.statement-private`, "always for this Account"). On one day a Member's own value wins over an imported one.)
- **No broker APIs in v1.** The depository CAS covers demat holdings.
- **No reverse-engineered APIs for Finance, ever.** (Health may allow them per app, which the Health map decides.)

## Considered Options

- **Gmail filters forwarding to a dedicated mailbox:** rejected. Improvements don't reach existing filters, and history can only be backfilled with Google Takeout.
- **IMAP with an app password:** rejected. It hands over a password, breaks when the Google password changes, and Google keeps narrowing where app passwords work.
- **INDmoney as the holdings system of record:** rejected. It provides no transactions or history, its MCP support is aimed at Claude, and depending on it is exactly what we want to avoid.

## Consequences

- Discovery sends nothing to a cloud AI provider. With a local Discovery model, the masked subject lines of likely-finance mail go to it; otherwise the check in code decides alone, and suggests more senders a model would have ruled out.
- The server holds tokens to every Member's full mailbox. This is part of the security baseline (where secrets live).

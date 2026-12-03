# Which existing parsers can Almirah use for CAS PDFs and Indian bank alert emails?

Research for issue #18. Checked 2026-11-28 against the repos, source code, tests and npm/PyPI metadata linked below. I ran every package listed under "Hands-on" in a scratch directory on Node 22, using only synthetic PDFs and messages (fake PAN `ABCDE1234F`, invented amounts). No real statements or emails were used.

**Answer**
- **CAS PDFs:** port casparser (MIT) to TypeScript on top of **`@embedpdf/pdfium`**, a PDFium WASM build (MIT, plus PDFium's BSD licence). It exposes every PDFium call casparser makes, and in my test it opened RC4, AES-128 and AES-256 PDFs with the password. The core is about 5,700 lines of Python. For checking the port, run the real casparser on the developer's own machine as a parity oracle. It never ships.
- **Don't adopt xfina for CAS yet.** It reads CAMS CAS only: no KFintech-generated CAS and no NSDL/CDSL. v0.10.0 rejected my AES-encrypted test PDFs as "incorrect password". It has one maintainer and its fixtures are private.
- **Alert emails:** port **akhilnarang/bank-email-parser** (Python, MIT, 18 banks, 85 email types, 256 tests on synthetic HTML). transaction-sms-parser (TS, MIT) is fine as a generic fallback for SMS and prose emails, but its public test corpus is a single example, and it fails on table-layout emails.
- **Fallback:** if no deterministic parser matches, hand the text (from unpdf or HTML-to-text) to the LLM extractor. A separate prototype ticket covers that.

## Comparison

| Option | Covers | Accuracy evidence in repo | License | Health | Effort to adopt in Node/TS |
|---|---|---|---|---|---|
| **xfina** (`xfina-wasm` on npm) | CAMS CAS (PDF), SBI bank statement (PDF), XLS/CSV statements for Axis/BoB/HDFC/ICICI banks and Axis/HDFC/ICICI cards, IBKR, market data. **No** KFintech CAS, NSDL/CDSL CAS or alert emails | Integration tests read a private `../xfina-test-data` corpus and are skipped in CI. No public fixtures | Apache-2.0 | v0.10.0 (2026-10-24), 21 npm versions since 2026-06, 5 stars, 1 contributor (286 commits), 11 open issues | Lowest: `npm i`, `initSync`, `parse(bytes,{password})`. But AES PDFs failed in my test, and it covers only part of what we need |
| **casparser → TS port** | CAMS and KFintech (detailed and summary), NSDL and CDSL demat CAS | e2e tests run on encrypted fixtures (`tests/files.enc`) that are decrypted in CI. Plus unit tests. About 4,800 test lines | MIT (also casparser-isin, MIT) | v1.4.1 (2026-08-30), pushed 2026-11-23, 241 stars, 99 forks, 21 open issues | Medium–high: about 5,700 lines to port (breakdown below). Parity is checkable against the Python original on local PDFs |
| **unpdf** (pdf.js) | Generic text and positioned text items from any PDF | n/a (library) | MIT (pdf.js Apache-2.0) | v2.2.3 (2026-11-26), 1.3k stars | Trivial. Opens encrypted PDFs via `{ password }` (tested) |
| **@embedpdf/pdfium** | Full PDFium C API in WASM | n/a | MIT + PDFium BSD-3 | v2.15.1 (2026-09-16), repo pushed 2026-11-28, 4.7k stars | Low-level (malloc/HEAP pointers), but a 1:1 match for casparser's `pypdfium2.raw` calls |
| **transaction-sms-parser** | Generic regexes for SMS from Indian banks, cards and wallets | 1 public example row (`tests/testCases.example.xlsx`). The real `testCases.xlsx` isn't committed. CI runs lint and spelling only | MIT | v3.3.3 (2026-05-27), 25 versions since 2022, 62 stars, 6 open issues | Trivial to install. OK on SMS and prose emails, wrong on table emails (see below) |
| **bank-email-parser** (akhilnarang) | Alert **emails** from AU, Axis, BoB, BoM, Equitas, HDFC, HSBC, ICICI, IDFC, IndusInd, Jupiter, Kotak, OneCard, Revolut, SBI, Slice, UBoI, Yes Bank (85 email types) | 256 pytest tests with inline synthetic HTML, plus a "no raw email files tracked" hygiene test | MIT | Pushed 2026-11-25, 100+ commits, 2 contributors, 0 stars, not on PyPI | Medium: about 6,500 lines of Python regex and BeautifulSoup, ported to TS with an HTML parser. Fixtures port as-is |
| **LLM extraction** | Anything with text | Separate prototype ticket | n/a | n/a | Fallback only |

## xfina

- What it reads: running `formats()` on v0.10.0 lists `mf-cams` (PDF, password), `ba-sbi` (PDF, password), `ba-axis|bob|hdfc|icici` (XLS), `cc-axis|hdfc|icici` (XLS/XLSX/CSV), `is-ibkr` (CSV), an SBI forex rate sheet and 11 market-data formats. The README marks KFinTech CAS "TODO" ([README][xf-readme]), and issue #10 asks for "CAMS + KFinTech combined PDF support generated via KFinTech" ([issues][xf-issues]). It has no depository (NSDL/CDSL) CAS parser and no email or SMS parsers. Issue #12 ("Spike: … Emailed PDFs") is open.
- Output: an envelope `{format, category, institution, detection, validation, data}` or `{error:{kind}}`. Error kinds include `password_required`, `incorrect_password` and `unrecognized_format`. The CLI's `--schema rebit` emits strict ReBIT JSON ([README][xf-readme], `xfina_wasm.d.ts`).
- How it reads PDFs: through `pdf-extract` 0.7.12 and `lopdf` **0.34.0** (Cargo.lock), and `doc.decrypt(pw)` maps any error to `IncorrectPassword` (`src/decode/pdf.rs`). lopdf's CHANGELOG lists "Support AES encryption and revision 4" and "Implement 256-bit AES-CBC crypt filter" under **0.35.0** ([lopdf CHANGELOG][lopdf-cl]). That fits what I saw:
- Hands-on (xfina-wasm 0.10.0, synthetic one-page CAS-like PDF, correct password):

  | Cipher (generator) | xfina result |
  |---|---|
  | none | parsed as `mf-cams` |
  | RC4-40 / RC4-128 (@cantoo/pdf-lib) | parsed as `mf-cams` |
  | AES-128 / AES-256 (@cantoo/pdf-lib) | `incorrect_password` |
  | RC4-128 / AES-128 / AES-256 (mupdf) | `incorrect_password` |
  | unencrypted file + any password | `incorrect_password` (a password on a plain PDF is treated as an error) |

  I don't know which cipher real CAMS, KFintech, NSDL and CDSL PDFs use (see the last section). The maintainer's private CAMS corpus passes, so real CAMS files are probably in a form lopdf 0.34 can decrypt.
- The CAMS parser is about 57 KB of Rust (`src/mutual_funds/{cams,cas,layout}.rs`, `cas.rs` is 1,247 lines). It groups glyphs into lines with a 2 pt y-tolerance and drops the rotated watermark glyphs.
- Verdict: worth watching, since it is the only maintained Apache/MIT parser with ReBIT output and it covers XLS bank statements. Not the CAS solution today.

## casparser port

Source: commit `75d39aa` (2026-11-23) ([repo][cp-repo]).

- Inputs: original CAS PDFs from CAMS and KFintech (detailed and summary) and NSDL and CDSL. It rejects re-printed or "print to PDF" copies (it checks the watermark and generator metadata) and MF Central statements ([README][cp-readme]).
- Size in raw lines (about 4,300 without blank lines and comments):

  | Part | Files | Lines |
  |---|---|---|
  | PDF layout layer | `parsers/extract.py`, `parsers/pageobj.py` | 884 |
  | CAMS/KFintech | `cams_detailed.py` 1,033, `cams_summary.py` 462 | 1,495 |
  | NSDL/CDSL | `nsdl.py` 1,216, `cdsl.py` 881 | 2,097 |
  | Shared (detect, investor, classify, ISIN lookup, utils, types) | | 1,205 |
  | **Core total** | | **5,681** |
  | Not needed | `cli.py` 686, `analysis/gains.py` 912 (capital gains) | |

- PDF features it relies on: `pypdfium2.raw` ctypes calls (`pyproject.toml` pins `pypdfium2>=5,<7` "we use the raw ctypes surface"). Specifically:
  - `FPDFPage_CountObjects`/`GetObject` and `FPDFFormObj_*`, giving one atom per text-show op
  - `FPDFTextObj_GetText`
  - `FPDFPageObj_GetBounds` and `GetMatrix`, to find rotated watermark text
  - `FPDFTextObj_GetFont` and `FPDFFont_GetBaseFontName`, to drop Devanagari "Mangal" atoms
  - `FPDFText_GetTextObject` and `FPDFText_GetCharOrigin`, for per-glyph baselines
  - opening with a password

  It then rebuilds lines, blocks and columns from y/x tolerances (`pageobj.py` docstring).
- ISIN/AMFI mapping comes from the separate `casparser-isin` database (MIT, pushed 2026-10-26). In TS that can be replaced by the AMFI scheme master Almirah already plans to fetch (see `research/indian-investments.md`).
- Porting route: `@embedpdf/pdfium` exports every function listed above (checked in `dist/index.d.ts`). In my test it loaded password-protected PDFs in Node and returned glyph origins, text-object counts (one per `Tj`) and real base font names (`Helvetica`). That makes the layout layer a mechanical port rather than a redesign. pdf.js `getTextContent()` would also work, but it reports internal font IDs (`g_d12_f1`, generic `fontFamily`) instead of base font names, and it splits and merges runs by its own heuristics. So the Mangal filter and the column grouping would need rework.
- Effort (my estimate): about 1–2 weeks for the PDFium layer plus CAMS/KFintech detailed, and another 1–2 weeks for NSDL/CDSL. Ported regexes carry over mostly as-is. Python `re` named groups map to JS `(?<name>)`.
- Accuracy evidence: casparser's e2e fixtures are encrypted (`tests/files.enc`, decrypted in CI from secrets), so nobody outside can reuse them. Plan: a dev-only script runs Python casparser and the TS port on the developer's own CAS PDFs and diffs the JSON. Those PDFs are never committed, because the repo is public.
- Upstream drift: the last 100 commits span 2025-02 to 2026-11, mostly layout fixes such as "keep MF holdings whose ISIN wraps at U+0002". Plan to re-sync from upstream periodically.

## PDF text extraction in Node

Hands-on on the same synthetic PDF, encrypted 3 ways by mupdf 1.28.6 (RC4-128, AES-128 R4, AES-256 R6) plus one AES-256 file from @cantoo/pdf-lib:

| Library | No password | Wrong password | Correct password |
|---|---|---|---|
| unpdf 2.2.3 (`getDocumentProxy(data,{password})` → `extractText`) | `PasswordException` code 1 "No password given" | code 2 "Incorrect Password" | text OK for all 4 files (about 10 ms, 80 ms on first AES-256 load) |
| @embedpdf/pdfium 2.15.1 (`FPDF_LoadMemDocument(ptr,len,pw)`) | null, `FPDF_GetLastError()` = 4 (password) | same | OK for RC4/AES-128/AES-256. Char origins, 19 text objects, font `Helvetica` |
| xfina-wasm 0.10.0 | see the xfina section | | RC4 only |

- unpdf passes options straight to pdf.js `getDocument` (`dist/index.mjs`), so `password` works, even though the README doesn't mention it (that gap was flagged in `research/cloudflare-workers.md`).
- Not adopted: `mupdf` npm (AGPL-3.0, so a dev tool only; I used it to generate test files). `pdf-parse` and `pdf2json` are pdf.js wrappers with no advantage over unpdf.
- So the depository CAS password (the PAN, in capitals) can be supplied at parse time by either library. Almirah must keep the PAN as a secret field per Member.

## Bank alert parsers

### transaction-sms-parser
- About 600 lines of TS (`src/library/*`). It finds the amount as the token after "rs." (it maps INR to rs.), picks the debit/credit type from keyword lists, and gets the account from "a/c"/"card" tokens ([repo][tsp-repo]).
- Hands-on (v3.3.3) with synthetic text. Email HTML was stripped to text first:

  | Input | Result |
  |---|---|
  | SMS: a/c debit with balance | correct (amount, type, account, balance) |
  | SMS: UPI debit | correct, VPA as merchant. Reference number missed |
  | SMS: card spend | correct |
  | Email, prose UPI debit | correct (same as SMS) |
  | Email, prose NEFT credit with footer | correct |
  | Email, card spend "Thank you for using your Credit Card … for INR 1,250.50" | **type = credit** (wrong: "Credit Card" and "Credit Limit" match the credit keywords, and "using" isn't a debit keyword) |
  | Email, label/value table with `₹` | **amount and account empty** |

- So the regexes do work on email bodies when the email is a prose sentence like an SMS. They fail on the table-layout emails many banks send. The public repo has no real test corpus.

### bank-email-parser (akhilnarang)
- "Parse Indian bank transaction alert emails into structured data." API: `parse_email(bank, html)` → `ParsedEmail` ([repo][bep-repo]).
- It has a parser class per bank and email type (for example HDFC has UPI, card debit, reversal, cheque, RuPay-UPI, IMPS, NEFT, transfer and credit alerts). Each uses anchored regexes over normalised text plus `extract_table_pairs` for 2-column tables (`parsing/html.py`). The regexes record the variants seen over time, for example the "classic" and "newer" HDFC UPI debit wordings.
- 256 tests on inline synthetic HTML, plus a test that fails if `.eml/.msg/.mbox/.pst` files are tracked. That fixture style suits a public repo.
- Risk: one active maintainer (95 of about 114 commits), 0 stars, not on PyPI (404). Effort: about 6,500 lines of Python to port, mainly mechanical regex work. We could port only the banks the family uses (HDFC 939, ICICI 567, SBI 519, Axis 423, Kotak about 940 lines).
- No other open-source parser for Indian bank alert emails turned up on GitHub or npm. The closest hits are for Pakistani (`LRxDarkDevil/BankEmailParser`), Korean and South African banks. PennyWise (Kotlin, AGPL-3.0) parses SMS and serves as design reference only (`research/prior-art.md`).

## Facts later decisions depend on

1. **CAS cipher:** which encryption (`/V`, `/R` in the `/Encrypt` dict) real CAMS, KFintech, NSDL and CDSL CAS PDFs use. Check locally on a real file without publishing it. If any use AES, xfina 0.10.0 can't read them until it moves to lopdf ≥ 0.35.
2. `@embedpdf/pdfium` runs in Node and exposes casparser's exact PDFium calls, so the port is mechanical. pdf.js (unpdf) also decrypts, but it hides base font names and has its own text-run heuristics.
3. casparser's core is about 5,700 lines (layout 884, CAMS/KFintech 1,495, NSDL/CDSL 2,097, shared 1,205). Its fixtures are private, so parity testing needs our own local PDFs and a dev-only Python run.
4. bank-email-parser covers 18 banks and 85 email types with synthetic fixtures, and is MIT. It is the only Indian alert-email parser found. It has a single maintainer.
5. transaction-sms-parser handles SMS-like prose but misreads table emails and card-spend emails. It has no public test corpus.
6. xfina emits ReBIT-style JSON and covers XLS bank statements and CAMS CAS, but has no NSDL/CDSL or KFintech-generated CAS. It is worth re-checking when it bumps lopdf or adds KFintech (issue #10).

[xf-readme]: https://github.com/xfina-dev/xfina/blob/main/README.md
[xf-issues]: https://github.com/xfina-dev/xfina/issues
[lopdf-cl]: https://github.com/J-F-Liu/lopdf/blob/master/CHANGELOG.md
[cp-repo]: https://github.com/codereverser/casparser
[cp-readme]: https://github.com/codereverser/casparser/blob/main/README.md
[tsp-repo]: https://github.com/saurabhgupta050890/transaction-sms-parser
[bep-repo]: https://github.com/akhilnarang/bank-email-parser

Other primary sources: npm metadata (`npm view`) for xfina-wasm, unpdf, pdfjs-dist, @embedpdf/pdfium, mupdf, transaction-sms-parser; [casparser-isin](https://github.com/codereverser/casparser-isin); [unpdf](https://github.com/unjs/unpdf); [embed-pdf-viewer](https://github.com/embedpdf/embed-pdf-viewer); GitHub API repo, commit and contributor metadata for each repo.

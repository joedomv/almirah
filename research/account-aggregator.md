# Can a self-hoster pull their own bank data through Account Aggregator?

Researched 2026-11-26 for issue #2.

**Answer:** **Not viable.** A self-hosting family has no legitimate way to receive AA data on its own server. RBI only lets a *Financial Information User* (FIU) receive AA data, and an FIU must be registered with and regulated by RBI, SEBI, IRDAI, PFRDA or the Department of Revenue. Sahamati says plainly that an unregulated fintech cannot be an FIU. Providers like Setu and Finvu are technology providers (TSPs) for entities that are already regulated. None offers a personal or non-business tier, and their sandboxes return only mock data. AA apps such as OneMoney and Finvu do let a user view their own data in the app through "self consent", but no export is documented. For v1, Almirah should import the exports people already get: CAS PDFs from NSDL, CDSL, CAMS and KFintech (mutual funds and demat holdings), plus bank statement downloads. Revisit AA only if the rules or the products change (see "What would change this").

## 1. Who may receive AA data

- RBI Master Direction NBFC-AA (updated 2024-09-06) defines a "financial information user" as an entity "registered with and regulated by any financial sector regulator". The regulators listed are RBI, SEBI, IRDAI, PFRDA and the Department of Revenue. [RBI MD][rbi-md]
- The same Direction defines AA business as retrieving financial information and "consolidating, organizing and presenting such information to the customer or any other financial information user". In law the customer can receive the data, but only through the AA's own interface. [RBI MD][rbi-md]
- "No financial information of the customer accessed by the Account Aggregator ... shall reside with the Account Aggregator". So the AA cannot hold your data and serve it back to you later through an API. [RBI MD][rbi-md]
- Sahamati FAQ: "FIPs and FIUs are data fiduciaries that are licensed, regulated entities (REs)". To the question "We are a Fintech startup not regulated by any of the regulators ... Can we be an FIU?" it answers "No, you cannot be an FIU or FIP if you are not a regulated entity." [Sahamati FAQ][sah-faq]
- To onboard, an FIU needs regulator registration, an FIU module built to the ReBIT spec, sandbox testing, UAT, an audit by a Sahamati-empanelled auditor, and a listing in the Central Registry. Sahamati also expects "every entity needs to be a FIP first and then an FIU". [Sahamati FIU][sah-fiu]
- The FIU's purpose must match the charter it is licensed for. [Sahamati RE membership][sah-re]

**Implication:** an individual or family running Almirah cannot be an FIU. No licence exists for "personal FIU".

## 2. FIU-as-a-service providers

| Provider | What it actually is | Personal or non-business route? |
|---|---|---|
| Setu | A TSP and AA gateway. "Setu is a TSP that can help you become an FIU". It requires the customer to be regulated by RBI, SEBI, IRDA or PFRDA. [Setu licences][setu-lic] Its customers are lenders, banks and NBFCs, neobanks, and PFM apps (Jar, smallcase, Spenny). Unregulated parties can only take part as TSPs or resellers building flows *for* regulated entities. [Setu support][setu-biz] | No. Sandbox uses a mock FIP only. [Setu docs][setu-docs] |
| Finvu (Cookiejar Technologies) | A licensed NBFC-AA. It offers an FIU sandbox with "simulated FIP" test data. [Finvu sandbox][finvu-sb] | No. Production needs a regulated FIU. |
| OneMoney (FinSec AA) | A licensed NBFC-AA. It offers consumers in-app "self consent". [OneMoney][om] | No FIU tier for individuals. |
| Anumati and the other AAs | Licensed NBFC-AAs, bound by the same Direction. | No route found. |

Pricing: RBI requires each AA to have a board-approved pricing policy that is "transparent and available in public domain". [RBI MD][rbi-md] In practice FIU pricing is negotiated per contract and Setu publishes no public rate card. The per-fetch figures circulating online (roughly ₹2.5–30 per fetch, plus setup costs in the lakhs) come from secondary sources. I did not verify them against any provider's own pricing page. That doesn't change the answer, because the problem is eligibility, not cost.

Using a regulated partner (for example, a family member's employer bank, or an RIA) as a pass-through doesn't work either. The data goes to that FIU for *its* licensed purpose, not to a third-party self-hosted server.

## 3. What the account holder can get themselves

- **AA app self-view.** OneMoney says "You can view your bank account details and transactions by approving a self consent". [OneMoney][om] Finvu says "view your aggregated financial information by giving a consent to Finvu". [Finvu app][finvu-app] Neither documents an export (CSV, JSON or PDF) or an API. Sahamati's FAQ describes the AA app as showing consents, revocations and a log of data requests. [Sahamati FAQ][sah-faq] **This cannot feed Almirah programmatically.**
- **CAS (Consolidated Account Statement).** SEBI has required depositories (NSDL, CDSL) to issue a monthly CAS covering demat holdings and MF folios since March 2015 (CIR/MRD/DP/31/2014). Since 2024-08-01, email is the default delivery. [SEBI investor CAS][sebi-cas] [CDSL CAS FAQ][cdsl-cas] [NSDL SEBI circular][nsdl-circ] CAMS and KFintech also send an on-demand e-CAS covering all MF folios across AMCs, in summary or detailed form, as a password-protected PDF. [AMFI CAS][amfi-cas] **This is the best self-service source for wealth data.**
- **Bank statements.** Every bank's net-banking offers PDF or CSV statement downloads. Formats vary by bank.

## 4. What AA would cover (if it were reachable)

Live FI types per Sahamati (page updated 2024-12-15): [Sahamati FI types][sah-fi]

| Asset type | Live on AA? | Source FIPs |
|---|---|---|
| Savings and current accounts | Live | Banks. Limited to **savings accounts held by a single person**; only some banks support sole-proprietor current accounts. [Sahamati bank account types][sah-banks] |
| Fixed and recurring deposits | Live (FI type), but coverage varies by bank | Banks, deposit-taking NBFCs |
| Equities, MF units, ETFs, REIT, InvIT, AIF | Live | NSDL and CDSL (up to 2 years of history); CAMS and KFintech RTAs for MF/SIP. [Sahamati non-bank FIPs][sah-nonbank] (as of 2026-05-29) |
| Life and general insurance | Live for a subset of insurers (for example LIC, HDFC Life, ICICI Pru, SBI Life, ICICI Lombard, Niva Bupa, Care) | [Sahamati non-bank FIPs][sah-nonbank] |
| NPS | Live | CAMS, KFintech and Protean CRAs. [Sahamati non-bank FIPs][sah-nonbank] |
| GST returns | Live | GSTN |
| Bonds, debentures, G-secs, CP, CDs, EPF, PPF | **Not live** (proposed) | [Sahamati FI types][sah-fi] |

Ecosystem size: 174+ FIPs and 596+ FIUs. [Sahamati ecosystem][sah-eco] I couldn't extract the per-bank table on Sahamati's dashboard (it renders client-side), so whether any specific bank is live should be checked there if it ever matters.

Gaps that matter for a *family* app even if AA were reachable: joint accounts (only single-holder savings are supported), EPF and PPF, and bonds.

## 5. Conclusion

**Not viable**, for v1 or later, under the current rules. AA data only flows to regulated FIUs, and no provider sells a personal or self-host tier.

Recommended v1 path: import **CAS PDFs** (one file covers MF and demat across all brokers and AMCs) and **bank statement exports**.

### What would change this (worth re-checking yearly)

- RBI widens the FIU definition, or adds a "customer as recipient" API so the AA can deliver to the customer's own endpoint.
- An AA adds an **export** of self-consented data (file or API) in its consumer app.
- A regulated FIU launches a "bring your own data" export product for individuals.

## Sources

[rbi-md]: https://rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=10598
[sah-faq]: https://sahamati.org.in/faq/
[sah-fiu]: https://sahamati.org.in/financial-information-user-fiu
[sah-re]: https://sahamati.org.in/?p=3183
[sah-fi]: https://sahamati.org.in/data-fi-types-available-on-aa/
[sah-banks]: https://sahamati.org.in/account-types-activated-by-banks-on-aas/
[sah-nonbank]: https://sahamati.org.in/fi-types-activated-by-non-banking-fips-on-aa/
[sah-eco]: https://sahamati.org.in/?p=2301
[setu-lic]: https://docs.setu.co/data/account-aggregator/licenses-and-go-live/licenses
[setu-biz]: https://support.setu.co/support/solutions/articles/81000410132-which-businesses-does-setu-cater-to-and-what-are-setu-s-offerings-within-aa-
[setu-docs]: https://docs.setu.co/data/account-aggregator
[finvu-sb]: https://finvu.github.io/sandbox/get_started
[finvu-app]: https://play.google.com/store/apps/details?id=com.finvu&hl=en_IN
[om]: https://onemoney.in/consumers.html
[sebi-cas]: https://investor.sebi.gov.in/consolidated_account_statement.html
[cdsl-cas]: https://www.cdslindia.com/cas/faq.html
[nsdl-circ]: https://nsdl.co.in/downloadables/pdf/2024-0093-_Policy-_SEBI_Circular_on_Dispatch_of_Consolidated_Account_Statement_(CAS)_for_all_securities.pdf
[amfi-cas]: https://www.amfiindia.com/investor-corner/investor-center/cas.html

- RBI, Master Direction – NBFC Account Aggregator (Reserve Bank) Directions, 2016 (updated 2024-09-06): <https://rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=10598>
- Sahamati FAQ: <https://sahamati.org.in/faq/>
- Sahamati, Financial Information User: <https://sahamati.org.in/financial-information-user-fiu>
- Sahamati, RE membership: <https://sahamati.org.in/?p=3183>
- Sahamati, FI types available on AA: <https://sahamati.org.in/data-fi-types-available-on-aa/>
- Sahamati, account types activated by banks: <https://sahamati.org.in/account-types-activated-by-banks-on-aas/>
- Sahamati, FI types activated by non-banking FIPs: <https://sahamati.org.in/fi-types-activated-by-non-banking-fips-on-aa/>
- Sahamati, ecosystem map: <https://sahamati.org.in/?p=2301>
- Setu, licences: <https://docs.setu.co/data/account-aggregator/licenses-and-go-live/licenses>
- Setu support, businesses served: <https://support.setu.co/support/solutions/articles/81000410132-which-businesses-does-setu-cater-to-and-what-are-setu-s-offerings-within-aa->
- Setu AA docs: <https://docs.setu.co/data/account-aggregator>
- Finvu sandbox: <https://finvu.github.io/sandbox/get_started>
- Finvu app listing: <https://play.google.com/store/apps/details?id=com.finvu&hl=en_IN>
- OneMoney consumers: <https://onemoney.in/consumers.html>
- SEBI investor site, CAS: <https://investor.sebi.gov.in/consolidated_account_statement.html>
- CDSL CAS FAQ: <https://www.cdslindia.com/cas/faq.html>
- NSDL, SEBI circular on CAS dispatch (2024): <https://nsdl.co.in/downloadables/pdf/2024-0093-_Policy-_SEBI_Circular_on_Dispatch_of_Consolidated_Account_Statement_(CAS)_for_all_securities.pdf>
- AMFI, CAS: <https://www.amfiindia.com/investor-corner/investor-center/cas.html>

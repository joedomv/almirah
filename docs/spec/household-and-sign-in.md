# Spec: Household and sign-in

**Status:** approved by the owner on 2026-12-09. Decisions come from [ADR 0004](../adr/0004-sign-in-and-private-enforcement.md), [ADR 0008](../adr/0008-shared-core-ready-for-health.md), [ADR 0009](../adr/0009-areas-and-the-shared-core.md) and [ADR 0010](../adr/0010-packaging-and-remote-access.md).

## Purpose

Let a family create its Almirah, sign in on their devices, and trust that a Private record is seen only by the people allowed to see it.

## Scope

- **In:** first run, sign-in, devices, invites, Persons, Dependents, Guardians, the visibility rules and how they are enforced, a Member leaving.
- **Out:** the onboarding checklist after sign-in (see *App shell and onboarding*), where secrets are stored (see *Backups and operations*).

## Requirements

### First run

- **HH-1** While no Member exists, the server serves a `/setup` page that it renders itself.
- **HH-2** The page shows nothing but a field for the **setup password** until it is entered. The operator sets it as `SETUP_PASSWORD` in `.env`; if none is set, the server generates a 128-bit code on start and prints it in its logs instead. A set setup password is at least 12 characters and is never logged. While it is shorter, or still the example from `.env.example`, setup stays shut and the logs say why. After 5 wrong setup passwords, every attempt is refused for 15 minutes.
- **HH-3** The right setup password shows a QR code, carrying the server URL and, in the URL's fragment, a **pairing token** and the server's public key, beside the setup form. The QR code is not a link, and no setup page may be cached. The pairing token is required to create the Almirah. It works once, expires 5 minutes after it is shown, and showing a new one cancels the old. Nothing on the page depends on the address a request appears to come from.
- **HH-4** Setup mode closes 30 minutes after the container starts. Restarting the container reopens it.
- **HH-5** Once the first Member exists, `/setup` returns 404, permanently: after a restart too, and when the server also serves the web app.
- **HH-6** Setup creates the Almirah (a name and a Home currency, INR by default) and the first Member (a name, an email and a password).

### Sign-in and devices

- **HH-7** A Member signs in with their email and a password of at least 12 characters. The email only names the login: the Almirah never sends mail to it.
- **HH-8** A Member can add a passkey and TOTP. The password always remains usable. With TOTP on, sign-in asks for the password and then a code; turning it on gives backup codes, each good once in place of a code. A passkey is added and used in the web app only: the iOS app says so instead of offering one (ADR 0004).
- **HH-9** Each device gets its own long-lived session. The iOS app keeps it in the Keychain, and the web app in an HTTP-only cookie.
- **HH-10** A Member can list their devices and revoke any one. A revoked device is signed out on its next request.
- **HH-11** After 5 failed sign-ins for one account, further attempts are refused for 15 minutes. Failures are counted by the email typed, whether or not a Member has it, so the refusal does not reveal who has an account. A password reset ends the refusal.
- **HH-12** A Member who forgot their password is helped by another Member, who creates a single-use reset link, or by the server operator running `almirah reset-password <email>`, which prints one. A link lasts one hour, and making a new one cancels the old. Using it signs that Member out of every device. Creating a link changes what the Almirah shares (HH-29), so a Limited Member cannot.

### Roles and invites

- **HH-13** A Member is a **Full Member** or a **Limited Member**. The first Member is a Full Member, and there is always at least one.
- **HH-29** A Full Member sees every record that is not Private, and can change what the Almirah shares: People, invites, roles, Tracked senders, Categories and Payees, backup targets, model settings and secrets held by the Almirah.
- **HH-30** A Limited Member sees only the records they own. They can connect their own Gmail and INDmoney, confirm their own Accounts, upload their own Documents, set their own PDF passwords, act on their own Review items, manage their own devices, and use Ask over their own records. Every other change is refused.
- **HH-31** A Full Member can raise a Limited Member to Full. A Full Member's role can be lowered only by that Member, and never when they are the last Full Member.
- **HH-32** Every endpoint and every Ask tool declares the role it needs. One with no declaration refuses every request. An endpoint, or the route group it belongs to, declares its role as the first check it runs: anyone, any signed-in Member, or a Full Member. The web app's files are for anyone but never answer an `/api` path. Of the sign-in library's endpoints, only those the app uses are reachable, each declared as anyone or signed-in Member; the rest answer 404.
- **HH-14** A Full Member creates an invite as a QR code and a link, choosing its role and, for a Limited Member, any Guardians. It works once and expires after 24 hours. It carries the server URL (`PUBLIC_URL`, else the address the request came in on, as OPS-6 and OPS-7 say), an invite token and the server's public key.
- **HH-15** Accepting an invite creates a Person and a Member with their own password.
- **HH-16** A Full Member can cancel an invite that has not been used.

### Persons, Dependents and Guardians

- **HH-17** A Person has a name, a date of birth and a relationship within the family. Nothing else is held on the Person.
- **HH-18** A Full Member can add a Dependent, and must name at least one Full Member as Guardian.
- **HH-19** A Full Member can change Guardians. A Dependent always has at least one. A Limited Member can have Guardians, and the app shows them who their Guardians are, by name: the one thing about another Person a Limited Member is told. A Full Member who is a Dependent's only Guardian cannot lower their role or leave until another Guardian is named.
- **HH-20** A Dependent gets a login through an invite bound to that Person, as a Limited or a Full Member. They keep their records and ownership. Guardianship ends when a person becomes a Full Member, and from then on their former Guardians cannot see their Private records.

### Visibility

- **HH-21** A Viewer can see a record when any of these holds: the Viewer is its Owner; the Viewer is a Guardian of its Owner; the Viewer is a Full Member and the record is not Private. A record owned by the Almirah is therefore seen by Full Members only.
- **HH-22** Only a record's Owner, or a Guardian of its Owner, can mark it Private. A record owned by the Almirah cannot be Private. The same holds for changing who owns a record: only its Owner as it stands, or their Guardian, can hand it to someone else; any Full Member can take on a record the Almirah owns.
- **HH-23** Every read goes through `scoped(viewer)`. Routes and Ask tools are never given the raw database. An Area is handed a core with no database in it, and an import rule stops it importing one. The exception is the core's sign-in code (setup, better-auth, devices, invites, reset links, and building the Viewer from the `guardian` table): it works on the sign-in tables, which have no declaration and so cannot be read through `scoped(viewer)` at all.
- **HH-23a** Writes go through `scoped(viewer)` too. A Viewer can add or change only a record they can see, before and after the change. A change that points at a record the Viewer cannot see is refused exactly as if that record did not exist.
- **HH-24** Every table declares either "has Owner and Private" or "inherits from" another table. A table with no declaration cannot be read through `scoped(viewer)`. A table with no Owner column is owned by the Almirah, and a Person's own record is owned by that Person. A declaration carries a made-up example record, which the privacy suite uses.
- **HH-25** A privacy test suite runs against every declared table, every endpoint and every Ask tool. It fails if one Member can get another Member's Private record by any path, including totals, search and counts. It finds the tables and endpoints by itself, and fails on a table with neither a declaration nor a stated reason to have none, and on an endpoint it has no request for. It checks that every endpoint answers a Member the same whether or not another Member's Private records exist. The one thing an answer may say about hidden records is "As visible to you" (APP-10).
- **HH-26** Wherever a Member marks something Private, the app says: "Private hides this from other Members in Almirah. It doesn't hide it from whoever runs the server."

### Leaving

- **HH-27** A Member can deactivate their own login. Their sessions, password, passkeys, TOTP and any reset link for them end, and a Member who has left is never given a session. Their Person stays, so history still adds up. The last Full Member cannot leave, nor the only Guardian of a Dependent. Each record they own that others can see (a shared Account) stays, and they choose its new Owner as they leave: another Person, or the Almirah, which the app suggests. This hand-over is an exception to HH-23a: it is made even when the leaving Member will not see the record afterwards. (Final review, health 1.) Nothing that links a Private record to a shared one can stop a Member leaving: a Transfer between a shared Account and one of theirs that goes is deleted with it (whichever end goes, or the Account it went into), and the shared side stays as a plain Transaction, uncategorised, in spending again.
- **HH-28** Leaving is two steps. First the Member saves their Private records as one archive, as often as they like; nothing changes and they stay signed in. The archive is a tar file (macOS and Windows 11 open it by themselves) holding `records.json` and each Private Document's file, named by its content hash; it is streamed one Document at a time, and is sent only while the records still have the digest the Member was given, so the file saved is the one leaving confirms. The digest covers the Documents too, since each record names its file by content hash. Then they confirm, sending back the digest of the archive they saved. The server accepts it only if it is the digest of their Private records as they stand, and then, in one transaction, hands over their shared records, deletes the Private ones and ends their login (HH-27). Dismissing the iOS share sheet is not a save. Records owned by the Almirah stay.

## Data

| Table | Holds |
|---|---|
| `almirah` | name, Home currency, the server's key pair |
| `person` | name, date of birth, relationship, Member or Dependent |
| `member` | Person, name, email, role (Full or Limited), status (managed by better-auth) |
| `credential` | Member, password hash (managed by better-auth, which calls it `account`; renamed because an Account is something with a balance) |
| `session` | Member, device name, last seen |
| `passkey`, `totp` | Member's second factors |
| `invite` | token hash, created by, bound Person if any, expiry, used at |
| `guardian` | the Dependent or Limited Member, the Full Member who is their Guardian |

## API

| Endpoint | Does |
|---|---|
| `GET /setup`, `POST /setup` | First run |
| `/api/auth/*` | Sign-in, passkeys, TOTP, sessions (better-auth) |
| `GET /api/devices`, `DELETE /api/devices/:id` | List and revoke devices |
| `POST /api/reset-links` | Create a reset link for a Member, by email |
| `GET /reset-password`, `POST /reset-password` | The page a reset link opens |
| `GET /api/invites`, `POST /api/invites`, `DELETE /api/invites/:id`, `POST /api/invites/accept` | Invites: list the open ones, create, cancel, accept. Creating takes the address the inviting device reaches the server on, which the link then carries, the role, any Guardians, and the Dependent it is bound to, if any. |
| `GET /api/people`, `POST /api/people`, `PATCH /api/people/:id` | Persons and Dependents |
| `PUT /api/people/:id/guardians` | Set a Person's Guardians |
| `PATCH /api/members/:id/role` | Raise a Limited Member, or lower your own role. `:id` is the Member's Person. |
| `GET /api/members/me/archive` | The digest of the leaving Member's Private records, their shared records, and who can own them next. Changes nothing. |
| `GET /api/members/me/archive.tar?digest=…` | The archive file itself, streamed (409 when the records no longer have that digest). Changes nothing. |
| `POST /api/members/me/leave` | Leave: the archive's digest and a new Owner (a Person, or null for the Almirah) for each shared record. |

## Screens

- **`/setup`:** the setup password field; once it is right, the QR code and the setup form.
- **Sign-in:** server address (or scan a QR code), email and password, then passkey or TOTP if set.
- **Manage → People:** Members, Dependents and their Guardians, invites.
- **Manage → Devices and sign-in:** devices, passkeys, TOTP, change password, leave.

## Acceptance

1. A request to `/setup` without the setup password never receives the QR code or a pairing token, wherever it comes from.
2. Creating the Almirah without a pairing token, or with a used or expired one, fails. One made 31 minutes after start fails.
3. After the first Member exists, `/setup` returns 404, including after a restart.
4. An invite works once. A second use fails, and so does a use after 24 hours.
5. The privacy suite passes: for every declared table, endpoint and Ask tool, Member B never receives Member A's Private record, and B's totals exclude it.
6. A Guardian sees their Dependent's Private record. A Member who is not a Guardian does not.
7. After a person becomes a Full Member, their former Guardian no longer sees their Private records. While they are a Limited Member with that Guardian, the Guardian does.
8. Marking an Almirah-owned record Private is refused.
9. A revoked device's next request is rejected.
10. Six wrong passwords in a row produce a refusal on the sixth, even if it is correct.
11. A Limited Member receives no record they do not own from any endpoint or Ask tool, including records owned by the Almirah, and their totals count only their own Accounts.
12. A Limited Member's request to any endpoint that changes something shared is refused. The test calls every such endpoint.
13. A Full Member cannot lower another Full Member's role, and the last Full Member cannot lower their own.
14. An endpoint added without a role declaration refuses every request.

## Open questions

1. **Removing another Member.** HH-27 covers leaving by choice. Proposal: a Full Member can deactivate a Limited Member; a Full Member is deactivated only by themselves, or by the server operator with `almirah deactivate-member`.
3. **A Limited Member's spending on a Full Member's card** belongs to an Account they do not own, so they cannot see it. Is that right for an add-on card given to a teenager?
2. **Native passkeys** don't work on a tailnet-only `ts.net` address (ADR 0004). For now the iOS app never offers a passkey and explains (HH-8). Should it offer one when the server has a public domain?

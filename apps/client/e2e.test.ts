import { cdslCasPages, createFakeGoogle, createFakeIndmoney, createFakeMarket, fakeAsker, fakeModel, hdfcUpiDebit, iciciCardPayment, iciciOverdraft, jsonInit, madeUpHdfcStatement, madeUpPdf, startSignedIn, testRclone } from '@almirah/server/test-support'
import { fireEvent, within } from '@testing-library/react'
// @ts-expect-error jsdom ships no types, and this file uses three of its options
import { CookieJar, JSDOM } from 'jsdom'
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'

// The end-to-end test: the web app as it is built and shipped, driven in jsdom against a real server on a throwaway database.
// It catches what screen tests with a made-up server cannot, such as a request the real server would refuse.
// Extend it with each ticket's main path. It builds the web app first, so it is the slow test of the suite.

let origin = ''
let close = () => {}
// Google, as far as Gmail goes: the server reaches it, and the test plays the person on its consent screen.
const google = createFakeGoogle()
// INDmoney's MCP and OAuth servers (HLD-23), shaped as issue #21 recorded them.
const indmoney = createFakeIndmoney()
let server: Awaited<ReturnType<typeof startSignedIn>>
// The market data feeds (HLD-11), with made-up files: nothing is asked of the internet.
const market = createFakeMarket()
// From the server's start: every weekday of a fortnight back and a few days on has a close for MADE-UP INDUSTRIES; MADE-UP
// FOODS stopped trading four days before. Set before the server starts, since its first daily fetch is at its first tick.
const day = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + offset * 86_400_000)
const isWeekday = (d: string) => ![0, 6].includes(new Date(d).getUTCDay())
for (let offset = -14; offset <= 4; offset++) if (isWeekday(day(offset))) market.price('nse', day(offset), 'INE9MU101018', '1300.00', 'MADE-UP INDUSTRIES LIMITED')
const foodsTraded = [...Array(11).keys()].map((n) => day(n - 14)).filter(isWeekday)
for (const d of foodsTraded) market.price('nse', d, 'INE9MU201016', '50.00', 'MADE-UP FOODS LIMITED')
// The model of the hourly job (CAP-21): asked to extract, it names no account, so its reading waits in Review.
const model = fakeModel({ extraction: { amount: '100.00', last4: null, date: null, direction: 'debit', description: null } })
// Ask's model (ASK-3): it sums November 2026 by Account, then says the total the tool gave, as it is.
const asker = fakeAsker(({ step, messages }) =>
  step === 1 ? { calls: [{ name: 'spending_summary', input: { scope: 'almirah', from: '2026-11-01', to: '2026-11-30', by: 'account' } }] } : { text: `You spent ${[...messages.matchAll(/"total":"([^"]+)"/g)].at(-1)?.[1] ?? 'nothing'} in November 2026.` },
)

beforeAll(async () => {
  const clientDir = mkdtempSync(join(tmpdir(), 'almirah-web-'))
  const build = spawnSync('pnpm', ['exec', 'expo', 'export', '--platform', 'web', '--output-dir', clientDir], { cwd: import.meta.dirname, encoding: 'utf8' })
  if (build.status !== 0) throw new Error(`The web app did not build:\n${build.stdout}\n${build.stderr}`)
  // Backups go through a real rclone, to a local folder.
  await testRclone()
  // Set up already, with the first Member: Asha Example, asha@example.test, "made-up horse battery".
  server = await startSignedIn(undefined, clientDir, undefined, google.fetch, { fake: model.provider, asker: asker.provider }, market.get, indmoney.fetch)
  await server.models.set('parse-fallback', { model: 'fake:model', localOnly: false, fallback: null })
  await server.models.set('ask', { model: 'asker:model', localOnly: false, fallback: null })
  ;({ origin, close } = await server.listen())
  google.register(`${origin}/api/sources/gmail/callback`)
}, 300_000)
afterAll(() => close())

/** One person's browser: its own cookies, kept from page to page. */
function browser() {
  const cookies = new Map<string, string>()
  /** The addresses the app opened in another window, such as Google's consent screen. */
  const opened: string[] = []
  /** Opens a page of the app and returns queries over it, as a screen-reader user would find things. */
  const open = async (path: string) => {
    // A browser sends its cookies when it loads a page too (INDmoney's redirect must arrive signed in, #59 review finding 1).
    const cookieJar = new CookieJar()
    for (const [name, value] of cookies) cookieJar.setCookieSync(`${name}=${value}`, origin)
    const dom = await JSDOM.fromURL(origin + path, {
      cookieJar,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(window: Window) {
        // jsdom has no fetch: the page uses Node's, with this browser's cookies and the Origin header a browser would send.
        const viaNode = async (input: RequestInfo | URL, init: RequestInit = {}) => {
          const { signal: _jsdomSignal, ...rest } = init
          const headers = new Headers(rest.headers)
          if (cookies.size) headers.set('cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '))
          headers.set('origin', origin)
          const res = await fetch(new URL(String(input), window.location.href), { ...rest, headers })
          for (const cookie of res.headers.getSetCookie()) {
            const pair = cookie.split(';')[0]!
            cookies.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1))
          }
          return res
        }
        // Node's forms and files too, so an upload reaches Node's fetch as a real multipart body.
        Object.assign(window, { fetch: viaNode, Request, Response, Headers, FormData, File, Blob, open: (url: string) => void opened.push(url) })
      },
    })
    const page = within(dom.window.document.body)
    const find = { timeout: 20_000 }
    return {
      text: () => dom.window.document.body.textContent ?? '',
      heading: (name: string) => page.findByRole('heading', { name }, find),
      see: (text: string | RegExp) => page.findByText(text, {}, find),
      list: async (name: string) => within(await page.findByRole('list', { name }, find)).queryAllByRole('listitem').map((item) => item.textContent),
      type: async (label: string, value: string) => fireEvent.change(await page.findByLabelText(label, {}, find), { target: { value } }),
      press: async (role: string, name: string) => fireEvent.click(await page.findByRole(role, { name }, find)),
      labelled: async (label: string) => (await page.findByLabelText(label, {}, find)).textContent ?? '',
      /** How many elements match a CSS selector, such as a chart's svg or canvas. */
      count: (selector: string) => dom.window.document.querySelectorAll(selector).length,
      /** Every list on the page, by its label, with how many items it holds. */
      lists: () => [...dom.window.document.querySelectorAll('[role=list]')].map((list: Element) => [list.getAttribute('aria-label') ?? '', list.querySelectorAll('[role=listitem]').length] as const),
      /** Drops a file on the page, as dragging one from the desktop does. */
      drop: (bytes: Uint8Array, name: string) => {
        const event = new dom.window.Event('drop', { cancelable: true })
        Object.defineProperty(event, 'dataTransfer', { value: { files: [new File([new Uint8Array(bytes)], name, { type: 'application/pdf' })] } })
        dom.window.dispatchEvent(event)
      },
      page,
    }
  }
  return { open, opened }
}

/** Signs a Member in on a page, and waits for Home. */
async function signIn(as: ReturnType<typeof browser>, email: string, password: string) {
  const page = await as.open('/')
  await page.heading('Sign in to Almirah')
  await page.type('Email', email)
  await page.type('Password', password)
  await page.press('button', 'Sign in')
  await page.heading('The Example Family')
}


// Acceptance 8, first: the server stays fresh until the tests below add data.
test('a fresh Almirah shows no sample data: every screen on the bar and in Manage says in words what will appear, with no row, figure or chart (acceptance 8, APP-24, APP-31, #55 review finding 11)', async () => {
  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')

  const home = await asha.open('/')
  await home.see('Connect Gmail to begin.')
  // The Get started card, from backups on, for the first Member (APP-24).
  expect((await home.list('Get started'))[0]).toMatch(/^○ Set up backups \(to do\)/)

  // Lists that hold something real on a fresh Almirah: the card itself, Ask's example questions, the shipped Categories
  // (CAT-5), the Google guide's steps, and Asha herself. Any other list holding a row is sample data.
  const real = ['Get started', 'Suggested questions', 'Categories', 'Google setup guide', 'Members']
  // Each screen, with the words that say what will appear there.
  const screens = [
    ['/', 'The Example Family', 'Connect Gmail to begin.'],
    ['/ask', 'Ask', 'No conversations yet.'],
    ['/notifications', 'Notifications', 'Nothing needs a decision.'],
    ['/manage', 'Manage', 'Get started'],
    ['/manage/accounts', 'Accounts', 'No Accounts yet.'],
    ['/spending', 'Spending', 'No spending in this month.'],
    ['/bills', 'Bills', /^No Bills yet\./],
    ['/investments', 'Investments', /^No Holdings yet\./],
    ['/manage/documents', 'Documents', 'No Documents yet.'],
    ['/manage/sources', 'Sources', 'No senders are Tracked yet.'],
    ['/manage/people', 'People', 'No Dependents.'],
    ['/manage/categories', 'Categories', /^Deleting a Category/],
    ['/manage/backups', 'Backups', 'No target yet.'],
    ['/manage/status', 'Status', 'No job has failed recently.'],
    // No Account exists to open: its screen says so, with no Transaction rows.
    ['/manage/account?id=made-up-missing', 'Account', /The Account could not be loaded/],
  ] as const
  for (const [path, title, empty] of screens) {
    const page = await asha.open(path)
    await page.heading(title)
    await page.see(empty)
    for (const [name, items] of page.lists()) if (!real.includes(name)) expect(items, `${path}: the list "${name}"`).toBe(0)
    // No amount in any currency, no percentage, no lone zero standing for a figure. Status's free disk space is a real measure.
    const text = path === '/manage/status' ? page.text().replace(/Free disk space: [\d.]+ [KMGT]?B/, '') : page.text()
    expect(text, path).not.toMatch(/[₹$€£]|\b(?:INR|USD|EUR)\b|\d\s?%|\d\.\d\d|(?<![\d.])0(?![\d.])/)
    // No chart: no drawing, image or bar of any kind.
    expect(page.count('svg, canvas, [role=img], [role=progressbar], [role=meter]'), path).toBe(0)
  }
}, 180_000)

test('two Members: one adds a Private Account, and the other\'s Home total leaves it out and says "As visible to you"', async () => {
  const asha = browser()
  const ravi = browser()

  // Asha signs in on the web app.
  const signIn = await asha.open('/')
  await signIn.heading('Sign in to Almirah')
  await signIn.type('Email', 'asha@example.test')
  await signIn.type('Password', 'made-up horse battery')
  await signIn.press('button', 'Sign in')
  await signIn.heading('The Example Family')

  // She invites Ravi, who joins from the link in his own browser.
  const people = await asha.open('/manage/people')
  await people.press('button', 'Invite a Member')
  const link = new URL(await people.labelled('Invite link'))
  const joining = await ravi.open(link.pathname + link.search)
  await joining.heading('Join an Almirah')
  await joining.type('Your name', 'Ravi Example')
  await joining.type('Your email, to sign in with', 'ravi@example.test')
  await joining.type('Password, at least 12 characters', 'made-up correct staple')
  await joining.press('button', 'Join')
  await joining.heading('The Example Family')
  // An invited Member's Get started card starts at "connect Gmail" (APP-27), and Asha's invite step is done.
  expect((await joining.list('Get started'))[0]).toMatch(/^○ Connect Gmail \(to do\)/)
  expect((await (await asha.open('/')).list('Get started'))[1]).toMatch(/^✓ Invite the other Member \(done\)/)

  // Asha adds an Account the family shares, and one of her own that she marks Private.
  const accounts = await asha.open('/manage/accounts')
  await accounts.see('No Accounts yet.')
  await accounts.type('Name', 'Made-up joint savings')
  await accounts.type('Balance', '1,000')
  await accounts.press('button', 'Add the Account')
  await accounts.see(/Made-up joint savings\./)

  await accounts.type('Name', 'Made-up rainy day deposit')
  await accounts.press('radio', 'Deposit (FD, RD)')
  await accounts.press('radio', 'Asha Example')
  await accounts.type('Balance', '5,000')
  await accounts.press('switch', 'Private')
  await accounts.see("Private hides this from other Members in Almirah. It doesn't hide it from whoever runs the server.")
  await accounts.press('button', 'Add the Account')
  await accounts.see(/Made-up rainy day deposit\./)
  expect(await accounts.list('Accounts')).toEqual([
    'Made-up joint savings. Savings or current. Owner: The Example Family. Balance INR 1,000.00',
    expect.stringMatching(/Made-up rainy day deposit\. Deposit \(FD, RD\)\. Owner: Asha Example\. Balance INR 5,000\.00$/),
  ])
  // The Private one carries the lock mark (APP-16).
  expect(accounts.page.getAllByRole('img', { name: 'Private' })).toHaveLength(1)
  expect(accounts.text()).not.toContain('As visible to you')

  // Asha's Home counts both, and says nothing is left out.
  const ashasHome = await asha.open('/')
  await ashasHome.see('Net worth: INR 6,000.00')
  expect(ashasHome.text()).not.toContain('As visible to you')

  // Ravi's Home counts only what he can see, and says so (APP-10).
  const ravisHome = await ravi.open('/')
  await ravisHome.see('Net worth: INR 1,000.00')
  // Net worth and this month's spending each leave out her Private Account.
  await ravisHome.see(/^Spent this month: /)
  expect(await ravisHome.page.findAllByText('As visible to you')).toHaveLength(2)
  expect(ravisHome.text()).not.toContain('6,000')

  // And the Private Account is nowhere in his list.
  const ravisAccounts = await ravi.open('/manage/accounts')
  await ravisAccounts.see(/Made-up joint savings\./)
  await ravisAccounts.see('As visible to you')
  expect(await ravisAccounts.list('Accounts')).toHaveLength(1)
  expect(ravisAccounts.text()).not.toContain('rainy day')
  expect(ravisAccounts.page.queryByRole('img', { name: 'Private' })).toBeNull()
}, 120_000)

test('a Member follows the Google setup guide, tracks a built-in sender, connects Gmail, and its mail is fetched and labelled', async () => {
  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')

  // The guide takes the Google client.
  const sources = await asha.open('/manage/sources')
  await sources.see('The Google client is not set up yet.')
  expect((await sources.list('Google setup guide')).join(' ')).toContain(`${origin}/api/sources/gmail/callback`)
  await sources.type('Client ID', google.clientId)
  await sources.type('Client secret', google.clientSecret)
  await sources.press('button', 'Save the Google client')
  await sources.see('The Google client is set up.')

  // She confirms a built-in sender.
  await sources.press('button', 'Track HDFC Bank (hdfcbank.bank.in)')
  await sources.see('hdfcbank.bank.in, finance, built in, added by Asha Example')

  // She connects her Gmail: the app opens Google's consent screen, and Google sends her back.
  const mail = google.deliver('asha@example.test', { from: 'alerts@hdfcbank.bank.in', subject: 'Made-up alert', text: 'Rs 100.00 debited from a made-up account', date: Date.now() - 60_000 })
  const other = google.deliver('asha@example.test', { from: 'friend@example.test', subject: 'Made-up dinner plans', text: 'Private words', date: Date.now() - 60_000 })
  await sources.press('button', 'Connect my Gmail')
  await expect.poll(() => asha.opened.length, { timeout: 20_000 }).toBe(1)
  const consent = new URL(asha.opened[0]!)
  expect(consent.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/gmail.modify')
  const back = await asha.open(`/api/sources/gmail/callback?${new URLSearchParams({ state: consent.searchParams.get('state') ?? '', code: google.consent('asha@example.test', consent.href) })}`)
  // Nothing is connected until she says it is the account she meant (CAP-1).
  await back.see('Connect asha@example.test to Almirah? Only mail from Tracked senders is read.')
  await back.press('button', 'Connect asha@example.test')
  await back.see('Asha Example: connected as asha@example.test')

  // The job runner fetches the Tracked sender's mail and labels it; nothing else is fetched.
  for (let i = 0; i < 3; i++) await server.jobs.tick()
  expect(google.labelsOf('asha@example.test', mail)).toContain('Almirah/Processed')
  expect(google.fetched()).not.toContain(other)
}, 120_000)

test('an HDFC alert in her Gmail proposes an Account only Asha sees; she confirms it, and its Transaction shows on the Account screen for Ravi too', async () => {
  const asha = browser()
  const ravi = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  await signIn(ravi, 'ravi@example.test', 'made-up correct staple')

  // The alert arrives in the Gmail she connected above, and the job runner fetches it.
  const alert = hdfcUpiDebit.fixtures[0]!
  google.deliver('asha@example.test', { from: 'alerts@hdfcbank.bank.in', subject: alert.subject, text: alert.text, date: Date.now() - 60_000 })
  // The server's clock stands still in tests: five minutes on, the regular fetch is due (CAP-9).
  server.clock.now += 5 * 60_000
  for (let i = 0; i < 3; i++) await server.jobs.tick()

  // Asha's Notifications propose the Account; Ravi's say nothing of it (TXN-7).
  const notices = await asha.open('/notifications')
  await notices.see('HDFC Bank account ending 9914, found in 1 email in your Gmail, with 1 Transaction. Only you can see it until you confirm it.')
  const ravisNotices = await ravi.open('/notifications')
  await ravisNotices.see('Nothing is waiting for you.')
  expect(ravisNotices.text()).not.toContain('9914')
  const ravisAccounts = await ravi.open('/manage/accounts')
  await ravisAccounts.see(/Made-up joint savings\./)
  expect(ravisAccounts.text()).not.toContain('HDFC Bank ending 9914')

  // She confirms it as a new Account the family shares (TXN-8).
  await notices.press('radio', 'A new Account')
  await notices.type('Name for HDFC Bank ending 9914', 'Made-up HDFC savings')
  await notices.press('radio', 'The Example Family')
  await notices.press('button', 'Confirm HDFC Bank ending 9914')
  await notices.see('Nothing is waiting for you.')

  // Ravi now has it in his Accounts, and its Transaction on its Account screen (TXN-16, TXN-17).
  const accounts = await ravi.open('/manage/accounts')
  const link = await accounts.page.findByRole('link', { name: 'Transactions of Made-up HDFC savings' }, { timeout: 20_000 })
  const account = await ravi.open(link.getAttribute('href') ?? '')
  await account.heading('Made-up HDFC savings')
  await account.see('Account ending 9914')
  // A UPI payment to a person: its Payee, and People until someone says what it was for (CAT-3, CAT-12).
  expect(await account.list('Transactions')).toEqual([expect.stringContaining('2026-12-05. RAVI KUMAR. Paid INR 200.00. Spender: Asha Example. Provisional, from an alert. Payee: Ravi Kumar. Category: Uncategorised › People.')])
  // Ravi says what it was for, always for this Payee (CAT-9).
  await account.press('button', 'Change the Category of 2026-12-05, INR 200.00')
  await account.press('radio', 'Home & Family › Household help')
  await account.press('switch', 'Always for Ravi Kumar')
  await account.press('button', 'Save the Category')
  await account.see(/Category: Home & Family › Household help\./)

  /** Mail arrives in Asha's Gmail, and five minutes on, the regular fetch takes it (CAP-9). */
  const arrives = async (text: string) => {
    google.deliver('asha@example.test', { from: 'alerts@hdfcbank.bank.in', subject: alert.subject, text, date: Date.now() - 60_000 })
    server.clock.now += 5 * 60_000
    for (let i = 0; i < 3; i++) await server.jobs.tick()
  }
  // The same alert arrives again, as a second email: it joins its Transaction (acceptance 1).
  await arrives(alert.text!)
  const again = await ravi.open(link.getAttribute('href') ?? '')
  await again.see(/Merged from 2 alerts\./)
  expect(await again.list('Transactions')).toHaveLength(1)

  // She adds a Private savings Account of her own at HDFC Bank, which the same account number names: the identifier is
  // set directly, as no screen edits identifiers yet.
  const ashasAccounts = await asha.open('/manage/accounts')
  await ashasAccounts.type('Name', 'Made-up own savings')
  await ashasAccounts.press('radio', 'Asha Example')
  await ashasAccounts.press('switch', 'Private')
  await ashasAccounts.press('button', 'Add the Account')
  await ashasAccounts.see(/Made-up own savings\./)
  const { personId } = await server.db.selectFrom('member').select('personId').where('email', '=', 'asha@example.test').executeTakeFirstOrThrow()
  const forAsha = server.visibility.scoped<any>({ personId, role: 'full', guardianOf: [] })
  const own: { id: string } = await forAsha.selectFrom('account').select('id').where('name', '=', 'Made-up own savings').executeTakeFirstOrThrow()
  await forAsha.update('account', own.id, { institution: 'HDFC Bank' })
  await forAsha.insert('account_identifier', { id: 'made-up-e2e-identifier', account_id: own.id, type: 'account', value: '9914' })
  // So her next alert names two of her Accounts, and waits for her alone (TXN-8, APP-12): Ravi has nothing waiting.
  await arrives(alert.text!.replace('Rs.200.00', 'Rs.350.00').replace('no.: 100000000001', 'no.: 100000000021'))
  const ravisReview = await ravi.open('/notifications')
  await ravisReview.see('Nothing needs a decision.')
  expect(ravisReview.page.getByRole('link', { name: 'Notifications' })).toBeTruthy()
  const review = await asha.open('/notifications')
  await review.see('The account it names matches more than one of your Accounts. Which one is it?')
  await review.see('An alert from HDFC Bank account ending 9914: paid INR 350.00 (RAVI KUMAR) on 2026-12-05.')
  // The bar counts it (APP-13).
  await review.page.findByRole('link', { name: 'Notifications, 1 waiting' }, { timeout: 20_000 })
  await review.press('radio', 'Made-up HDFC savings')
  await review.press('button', 'Put it in this Account')
  await review.see('Nothing needs a decision.')
  // And her count clears with it (APP-13).
  await review.page.findByRole('link', { name: 'Notifications' }, { timeout: 20_000 })

  // Its Transaction is on the Account she chose, for Ravi too.
  const chosen = await ravi.open(link.getAttribute('href') ?? '')
  await chosen.see(/Paid INR 350\.00/)
  // The later payment to the same Payee takes his rule (CAT-7).
  expect(await chosen.list('Transactions')).toEqual([expect.stringContaining('Category: Home & Family › Household help.'), expect.stringContaining('Category: Home & Family › Household help.')])
}, 120_000)

test('a card bill payment, seen in a savings Account and on the card, is one Transfer, and November spending is unchanged by it (TXN-18, TXN-31, acceptance 5)', async () => {
  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  await server.app.request('/api/sources/senders', server.signedIn({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: 'icici.bank.in', area: 'finance' }) }))
  /** Mail arrives in Asha's Gmail, and the regular fetch takes it (CAP-9). */
  const delivered = async (from: string, subject: string, text: string) => {
    google.deliver('asha@example.test', { from, subject, text, date: Date.now() - 60_000 })
    server.clock.now += 5 * 60_000
    for (let i = 0; i < 3; i++) await server.jobs.tick()
  }
  /** She confirms the Account it proposed as the family's. */
  const confirmed = async (proposed: string, name: string) => {
    const notices = await asha.open('/notifications')
    await notices.press('radio', 'A new Account')
    await notices.type(`Name for ${proposed}`, name)
    await notices.press('radio', 'The Example Family')
    await notices.press('button', `Confirm ${proposed}`)
    await notices.see('Nothing is waiting for you.')
  }
  /** The Household's spending in November 2026, from the Spending screen: it opens on the server's month, and goes back to November. */
  const november = async () => {
    const page = await asha.open('/spending')
    const find = { timeout: 20_000 }
    const spent = /^Spent in \d{4}-\d{2}:/
    let heading = await page.page.findByRole('heading', { name: spent }, find)
    while ((heading.textContent ?? '').slice(9, 16) > '2026-11') {
      const was = (heading.textContent ?? '').slice(9, 16)
      await page.press('button', 'Previous month')
      // The answer for the month now chosen, never the one before it (finding 12).
      heading = await page.page.findByRole('heading', { name: (name) => spent.test(name) && !name.startsWith(`Spent in ${was}`) }, find)
    }
    return heading.textContent
  }

  // A purchase from HDFC account ending 9918 in November, so November's spending is not nothing.
  const upi = hdfcUpiDebit.fixtures[0]!
  const fromHdfc = (amount: string, date: string, to: string, reference: string) =>
    upi.text!.replace('ending 9914', 'ending 9918').replace('Rs.200.00', `Rs.${amount}`).replace('on 05-12-26', `on ${date}`).replace('(RAVI KUMAR)', `(${to})`).replace('no.: 100000000001', `no.: ${reference}`)
  await delivered('alerts@hdfcbank.bank.in', upi.subject, fromHdfc('450.00', '10-11-26', 'MADE-UP STORE', '100000000030'))
  await confirmed('HDFC Bank ending 9918', 'Made-up HDFC current')
  // The card's alert: ₹28,750.40 received on ICICI card ending 5521 on 22 November.
  const card = iciciCardPayment.fixtures[0]!
  await delivered('credit_cards@icici.bank.in', card.subject, card.text!)
  await confirmed('ICICI Bank ending 5521', 'Made-up ICICI card')
  const before = await november()
  expect(before).toBe('Spent in 2026-11: INR 450.00')
  // The savings account's alert of the same payment, a day before.
  await delivered('alerts@hdfcbank.bank.in', upi.subject, fromHdfc('28,750.40', '21-11-26', 'ICICI CARD PAYMENT', '100000000031'))

  // One Transfer: each side says so on its Account screen.
  const accounts = await asha.open('/manage/accounts')
  for (const [name, side] of [['Made-up HDFC current', 'Transfer to another of your Accounts'], ['Made-up ICICI card', 'Transfer from another of your Accounts']]) {
    const link = await accounts.page.findByRole('link', { name: `Transactions of ${name}` }, { timeout: 20_000 })
    const account = await asha.open(link.getAttribute('href') ?? '')
    await account.heading(name)
    expect(await account.list('Transactions')).toEqual(expect.arrayContaining([expect.stringContaining(`${side}, so not spending.`)]))
  }
  expect(await november()).toBe(before)
}, 120_000)

test('a UPI payment to a person asks Asha, its Spender, in Notifications what it was for; one tap answers it always for that person; Ravi is never asked (CAT-12 to CAT-14, acceptance 4, 5)', async () => {
  const asha = browser()
  const ravi = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  await signIn(ravi, 'ravi@example.test', 'made-up correct staple')
  const upi = hdfcUpiDebit.fixtures[0]!
  /** A UPI payment from HDFC account ending 9919 arrives in Asha's Gmail, and the regular fetch takes it (CAP-9). */
  // Dated the server's today, so it is among the last 90 days that are asked about (CAT-15).
  const today = new Date(server.clock.now).toISOString().slice(0, 10)
  const paid = async (amount: string, to: string, reference: string) => {
    const text = upi.text!.replace('on 05-12-26', `on ${today.slice(8, 10)}-${today.slice(5, 7)}-${today.slice(2, 4)}`).replace('ending 9914', 'ending 9919').replace('Rs.200.00', `Rs.${amount}`).replace('(RAVI KUMAR)', `(${to})`).replace('no.: 100000000001', `no.: ${reference}`)
    google.deliver('asha@example.test', { from: 'alerts@hdfcbank.bank.in', subject: upi.subject, text, date: Date.now() - 60_000 })
    server.clock.now += 5 * 60_000
    for (let i = 0; i < 3; i++) await server.jobs.tick()
  }
  // Too small to ask about: it only proposes the Account, which she confirms as the family's (CAT-15).
  await paid('150.00', 'MADE-UP TEA STALL', '100000000040')
  const notices = await asha.open('/notifications')
  await notices.press('radio', 'A new Account')
  await notices.type('Name for HDFC Bank ending 9919', 'Made-up HDFC household')
  await notices.press('radio', 'The Example Family')
  await notices.press('button', 'Confirm HDFC Bank ending 9919')
  await notices.see('Nothing is waiting for you.')

  await paid('500.00', 'AARAV MEHTA', '100000000041')
  const asked = await asha.open('/notifications')
  await asked.see(`1 payment to people on ${today}: what was it for?`)
  // The bar counts it for her (APP-13, review finding 12).
  await asked.page.findByRole('link', { name: 'Notifications, 1 waiting' }, { timeout: 20_000 })
  await asked.press('button', `Answer what the payments of ${today} were for`)
  await asked.see('What were these payments to people for?')
  await asked.see(`To Aarav Mehta: INR 500.00 on ${today}.`)
  // Ravi sees the Account, but is not asked, and his bar counts nothing (APP-13).
  const ravis = await ravi.open('/notifications')
  await ravis.see('Nothing needs a decision.')
  expect(ravis.text()).not.toContain('Aarav')
  await ravis.page.findByRole('link', { name: 'Notifications' }, { timeout: 20_000 })
  expect(ravis.page.queryByRole('link', { name: /waiting/ })).toBeNull()
  await asked.press('radio', 'Always for Aarav Mehta')
  await asked.press('button', 'Aarav Mehta: Home & Family › Household help')
  await asked.see('Nothing needs a decision.')
  // And her count clears with it.
  await asked.page.findByRole('link', { name: 'Notifications' }, { timeout: 20_000 })
  expect(asked.page.queryByRole('link', { name: /waiting/ })).toBeNull()

  // The next payment to him takes his rule, and asks nothing (acceptance 5).
  await paid('600.00', 'AARAV MEHTA', '100000000042')
  const after = await asha.open('/notifications')
  await after.see('Nothing needs a decision.')
}, 120_000)

test('a Dependent gets a login as a Limited Member: she sees only her own things, and her Guardian sees her Private Account', async () => {
  const asha = browser()
  const mira = browser()

  await signIn(asha, 'asha@example.test', 'made-up horse battery')

  // Asha adds her daughter Mira as a Dependent, with herself as Guardian, then invites her as a Limited Member.
  const people = await asha.open('/manage/people')
  await people.type("Dependent's name", 'Mira Example')
  await people.type('Relationship, such as daughter', 'daughter')
  await people.press('button', 'Add the Dependent')
  await people.see('Mira Example, daughter. Guardians: Asha Example.')
  await people.press('radio', 'Limited Member')
  await people.press('radio', 'Mira Example, who keeps their records')
  await people.press('button', 'Invite a Member')
  const link = new URL(await people.labelled('Invite link'))

  const joining = await mira.open(link.pathname + link.search)
  await joining.heading('Join an Almirah')
  await joining.type('Your name', 'Mira Example')
  await joining.type('Your email, to sign in with', 'mira@example.test')
  await joining.type('Password, at least 12 characters', 'made-up kite meadow')
  await joining.press('button', 'Join')
  // She is not given the Almirah's own record, so not its name either (acceptance 11).
  await joining.heading('Almirah')

  // Manage shows her only what she can use, and who her Guardian is (APP-15, HH-19).
  const manage = await mira.open('/manage')
  await manage.see('Your Guardians: Asha Example.')
  expect(manage.page.getAllByRole('link').map((l) => l.getAttribute('aria-label'))).toEqual(expect.arrayContaining(['Accounts', 'Devices and sign-in']))
  expect(manage.page.queryByRole('link', { name: 'People' })).toBeNull()

  // She adds a Private Account of her own, and sees nothing she does not own.
  const accounts = await mira.open('/manage/accounts')
  await accounts.see('No Accounts yet.')
  await accounts.type('Name', 'Made-up pocket money')
  await accounts.type('Currency', 'INR')
  await accounts.type('Balance', '500')
  await accounts.press('switch', 'Private')
  await accounts.press('button', 'Add the Account')
  await accounts.see(/Made-up pocket money\./)
  expect(await accounts.list('Accounts')).toHaveLength(1)

  // Asha, her Guardian, sees it (acceptance 6).
  const ashasAccounts = await asha.open('/manage/accounts')
  await ashasAccounts.see(/Made-up pocket money\./)
}, 120_000)

test('a Member drops a locked PDF, is asked for its password, gives it, and sees the Document open (CAP-29, CAP-31)', async () => {
  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  const documents = await asha.open('/manage/documents')
  await documents.heading('Documents')
  documents.drop(await madeUpPdf('Made-up locked statement', { password: 'made-up-pass', cipher: 'AES-128' }), 'made-up-locked.pdf')
  await documents.see(/Locked: give its password below/)

  await documents.type('Password for your locked PDFs', 'made-up-wrong')
  await documents.press('button', 'Open locked PDFs')
  await documents.see('Not done: That password opens none of your locked PDFs.')
  await documents.type('Password for your locked PDFs', 'made-up-pass')
  await documents.press('button', 'Open locked PDFs')
  await vi.waitFor(() => expect(documents.text()).not.toContain('Locked'), { timeout: 20_000 })
  const document = await documents.page.findByRole('group', { name: 'made-up-locked.pdf' })
  expect(document.textContent).toContain('Uploaded')
  await documents.see('Open made-up-locked.pdf')
})

test('a Member drops a bank statement: an Account it names is proposed to her with its rows, which show as confirmed once she confirms it (TXN-25, TXN-26, TXN-28)', async () => {
  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  const documents = await asha.open('/manage/documents')
  await documents.heading('Documents')
  const rows = [
    { date: '03/12/2026', narration: ['MADE-UP BOOKSHOP'], minor: 150_00, out: true },
    { date: '04/12/2026', narration: ['MADE-UP REFUND'], minor: 50_00, out: false },
  ]
  documents.drop(await madeUpPdf(madeUpHdfcStatement('50100000009920', '01/12/2026', '31/12/2026', 5_000_00, rows, 10)), 'made-up-statement.pdf')
  await documents.page.findByRole('group', { name: 'made-up-statement.pdf' }, { timeout: 20_000 })
  // Five minutes on, the statement job reads it as hers.
  server.clock.now += 5 * 60_000
  for (let i = 0; i < 3; i++) await server.jobs.tick()
  const notices = await asha.open('/notifications')
  await notices.see('HDFC Bank account ending 9920, found in a statement, with 2 Transactions. Only you can see it until you confirm it.')
  await notices.press('radio', 'A new Account')
  await notices.type('Name for HDFC Bank ending 9920', 'Made-up statement savings')
  await notices.press('button', 'Confirm HDFC Bank ending 9920')
  const accounts = await asha.open('/manage/accounts')
  const link = await accounts.page.findByRole('link', { name: 'Transactions of Made-up statement savings' }, { timeout: 20_000 })
  const account = await asha.open(link.getAttribute('href') ?? '')
  await account.heading('Made-up statement savings')
  expect(await account.list('Transactions')).toEqual([
    expect.stringContaining('2026-12-04. MADE-UP REFUND. Received INR 50.00. Spender: Asha Example. Confirmed by a statement.'),
    expect.stringContaining('2026-12-03. MADE-UP BOOKSHOP. Paid INR 150.00. Spender: Asha Example. Confirmed by a statement.'),
  ])
}, 120_000)

test('mail no rule reads waits for the hourly job; Asha sees its subject ignored in Manage → Sources, has it read, and the next run sends the model its body (CAP-21, CAP-24)', async () => {
  // Its own setup, so it runs alone too (review finding 14): the Google client, HDFC Tracked, and Asha's Gmail connected,
  // each only if an earlier test has not done it already.
  const asAsha = server.signedIn
  for (const [name, value] of [['google-client-id', google.clientId], ['google-client-secret', google.clientSecret]]) await server.app.request(`/api/secrets/${name}`, asAsha(jsonInit('PUT', { value })))
  await server.app.request('/api/sources/senders', asAsha(jsonInit('POST', { address: 'hdfcbank.bank.in', area: 'finance' })))
  const { connections }: { connections: { personId: string; status: string }[] } = await (await server.app.request('/api/sources/gmail', asAsha())).json()
  if (!connections.some((c) => c.status === 'connected')) {
    const started: { url: string } = await (await server.app.request('/api/sources/gmail/connect', asAsha(jsonInit('POST')))).json()
    const state = new URL(started.url).searchParams.get('state') ?? ''
    await server.app.request(`/api/sources/gmail/callback?${new URLSearchParams({ state, code: google.consent('asha@example.test', started.url) })}`)
    await server.app.request('/api/sources/gmail/confirm', asAsha(jsonInit('POST')))
  }
  const hour = async () => {
    server.clock.now += 60 * 60_000
    for (let i = 0; i < 5; i++) await server.jobs.tick()
  }
  // A run first, so the schedule's first firing is spent; then the mail. No rule reads it, and its subject names no money.
  await hour()
  google.deliver('asha@example.test', { from: 'alerts@hdfcbank.bank.in', subject: 'Made-up notice', text: 'Rs 100.00 debited from a made-up account', date: server.clock.now - 60_000 })
  server.clock.now += 5 * 60_000
  for (let i = 0; i < 3; i++) await server.jobs.tick()
  await hour()

  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  const sources = await asha.open('/manage/sources')
  await expect.poll(async () => (await sources.list('Subjects from hdfcbank.bank.in')).join(' '), { timeout: 20_000 }).toContain('made-up notice: ignored.')
  expect(model.prompts.filter((prompt) => prompt.includes('Rs 100.00 debited'))).toEqual([])
  await sources.press('button', 'Read "made-up notice"')
  await sources.see(/made-up notice: read, set by a Member\./)
  await hour()
  expect(model.prompts.some((prompt) => prompt.includes('Rs 100.00 debited from a made-up account'))).toBe(true)
}, 120_000)

test('discovery suggests a likely sender from Asha\'s new mail in Notifications, read by its headers alone; she tracks it, and its mail is fetched (CAP-26, CAP-27)', async () => {
  // Its own setup, so it runs alone too: the Google client and Asha's Gmail connected, unless an earlier test did it.
  const asAsha = server.signedIn
  for (const [name, value] of [['google-client-id', google.clientId], ['google-client-secret', google.clientSecret]]) await server.app.request(`/api/secrets/${name}`, asAsha(jsonInit('PUT', { value })))
  const { connections }: { connections: { personId: string; status: string }[] } = await (await server.app.request('/api/sources/gmail', asAsha())).json()
  if (!connections.some((c) => c.status === 'connected')) {
    const started: { url: string } = await (await server.app.request('/api/sources/gmail/connect', asAsha(jsonInit('POST')))).json()
    const state = new URL(started.url).searchParams.get('state') ?? ''
    await server.app.request(`/api/sources/gmail/callback?${new URLSearchParams({ state, code: google.consent('asha@example.test', started.url) })}`)
    await server.app.request('/api/sources/gmail/confirm', asAsha(jsonInit('POST')))
  }
  const day = async () => {
    server.clock.now += 24 * 60 * 60_000
    for (let i = 0; i < 5; i++) await server.jobs.tick()
  }
  // A run first, so the schedule's first firing is spent; then the mail, and the next day's run.
  await day()
  const mail = google.deliver('asha@example.test', { from: 'statements@samplecard.example', subject: 'Your Sample Card statement for November-2026 is ready', text: 'A made-up body', date: server.clock.now + 60_000 })
  await day()
  expect(google.fetched()).not.toContain(mail)

  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  const notifications = await asha.open('/notifications')
  await notifications.see(/statements@samplecard\.example may send finance mail/)
  await notifications.press('button', 'Track statements@samplecard.example')
  await expect.poll(async () => JSON.stringify(await (await server.app.request('/api/sources/senders', asAsha())).json()), { timeout: 20_000 }).toContain('statements@samplecard.example')
  for (let i = 0; i < 3; i++) await server.jobs.tick()
  expect(google.fetched()).toContain(mail)
}, 120_000)

test('a Full Member sets the backup password, adds a target and backs up now, and Home stops warning (OPS-14 to OPS-18, APP-26)', async () => {
  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  // The test server starts with "later" chosen, so Home warns.
  const home = await asha.open('/')
  await home.see(/Backups are not set up/)

  const backups = await asha.open('/manage/backups')
  await backups.type('Backup password', 'made-up backup words')
  await backups.press('switch', 'I have saved this password somewhere safe, such as a password manager')
  await backups.press('button', 'Set the backup password')
  await backups.see('The backup password is set. It is never shown again, and cannot be changed.')
  await backups.type('Name of the target', 'Made-up USB disk')
  await backups.type('Folder on the target', mkdtempSync(join(tmpdir(), 'almirah-remote-')))
  await backups.type('The remote, as rclone config shows it', 'type = local')
  await backups.press('button', 'Add the target')
  await backups.see('No snapshot yet')
  await backups.press('button', 'Back up now')
  await vi.waitFor(async () => {
    await server.backups.idle()
    expect(await server.db.selectFrom('backup_target').select('last_snapshot_at').executeTakeFirst()).toEqual({ last_snapshot_at: expect.any(Number) })
  }, { timeout: 20_000 })
  const after = await asha.open('/manage/backups')
  await after.see(/^Last snapshot: /)
  await after.see('Working')

  const settled = await asha.open('/')
  await settled.heading('The Example Family')
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(settled.text()).not.toContain('Backups are not set up')

  // Manage → Status shows the same Snapshot, with the disk and the version (OPS-35).
  const status = await asha.open('/manage/status')
  await status.see(/^Free disk space: /)
  await status.see(/^Last snapshot: /)
  await status.see(/^Version \d+\.\d+\.\d+\.$/)
}, 120_000)

test('Asha adds a Bill by hand, due in two days: it shows as due on Bills, on Home and in Notifications, and Ravi marks it paid (CAT-21, CAT-25, CAT-26, CAT-28, APP-9)', async () => {
  const asha = browser()
  const ravi = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  await signIn(ravi, 'ravi@example.test', 'made-up correct staple')
  // Two days from the server's today, in the Almirah's time zone (OPS-6).
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(server.clock.now)
  const dueOn = new Date(Date.parse(`${today}T00:00:00Z`) + 2 * 24 * 60 * 60_000).toISOString().slice(0, 10)

  const bills = await asha.open('/bills')
  await bills.type('Bill name', 'Made-up broadband')
  await bills.type('Expected amount', '999')
  await bills.type('First due date, such as 2026-12-20', dueOn)
  await bills.press('radio', 'Made-up joint savings')
  await bills.press('button', 'Add the Bill')
  await bills.see(`Made-up broadband: Due. INR 999.00, due ${dueOn}.`)

  const home = await ravi.open('/')
  await home.see('1 Bill due')
  const notifications = await ravi.open('/notifications')
  await notifications.see(`Made-up broadband: Due. INR 999.00, due ${dueOn}.`)
  await notifications.press('button', `Mark Made-up broadband due ${dueOn} paid`)
  const after = await asha.open('/bills')
  await after.see(`Made-up broadband: Paid. INR 999.00, due ${dueOn}.`)
}, 120_000)

test('a Member asks Ask about spending: the answer comes from the tool, links the Accounts it used, shows how it was got, and is kept until she deletes it (ASK-1, ASK-12, ASK-13, ASK-18)', async () => {
  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  const page = await asha.open('/ask')
  await page.heading('Ask')
  await page.type('Your question', 'How much did we spend in November?')
  await page.press('button', 'Ask')
  const answer = await page.see(/^You spent ₹[\d,]+\.\d\d in November 2026\./)
  expect(answer.textContent).not.toContain('nothing')
  expect((await page.list('Records this answer used')).length).toBeGreaterThan(0)
  await page.press('button', 'How I got this')
  expect(await page.list('How I got this')).toEqual([expect.stringContaining('spending summary')])
  await page.see('You asked: How much did we spend in November?')
  await page.press('button', 'Delete “How much did we spend in November?”')
  await page.see('No conversations yet.')
}, 120_000)

test('Asha uploads her CDSL CAS in Documents; once it is read, Investments shows its Holdings by asset class, each valued from the statement (HLD-2, HLD-5, acceptance 1)', async () => {
  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  const documents = await asha.open('/manage/documents')
  await documents.heading('Documents')
  documents.drop(await madeUpPdf(cdslCasPages), 'made-up-cas.pdf')
  await documents.see('Open made-up-cas.pdf')
  server.clock.now += 5 * 60_000
  for (let i = 0; i < 3; i++) await server.jobs.tick()

  const page = await asha.open('/investments')
  await page.heading('Investments')
  await page.see('Shares: INR 2,39,835.00')
  const shares = await page.list('Shares')
  // HLD-6, HLD-17: the CAS's own transactions explain some units; the cost of units held before it is not known.
  expect(shares[0]).toMatch(/^MADE-UP FOODS LIMITED: 1200\.000 units in EXAMPLE BROKING LIMITED demat\. INR 54,660\.00, valued from the statement of 2026-10-31\. Cost not known for 1200 units, so no return is shown\./)
  expect(shares[1]).toMatch(/^MADE-UP INDUSTRIES LIMITED: 150\.000 units in EXAMPLE BROKING LIMITED demat\. INR 1,85,175\.00, valued from the statement of 2026-10-31\. Cost not known for 150 units, so no return is shown\./)
  expect(await page.list('Funds and ETFs')).toHaveLength(3)
  await page.see('Government bonds: INR 61,234.50')
  // She gives the cost of the fund units held before its October SIP instalment: its gain and XIRR are worked out (acceptance 2).
  await page.see(/Cost not known for 472\.825 units \(INR 5,000\.00 for the rest\), so no return is shown\./)
  await page.press('button', 'Give the cost of the 472.825 units of Made-up Flexi Cap Fund - Direct Plan - Growth held before 2026-10-05')
  await page.type('Cost of the 472.825 units held before 2026-10-05, in INR', '42,000')
  await page.type('Bought on, as YYYY-MM-DD, no later than 2026-10-05', '2026-10-05')
  await page.press('button', 'Save the cost')
  await page.see(/Cost: INR 47,000\.00\. Gain: INR 4,699\.13, unrealised\. XIRR: \d+\.\d\d% a year\./)
}, 120_000)

test('the next day\'s prices value Asha\'s Holdings: Investments shows each at its price, and one with no current price says so, as Home\'s net worth does (HLD-11, HLD-13, HLD-16, HLD-29)', async () => {
  // The Holdings came from the CAS above; the next daily fetch prices them.
  server.clock.now += 86_400_000
  for (let i = 0; i < 4; i++) await server.jobs.tick()

  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  const page = await asha.open('/investments')
  await page.heading('Investments')
  await page.see('Includes 1 holding without a current price.')
  const shares = await page.list('Shares')
  expect(shares[1]).toMatch(/^MADE-UP INDUSTRIES LIMITED: 150\.000 units in EXAMPLE BROKING LIMITED demat\. INR 1,95,000\.00, at the price of \d{4}-\d{2}-\d{2}\. /)
  expect(shares[0]?.startsWith(`MADE-UP FOODS LIMITED: 1200.000 units in EXAMPLE BROKING LIMITED demat. No current price: INR 60,000.00 is its last known value, at the price of ${foodsTraded.at(-1)}, which is old.`)).toBe(true)

  const home = await asha.open('/')
  await home.see(/^Net worth: INR /)
  await home.see('Includes 1 holding without a current price.')
}, 120_000)

test('Asha uploads her Overdraft loan statement; once confirmed, its Account says what is owed, its limit and what is available to withdraw; and she gives an other asset a value dated three months ago (TXN-33, TXN-36, TXN-39)', async () => {
  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  const documents = await asha.open('/manage/documents')
  await documents.heading('Documents')
  documents.drop(await madeUpPdf(iciciOverdraft.fixtures[0]!.pages), 'made-up-loan.pdf')
  await documents.page.findByRole('group', { name: 'made-up-loan.pdf' }, { timeout: 20_000 })
  server.clock.now += 5 * 60_000
  for (let i = 0; i < 3; i++) await server.jobs.tick()
  const notices = await asha.open('/notifications')
  await notices.press('radio', 'A new Account')
  await notices.type('Name for ICICI Bank ending 7702', 'Made-up home loan')
  await notices.press('button', 'Confirm ICICI Bank ending 7702')
  const accounts = await asha.open('/manage/accounts')
  const link = await accounts.page.findByRole('link', { name: 'Transactions of Made-up home loan' }, { timeout: 20_000 })
  const loan = await asha.open(link.getAttribute('href') ?? '')
  await loan.heading('Made-up home loan')
  await loan.see('Owed INR 19,11,111.11')
  await loan.see('Limit INR 25,34,567.89, as on 2026-12-02')
  await loan.see(/^Available to withdraw INR [\d,]+\.\d\d\. It already lowers what is owed, so it is not added to net worth\.$/)
  await loan.see('Interest rate 8.50% a year')

  // Three months before the server's today, in the Almirah's time zone.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(server.clock.now)
  const day = new Date(Date.parse(`${today}T00:00:00Z`) - 91 * 24 * 60 * 60_000).toISOString().slice(0, 10)
  const more = await asha.open('/manage/accounts')
  await more.type('Name', 'Made-up gold coins')
  await more.press('radio', 'Other asset')
  await more.press('radio', 'Asha Example')
  await more.press('button', 'Add the Account')
  const gold = await asha.open((await more.page.findByRole('link', { name: 'Transactions of Made-up gold coins' }, { timeout: 20_000 })).getAttribute('href') ?? '')
  await gold.see('No value yet')
  await gold.type('Value of Made-up gold coins', '2,34,567.89')
  await gold.type('On the day, as YYYY-MM-DD', day)
  await gold.press('button', 'Save the value')
  await gold.see(`Value INR 2,34,567.89, as on ${day}`)
}, 120_000)

test('a Full Member chooses a new model for Ask: it is tried on the eval first, its score and cost are shown, and keeping the old one leaves Ask as it was (acceptance 8, ASK-23, ASK-24)', async () => {
  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  const models = await asha.open('/manage/ai-models')
  await models.see(/^This month \(\d{4}-\d{2}\)(, to the end of \d{4}-\d{2}-\d{2}: about \$\d+ of the \$10\.00 cap\.| has just begun)/)
  await models.see(/a price table last updated on 2026-11-03/)
  await models.type('Ask: model, written provider:model', 'fake:model')
  await models.press('button', 'Save Ask')
  await models.see(/^Trying fake:model on the made-up family’s questions before it is used, spending up to \$\d+\.\d{2}\./)
  expect(await server.models.settingOf('ask')).toEqual({ model: 'asker:model', localOnly: false, fallback: null })
  for (let i = 0; i < 3; i++) await server.jobs.tick()
  await models.press('button', 'Check again')
  await models.see(/^fake:model: answered \d+ of 22 eval questions right\. Cost about \$0\.00\.$/)
  await models.press('button', 'Keep asker:model')
  await vi.waitFor(async () => expect(await server.db.selectFrom('model_trial').selectAll().execute()).toEqual([]))
  expect(await server.models.settingOf('ask')).toEqual({ model: 'asker:model', localOnly: false, fallback: null })
}, 60_000)

test('Asha connects her INDmoney on Sources, confirms what it shares, and the next check finds her CAS Holding\'s units differ: Notifications shows both figures (HLD-23 to HLD-25, acceptance 9)', async () => {
  // Her INDmoney states 140 shares of a Holding her CAS (above) says is 150.
  indmoney.hold('asha', 'IND_STOCK', [{ investment_code: 'MADEUPIND', investment: 'Made-up Industries Ltd', asset_type: 'IND_STOCK', total_units: 140, market_value: 182_000 }])
  const asha = browser()
  await signIn(asha, 'asha@example.test', 'made-up horse battery')
  const sources = await asha.open('/manage/sources')
  await sources.see(/Your INDmoney is not connected/)
  await sources.press('button', 'Connect my INDmoney')
  await expect.poll(() => asha.opened.find((url) => url.startsWith('https://mcp.indmoney.com/')), { timeout: 20_000 }).toBeTruthy()
  const consent = asha.opened.find((url) => url.startsWith('https://mcp.indmoney.com/'))!
  expect(new URL(consent).searchParams.get('scope')).toBe('portfolio:read market:read')
  const back = await asha.open(`/api/sources/indmoney/callback?${new URLSearchParams(indmoney.consent('asha', consent))}`)
  await back.see(/Once a day the Almirah reads your INDmoney holdings/)
  await back.press('button', 'Connect this INDmoney account')
  await back.see('INDmoney: connected. Not checked yet.')

  for (let i = 0; i < 3; i++) await server.jobs.tick()
  const notifications = await asha.open('/notifications')
  await notifications.see(/INDmoney and the Almirah differ on Made-up Industries Ltd\. INDmoney: 140 units, worth INR 1,82,000\.00\. The Almirah: 150\.000 units/)
}, 120_000)

import { Link } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { Linking, Text, View } from 'react-native'
import { api, refusal, refusalOf } from '../api'
import type { ReviewView } from '../review/Review'
import { Indmoney } from './Indmoney'
import { TiingoKey } from './ProviderKeys'
import { Body, Button, Field, Problem, Screen, size, Toggle, useNewest, useSubmit } from '../ui'

interface Connection {
  personId: string
  name: string
  address: string
  status: string
  testingClient: boolean
}
interface Subject {
  id: string
  subject: string
  verdict: 'read' | 'ignore'
  decidedBy: 'rule' | 'keyword' | 'model' | 'member'
  needsRule: boolean
}
interface Sender {
  id: string
  address: string
  area: string
  addedBy: string | null
  builtIn: boolean
  subjects: Subject[]
  /** Subjects other Members' inboxes had: a count, never their text (CAP-23). */
  fromOthers: number
}
interface BuiltIn {
  name: string
  address: string
  area: string
}

const REFUSED = 'Google no longer accepts this connection. Reconnect Gmail.'
// OPS-37: the mark of a Google client left in Testing.
const TESTING = 'This happened about seven days after connecting: the Google client is probably still in Testing. Publish it In production (step 5 of the guide), then reconnect.'

/** A connection's state, in words (APP-23). */
const stateOf = (c: Connection) =>
  c.status === 'connected' ? `connected as ${c.address}` : c.status === 'rejected' ? `${REFUSED}${c.testingClient ? ` ${TESTING}` : ''}` : 'disconnected'

/** What became of a subject's mail, in words (CAP-21, CAP-24, APP-23). */
const verdictOf = (t: Subject) =>
  t.decidedBy === 'rule'
    ? 'parsed by rule.'
    : t.decidedBy === 'member'
      ? `${t.verdict === 'read' ? 'read' : 'ignored'}, set by a Member.`
      : t.verdict === 'read'
        ? 'read by AI.'
        : 'ignored.'

const heading = { fontSize: size(1.25), fontWeight: 'bold' } as const

/**
 * Manage → Sources: the Google setup guide (OPS-36, OPS-37), each Member's Gmail (CAP-1, CAP-3, CAP-4), and the Tracked senders (CAP-5 to CAP-8).
 * A Limited Member sees only their own Gmail: the guide and the Tracked senders are a Full Member's (CAP-33).
 * `open` sends the Member to Google's consent screen; `outcome` is what the server said when Google sent them back: `confirm` or `failed`.
 * Each Tracked sender lists its subjects and what became of their mail; a Full Member reads or ignores a subject (CAP-21, CAP-24).
 * A Full Member turns discovery of new senders in their own Gmail off or on (CAP-28); it never runs for a Limited Member (CAP-33).
 */
export function Sources({ personId, full, open = Linking.openURL, outcome, indmoney }: { personId: string; full: boolean; open?: (url: string) => unknown; outcome?: string; indmoney?: string }) {
  const [gmail, setGmail] = useState<{ connections: Connection[]; stopped: string | null; pending: string | null; clientSet: boolean; redirectUri: string }>()
  const [senders, setSenders] = useState<{ senders: Sender[]; builtIn: BuiltIn[] }>()
  const [discovery, setDiscovery] = useState<boolean>()
  const [found, setFound] = useState<{ name: string; address: string; count: number; earliest: number }[]>()
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [address, setAddress] = useState('')
  const [months, setMonths] = useState('24')
  const { busy, problem, setProblem, submit } = useSubmit()
  const newest = useNewest()
  // APP-26: the last refusal was "backups first", so the screen says where to go (#55 review finding 3).
  const [backupsFirst, setBackupsFirst] = useState(false)
  /** A refused connect or confirm: the server's own words, and whether backups come first. */
  const refused = async (res: { json(): Promise<unknown> }, otherwise: string) => {
    const { error, backups } = await refusalOf(res)
    setBackupsFirst(backups)
    return error ?? otherwise
  }

  const load = useCallback(() => {
    // APP-28: asked of Gmail apart from the rest, so a slow or failed search never holds up the screen.
    if (full) {
      api()
        .api.sources.gmail.found.$get()
        .then(async (res) => setFound(res.status === 200 ? (await res.json()).found : undefined))
        .catch(() => setFound(undefined))
    }
    newest(
      Promise.all([api().api.sources.gmail.$get(), api().api.sources.senders.$get(), api().api.sources.discovery.$get()]).then(async ([g, s, d]) => {
        if (!g.ok || !s.ok || !d.ok) throw new Error()
        return [await g.json(), await s.json(), await d.json()] as const
      }),
      ([g, s, d]) => {
        setGmail(g)
        setSenders(s)
        setDiscovery(d.on)
      },
      () => setProblem('Sources could not be loaded.'),
    )
  }, [full, newest, setProblem])
  useEffect(load, [load])

  // Runs one change, then reloads. Its problem, if any, is said in words.
  const change = (run: () => Promise<string | null>) =>
    submit(async () => {
      const failed = await run()
      load()
      return failed
    })

  const saveClient = () =>
    change(async () => {
      for (const [name, value] of [['google-client-id', clientId.trim()], ['google-client-secret', clientSecret.trim()]] as const) {
        const res = await api().api.secrets[':name'].$put({ param: { name }, json: { value } })
        if (!res.ok) return 'The Google client could not be saved. Check both fields and try again.'
      }
      setClientSecret('')
      return null
    })

  const connect = () =>
    submit(async () => {
      const res = await api().api.sources.gmail.connect.$post()
      setBackupsFirst(false)
      if (res.status !== 200) return refused(res, 'Gmail could not be connected. Try again.')
      await open((await res.json()).url)
      return null
    })

  // CAP-1: whoever agreed on Google's screen, nothing is connected until the Member says this is the account they meant.
  const confirm = () =>
    change(async () => {
      setBackupsFirst(false)
      const res = await api().api.sources.gmail.confirm.$post()
      return res.ok ? null : refused(res, 'Gmail could not be connected. Connect it again.')
    })
  const discard = () => change(async () => ((await api().api.sources.gmail.pending.$delete()).ok ? null : 'The account could not be discarded. Try again.'))

  const disconnect = () => change(async () => ((await api().api.sources.gmail.$delete()).ok ? null : 'Gmail could not be disconnected. Try again.'))

  const track = (sender: { address: string; area: string; months?: number }) =>
    change(async () => {
      const res = await api().api.sources.senders.$post({ json: sender })
      if (!res.ok) return (await refusal(res)) ?? 'The sender could not be tracked. Try again.'
      setAddress('')
      return null
    })

  // A Member's verdict for a subject: the model is not asked about it again; mail set aside under it is read at the next run.
  const decide = (id: string, verdict: 'read' | 'ignore') =>
    change(async () => ((await api().api.sources.verdicts[':id'].$patch({ param: { id }, json: { verdict } })).ok ? null : 'The verdict could not be saved. Try again.'))

  const discover = (on: boolean) => change(async () => ((await api().api.sources.discovery.$put({ json: { on } })).ok ? null : 'Discovery could not be changed. Try again.'))

  const mine = gmail?.connections.find((c) => c.personId === personId)
  const steps = [
    'Open console.cloud.google.com and sign in with any Google account. Create a project, such as "Almirah".',
    'In APIs & Services → Library, find the Gmail API and enable it.',
    'In Google Auth Platform → Branding, fill in the app name and your email. Under Audience choose External, and add each Member\'s Gmail address as a test user for now.',
    'In Data Access, add the scope https://www.googleapis.com/auth/gmail.modify. It reads and labels mail; it never deletes.',
    'In Audience, press "Publish app" so the status is In production. A client left in Testing loses its connection every seven days. Google will say the app is unverified: that is expected for a family\'s own server.',
    `In Clients, create a client of type "Web application", and add this authorised redirect URI: ${gmail?.redirectUri ?? '…'}. Google accepts only an https address (or localhost) here, so set PUBLIC_URL to your https address first.`,
    'Copy the client ID and client secret into the fields below.',
  ]

  return (
    <Screen title="Sources">
      {outcome === 'failed' && (
        <Text accessibilityRole="alert" style={{ fontSize: size(1) }}>
          Gmail could not be connected. Try again.
        </Text>
      )}

      {full && (
        <>
      <Text accessibilityRole="header" aria-level={2} style={heading}>
        Google setup guide
      </Text>
      <Body>Gmail is read with your own Google client, made once for this Almirah. A Full Member does this.</Body>
      <View role="list" aria-label="Google setup guide" style={{ gap: 8 }}>
        {steps.map((step, i) => (
          <View role="listitem" key={i}>
            <Body>
              {i + 1}. {step}
            </Body>
          </View>
        ))}
      </View>
      {gmail && <Body>{gmail.clientSet ? 'The Google client is set up.' : 'The Google client is not set up yet.'}</Body>}
      <Field label="Client ID" value={clientId} onChangeText={setClientId} autoCapitalize="none" autoCorrect={false} />
      <Field label="Client secret" value={clientSecret} onChangeText={setClientSecret} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" />
      <Button label="Save the Google client" onPress={saveClient} disabled={busy || !clientId.trim() || !clientSecret.trim()} />
        </>
      )}

      <Text accessibilityRole="header" aria-level={2} style={heading}>
        Gmail
      </Text>
      {gmail?.connections.length === 0 && <Body>{full ? 'No Member has connected Gmail yet.' : 'Your Gmail is not connected.'}</Body>}
      {!full && gmail?.clientSet === false && <Body>Gmail cannot be connected until a Full Member sets up the Google client.</Body>}
      <View role="list" aria-label="Gmail connections" style={{ gap: 8 }}>
        {gmail?.connections.map((c) => (
          <View role="listitem" key={c.personId}>
            <Body>
              {c.name}: {stateOf(c)}
            </Body>
          </View>
        ))}
      </View>
      {gmail?.pending && (
        <View role="group" aria-label="Account waiting to be connected" style={{ gap: 8 }}>
          <Body>Connect {gmail.pending} to Almirah? Only mail from Tracked senders is read.</Body>
          <Button label={`Connect ${gmail.pending}`} onPress={confirm} disabled={busy} />
          <Button label="Discard this account" onPress={discard} disabled={busy} />
        </View>
      )}
      {mine?.status === 'connected' ? (
        <Button label="Disconnect my Gmail" onPress={disconnect} disabled={busy} />
      ) : (
        <Button label="Connect my Gmail" onPress={connect} disabled={busy || !gmail?.clientSet} />
      )}
      {full && discovery !== undefined && (
        <>
          <Toggle label="Suggest new senders from my Gmail" value={discovery} onChange={discover} disabled={busy} />
          <Body>Once a day, the sender and subject of your new mail, never its body, are checked for banks and other finance senders no one Tracks yet. A likely one is suggested to you alone in Notifications.</Body>
        </>
      )}

      {/* HLD-23: each Member's own INDmoney, a Limited Member's too (HH-30). */}
      <Indmoney open={open} outcome={indmoney} />

      {full && (
        <>
      <Text accessibilityRole="header" aria-level={2} style={heading}>
        Tracked senders
      </Text>
      <Body>Only mail from these senders is ever fetched, from every connected Gmail. Label a message Almirah/Include in Gmail to add it anyway, or Almirah/Skip to keep it out.</Body>
      {senders?.senders.length === 0 && <Body>No senders are Tracked yet.</Body>}
      <View role="list" aria-label="Tracked senders" style={{ gap: 8 }}>
        {senders?.senders.map((s) => (
          <View role="listitem" key={s.id}>
            <Body>
              {[s.address, s.area, ...(s.builtIn ? ['built in'] : []), ...(s.addedBy ? [`added by ${s.addedBy}`] : [])].join(', ')}
            </Body>
            <View role="list" aria-label={`Subjects from ${s.address}`} style={{ gap: 4, paddingLeft: 16 }}>
              {s.subjects.map((t) => (
                <View role="listitem" key={t.id}>
                  <Body>
                    {t.subject}: {verdictOf(t)}
                    {t.needsRule ? ' Needs a rule.' : ''}
                  </Body>
                  {/* A rule reads its own alerts whatever this says; for a rule's subject it decides only mail no rule reads. */}
                  <Button
                    label={`${t.verdict === 'read' ? 'Ignore' : 'Read'} ${t.decidedBy === 'rule' ? 'mail no rule reads titled ' : ''}"${t.subject}"`}
                    onPress={() => decide(t.id, t.verdict === 'read' ? 'ignore' : 'read')}
                    disabled={busy}
                  />
                </View>
              ))}
            </View>
            {s.fromOthers > 0 && <Body>{`And ${s.fromOthers} ${s.fromOthers === 1 ? 'subject' : 'subjects'} from other Members' mail.`}</Body>}
          </View>
        ))}
      </View>
      {found?.length ? (
        <>
          <Body>Found in your Gmail: confirm the senders to Track, and their mail is fetched from every connected Gmail.</Body>
          <View role="list" aria-label="Found in your Gmail" style={{ gap: 4 }}>
            {found.map((f) => (
              <View role="listitem" key={f.address}>
                {/* The day in the device's own zone, as YYYY-MM-DD. */}
                <Body>{`${f.name} (${f.address}): ${f.count === 1 ? '1 email' : `${f.count} emails`}, the earliest from ${new Date(f.earliest).toLocaleDateString('en-CA')}.`}</Body>
              </View>
            ))}
          </View>
        </>
      ) : null}
      {senders?.builtIn.map((b) => <Button key={b.address} label={`Track ${b.name} (${b.address})`} onPress={() => track({ address: b.address, area: b.area })} disabled={busy} />)}
      <Field label="Sender address or domain" value={address} onChangeText={setAddress} autoCapitalize="none" autoCorrect={false} inputMode="email" />
      <Field label="Months of mail to fetch" value={months} onChangeText={setMonths} inputMode="numeric" />
      <Button label="Track this sender" onPress={() => track({ address: address.trim(), area: 'finance', months: Number(months) })} disabled={busy || !address.trim()} />
        </>
      )}
      {/* HLD-14: a Full Member sets the key US prices are asked with. */}
      {full && <TiingoKey />}
      <Problem>{problem}</Problem>
      {/* Final review, privacy 9: nothing is imported while backups are not set up, and the server says so. */}
      {gmail?.stopped && <Problem>{gmail.stopped}</Problem>}
      {/* APP-26: refused until backups are set up, the Member is told where that is done, or whom to ask. */}
      {(backupsFirst || !!gmail?.stopped) &&
        (full ? (
          <Link href="/manage/backups" accessibilityLabel="Set up backups">
            <Body>Set up backups</Body>
          </Link>
        ) : (
          <Body>Ask a Full Member to set up backups.</Body>
        ))}
    </Screen>
  )
}

/** For Notifications: "Reconnect Gmail" when Google refused this Member's connection (CAP-4), or that nothing needs them. */
export function GmailNotice({ personId }: { personId: string }) {
  const [refused, setRefused] = useState<Connection>()
  useEffect(() => {
    api()
      .api.sources.gmail.$get()
      .then(async (res) => (res.ok ? (await res.json()).connections : []))
      .then((connections) => setRefused(connections.find((c) => c.personId === personId && c.status === 'rejected')))
      .catch(() => setRefused(undefined))
  }, [personId])
  if (!refused) return <Body>Nothing needs you right now.</Body>
  return (
    <View style={{ gap: 8 }}>
      <Body>
        {REFUSED}
        {refused.testingClient ? ` ${TESTING}` : ''}
      </Body>
      <Link href="/manage/sources" accessibilityLabel="Reconnect Gmail">
        <Body>Reconnect Gmail</Body>
      </Link>
    </View>
  )
}

/** A sender discovery suggested from the Member's own inbox (CAP-27): who it is, the subjects it was seen with, and three answers. */
export const SenderReview: ReviewView = ({ item, onDecided }) => {
  const [found, setFound] = useState<{ address: string; area: string; subjects: string[]; canTrack: boolean }>()
  const [loadProblem, setLoadProblem] = useState<string | null>(null)
  const newest = useNewest()
  const { busy, problem, submit } = useSubmit()

  useEffect(() => {
    const answer = api()
      .api.sources.discovered[':id'].$get({ param: { id: item.id } })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return res.json()
      })
    newest(answer, setFound, () => setLoadProblem('This suggestion could not be loaded.'))
  }, [item.id, newest])

  if (!found) return <Problem>{loadProblem}</Problem>
  const answer = (said: 'track' | 'ignore' | 'later') =>
    submit(async () => {
      const res = await api().api.sources.discovered[':id'].$post({ param: { id: item.id }, json: { answer: said } })
      if (!res.ok) return (await refusal(res)) ?? 'The answer could not be saved. Try again.'
      onDecided()
      return null
    })
  return (
    <View style={{ gap: 8 }}>
      <Body>{`${found.address} may send ${found.area} mail. That is the address the mail claims to be from; it has not been verified. Seen in your Gmail with these subjects:`}</Body>
      <View role="list" aria-label={`Subjects from ${found.address}`} style={{ gap: 4, paddingLeft: 16 }}>
        {found.subjects.map((subject) => (
          <View role="listitem" key={subject}>
            <Body>{subject}</Body>
          </View>
        ))}
      </View>
      {found.canTrack && (
        <>
          <Body>Track it, and the address goes on the Tracked sender list every Full Member sees, and mail from it is read in every connected Gmail.</Body>
          <Button label={`Track ${found.address}`} onPress={() => answer('track')} disabled={busy} />
        </>
      )}
      <Body>Ignore it and it is not suggested to you again; ask later and new mail from it may suggest it again after 30 days.</Body>
      <Button label={`Ignore ${found.address}`} onPress={() => answer('ignore')} disabled={busy} />
      <Button label={`Ask later about ${found.address}`} onPress={() => answer('later')} disabled={busy} />
      <Problem>{problem}</Problem>
    </View>
  )
}
// Answered Track, Ignore or Ask later, never just dismissed: it would come straight back (review finding 11).
SenderReview.answersOnly = true

/**
 * The Sources Area's Review items: a likely sender to Track (answered only), or an email from a Tracked sender whose sender
 * Gmail could not confirm (ADR 0013, review finding 8), said in words and dismissed; and INDmoney's two about the
 * connection itself (HLD-27).
 */
export const SourcesReview: ReviewView = (props) => {
  if (props.item.kind === 'sources.unverified') return <Body>Almirah could not confirm who sent this email, so nothing was read from it. If it is genuine, check that the sender signs its mail, or enter what it says by hand.</Body>
  // HLD-27: INDmoney refused the Member's token; the checks wait until they connect again.
  if (props.item.kind === 'sources.indmoney-reconnect')
    return (
      <View style={{ gap: 8 }}>
        <Body>INDmoney no longer accepts your connection, so your holdings are not being checked.</Body>
        <Link href="/manage/sources" accessibilityLabel="Reconnect INDmoney">
          <Body>Reconnect INDmoney</Body>
        </Link>
      </View>
    )
  if (props.item.kind === 'sources.indmoney-unreadable') return <Body>INDmoney's answer could not be read, so your holdings were not checked. The Almirah tries again tomorrow.</Body>
  return <SenderReview {...props} />
}
SourcesReview.answersOnly = ['sources.new-sender']

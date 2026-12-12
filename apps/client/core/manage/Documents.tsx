import { Link } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { Platform, View } from 'react-native'
import type { DocumentCalls, DocumentItem, Picked } from '../api'
import type { ReviewView } from '../review/Review'
import { AsVisibleToYou, Body, Button, Field, Lock, Problem, PRIVATE_MEANS, Screen, Toggle, useNewest, useSubmit } from '../ui'

/** A Document's state, in words (APP-23). */
const said = { open: '', locked: '. Locked: give its password below', unreadable: '. Not readable: it could not be opened safely, so nothing will be read from it' }

/**
 * Manage → Documents: upload a file (CAP-29), see the Documents visible to you, open locked PDFs with their password
 * (CAP-31), and open or pin a Document: pinned ones and the last opened are kept on this device (APP-21).
 */
export function Documents({ calls }: { calls: DocumentCalls }) {
  const [list, setList] = useState<{ documents: DocumentItem[]; asVisibleToYou: boolean } | null>(null)
  const [loadProblem, setLoadProblem] = useState<string | null>(null)
  const [isPrivate, setPrivate] = useState(false)
  const [password, setPassword] = useState('')
  const sending = useSubmit()
  const opening = useSubmit()
  const viewing = useSubmit()
  const pinning = useSubmit()
  const newest = useNewest()

  const load = useCallback(() => newest(calls.list(), setList, () => setLoadProblem('Your Documents could not be loaded. Try again.')), [calls, newest])
  useEffect(load, [load])
  // APP-21: which are really on this device, checked again whenever what it keeps changes (#63 review finding 11).
  const [kept, setKept] = useState<{ ids: Set<string>; full: boolean }>({ ids: new Set(), full: false })
  const keptNewest = useNewest()
  useEffect(() => {
    if (!list) return
    const check = () => keptNewest(calls.kept(list.documents), setKept, () => undefined)
    check()
    return calls.onKept(check)
  }, [calls, list, keptNewest])

  const { submit } = sending
  const send = useCallback(
    (file: Picked) =>
      submit(async () => {
        const problem = await calls.upload(file, isPrivate)
        if (!problem) load()
        return problem
      }),
    [calls, isPrivate, load, submit],
  )
  // A file dropped anywhere on the screen is uploaded (web only).
  useEffect(() => calls.onDrop(send), [calls, send])

  const choose = () =>
    submit(async () => {
      const file = await calls.pick()
      if (!file) return null
      const problem = await calls.upload(file, isPrivate)
      if (!problem) load()
      return problem
    })
  const unlock = () =>
    opening.submit(async () => {
      const problem = await calls.givePassword(password)
      if (!problem) {
        setPassword('')
        load()
      }
      return problem
    })
  const anyLocked = list?.documents.some((d) => d.state === 'locked') ?? false

  return (
    <Screen title="Documents">
      <Body>{Platform.OS === 'web' ? 'Drop a file anywhere on this screen, or choose one.' : 'Choose a file to keep.'} PDF, PNG or JPEG, up to 25 MB.</Body>
      <Toggle label="Private" value={isPrivate} onChange={setPrivate} />
      <Body>{PRIVATE_MEANS}</Body>
      <Body>Making a statement Private after it has been read does not hide what it put on an Account others see: change that Account instead.</Body>
      <Button label="Choose a file to upload" onPress={choose} disabled={sending.busy} />
      {sending.busy && <Body>Uploading…</Body>}
      <Problem>{sending.problem}</Problem>
      {anyLocked && (
        <View style={{ gap: 8 }}>
          <Body>A locked PDF opens with its password. It is kept encrypted and tried on your locked PDFs from now on; nobody can read it back.</Body>
          <Field label="Password for your locked PDFs" value={password} onChangeText={setPassword} secureTextEntry autoComplete="off" />
          <Button label="Open locked PDFs" onPress={unlock} disabled={opening.busy || !password} />
          <Problem>{opening.problem}</Problem>
        </View>
      )}
      <Problem>{loadProblem}</Problem>
      {list && <AsVisibleToYou when={list.asVisibleToYou} />}
      <Problem>{viewing.problem ?? pinning.problem}</Problem>
      {kept.full && <Body>Pinned and recently opened Documents fill the 200 MB this device keeps for them, so some are not kept. Unpin some to keep others.</Body>}
      {list?.documents.length === 0 && <Body>No Documents yet.</Body>}
      {list?.documents.map((document) => (
        <View key={document.id} role="group" aria-label={document.name} style={{ gap: 4 }}>
          <Body>
            {document.private && <Lock />}
            {document.name}
          </Body>
          <Body>
            {document.source === 'gmail' ? 'From Gmail' : 'Uploaded'}
            {said[document.state]}
          </Body>
          {kept.ids.has(document.id) ? <Body>Kept on this device</Body> : document.pinned && <Body>Pinned. Will be kept when this device is next online</Body>}
          <Button label={`Open ${document.name}`} onPress={() => viewing.submit(() => calls.open(document))} disabled={viewing.busy} worksOffline />
          <Button
            label={`${document.pinned ? 'Unpin' : 'Pin'} ${document.name}`}
            onPress={() =>
              pinning.submit(async () => {
                const problem = await calls.pin(document, !document.pinned)
                if (!problem) load()
                return problem
              })
            }
            disabled={pinning.busy}
          />
        </View>
      ))}
    </Screen>
  )
}

/**
 * Notifications' view of a Document's Review item: `document.needs-password` leads to Manage → Documents, where the password
 * answers it (CAP-31); `document.unreadable` only says so, and is dismissed (CAP-30).
 */
export const DocumentReview: ReviewView = ({ item }) => (
  <View style={{ gap: 8 }}>
    <Body>{item.kind === 'document.unreadable' ? 'A PDF of yours could not be read: it was too large or damaged to open safely. Its file is kept.' : 'A PDF of yours is locked. Give its password to open it.'}</Body>
    {item.kind === 'document.needs-password' && (
      <Link href="/manage/documents" accessibilityLabel="Give the password in Documents">
        <Body>Give the password in Documents</Body>
      </Link>
    )}
  </View>
)

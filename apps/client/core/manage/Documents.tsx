import { Link } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { Platform, View } from 'react-native'
import type { DocumentCalls, DocumentItem, Picked } from '../api'
import type { ReviewView } from '../review/Review'
import { AsVisibleToYou, Body, Button, Field, Lock, Problem, PRIVATE_MEANS, Screen, Toggle, useNewest, useSubmit } from '../ui'

/** Manage → Documents: upload a file (CAP-29), see the Documents visible to you, and open locked PDFs with their password (CAP-31). */
export function Documents({ calls }: { calls: DocumentCalls }) {
  const [list, setList] = useState<{ documents: DocumentItem[]; asVisibleToYou: boolean } | null>(null)
  const [loadProblem, setLoadProblem] = useState<string | null>(null)
  const [isPrivate, setPrivate] = useState(false)
  const [password, setPassword] = useState('')
  const sending = useSubmit()
  const opening = useSubmit()
  const newest = useNewest()

  const load = useCallback(() => newest(calls.list(), setList, () => setLoadProblem('Your Documents could not be loaded. Try again.')), [calls, newest])
  useEffect(load, [load])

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
  const anyLocked = list?.documents.some((d) => d.locked) ?? false

  return (
    <Screen title="Documents">
      <Body>{Platform.OS === 'web' ? 'Drop a file anywhere on this screen, or choose one.' : 'Choose a file to keep.'} PDF, PNG or JPEG, up to 25 MB.</Body>
      <Toggle label="Private" value={isPrivate} onChange={setPrivate} />
      <Body>{PRIVATE_MEANS}</Body>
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
      {list?.documents.length === 0 && <Body>No Documents yet.</Body>}
      {list?.documents.map((document) => (
        <View key={document.id} role="group" aria-label={document.name} style={{ gap: 4 }}>
          <Body>
            {document.private && <Lock />}
            {document.name}
          </Body>
          <Body>
            {document.source === 'gmail' ? 'From Gmail' : 'Uploaded'}
            {document.locked ? '. Locked: give its password below' : ''}
          </Body>
          {calls.download && <Button label={`Download ${document.name}`} onPress={() => calls.download?.(document)} />}
        </View>
      ))}
    </Screen>
  )
}

/** Notifications' view of a `document.needs-password` item: the password is given in Manage → Documents, which answers the item (CAP-31). */
export const DocumentReview: ReviewView = () => (
  <View style={{ gap: 8 }}>
    <Body>A PDF of yours is locked. Give its password to open it.</Body>
    <Link href="/manage/documents" accessibilityLabel="Give the password in Documents">
      <Body>Give the password in Documents</Body>
    </Link>
  </View>
)

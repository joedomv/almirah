import { CameraView, useCameraPermissions } from 'expo-camera'
import { useState } from 'react'
import { Body, Button, Field, Problem, Screen } from '../ui'
import { parseServerLink, type ServerLink } from './serverLink'

const NOT_AN_ADDRESS = 'That is not an Almirah address. It starts with https://, such as https://almirah.example.ts.net.'

/** Tells the app its server: scan a setup or invite QR code, or type the address (APP-2). */
/** `onConnect` rejects when this device could not keep the address; nothing was switched then. */
export function Connect({ onConnect }: { onConnect: (link: ServerLink) => Promise<void> }) {
  const [address, setAddress] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [, askForCamera] = useCameraPermissions()

  const use = (input: string) => {
    const link = parseServerLink(input)
    if (link) onConnect(link).catch(() => setProblem('This device could not save the address. Try again.'))
    else setProblem(NOT_AN_ADDRESS)
    setScanning(false)
  }

  const scan = async () => {
    const { granted } = await askForCamera()
    if (granted) setScanning(true)
    else setProblem('Almirah may not use the camera. Allow it in Settings, or type the address instead.')
  }

  if (scanning) {
    return (
      <Screen title="Scan the QR code">
        <Body>Point the camera at the QR code on your server's setup page, or on an invite.</Body>
        <CameraView
          accessibilityLabel="Camera, looking for a QR code"
          style={{ flex: 1 }}
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={({ data }) => use(data)}
        />
        <Button label="Type the address instead" onPress={() => setScanning(false)} />
      </Screen>
    )
  }

  return (
    <Screen title="Find your Almirah">
      <Button label="Scan a QR code" onPress={() => {
          scan().catch(() => setProblem('The camera could not be opened. Type the address instead.'))
        }} />
      <Field label="Or type your server's address" value={address} onChangeText={setAddress} autoCapitalize="none" autoCorrect={false} keyboardType="url" onSubmitEditing={() => use(address)} />
      <Problem>{problem}</Problem>
      <Button label="Connect" onPress={() => use(address)} disabled={!address.trim()} />
    </Screen>
  )
}

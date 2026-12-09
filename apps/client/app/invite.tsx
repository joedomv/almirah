import { Redirect } from 'expo-router'

// An invite link lands here (HH-14). The layout shows the join screen in its place; once joined, this sends the Member Home.
export default function Invite() {
  return <Redirect href="/" />
}

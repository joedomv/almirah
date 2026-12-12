/**
 * APP-26: why a Source (connecting Gmail, uploading a Document) is refused before backups are chosen. `needs` lets the app
 * point a Full Member to Manage → Backups, and tell a Limited Member to ask one. Its own module, so Documents can use it
 * without importing the backups code, which imports Documents.
 */
export const backupsFirst = {
  error: 'No Source can be connected, and nothing uploaded, before backups are set up: a Full Member must choose a backup target in Manage → Backups, or choose "later" there.',
  needs: 'backups',
} as const

/** Final review, privacy 9: why connected Sources import nothing while no backup target is set and "later" is not chosen. */
export const STOPPED = 'Nothing is being imported: backups are not set up. A Full Member must add a backup target in Manage → Backups, or choose "later" there.'

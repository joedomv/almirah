import type { Migration } from 'kysely/migration'
import * as m0001 from './0001_meta.ts'
import * as m0002 from './0002_secret.ts'
import * as m0003 from './0003_people_and_sign_in.ts'
import * as m0004 from './0004_invite.ts'
import * as m0005 from './0005_passkey_and_totp.ts'
import * as m0006 from './0006_credential.ts'
import * as m0008 from './0008_reset_links_as_digests.ts'
import * as m0009 from './0009_roles_and_guardians.ts'
import * as m0010 from './0010_jobs.ts'
import * as m0011 from './0011_sources.ts'
import * as m0014 from './0014_review.ts'
import * as m0016 from './0016_documents.ts'
import * as m0019 from './0019_hourly_job.ts'
import * as m0020 from './0020_backups.ts'
import * as m0022 from './0022_discovery.ts'
import * as m0023 from './0023_ask.ts'
import * as m0025 from './0025_backup_prune.ts'
import * as m0027 from './0027_onboarding.ts'
import * as m0028 from './0028_pinned_document.ts'
import * as m0035 from './0035_model_usage.ts'
import * as m0036 from './0036_indmoney.ts'
import * as m0043 from './0043_sender_found.ts'

// Hand-written migrations (ADR 0001), run in name order. Never edit one that has shipped.
export const migrations: Record<string, Migration> = {
  '0001_meta': m0001,
  '0002_secret': m0002,
  '0003_people_and_sign_in': m0003,
  '0004_invite': m0004,
  '0005_passkey_and_totp': m0005,
  '0006_credential': m0006,
  // 0007 is Finance's (areas/finance/schema/migrations.ts): one number sequence for both.
  '0008_reset_links_as_digests': m0008,
  '0009_roles_and_guardians': m0009,
  '0010_jobs': m0010,
  '0011_sources': m0011,
  // 0012, 0013, 0015, 0017 and 0018 are Finance's.
  '0014_review': m0014,
  '0016_documents': m0016,
  '0019_hourly_job': m0019,
  '0020_backups': m0020,
  // 0021 is Finance's.
  '0022_discovery': m0022,
  '0023_ask': m0023,
  // 0024 is Finance's.
  '0025_backup_prune': m0025,
  // 0026 is retired: #51 needed no migration. Never fill it: databases already ran later ones.
  '0027_onboarding': m0027,
  '0028_pinned_document': m0028,
  // 0029 is retired (the statements migration moved to 0031); 0030 to 0034 are Finance's. Never fill a gap.
  '0035_model_usage': m0035,
  '0036_indmoney': m0036,
  // 0037 to 0042 are Finance's.
  '0043_sender_found': m0043,
  // The next migration, core's or Finance's, takes the next number after the highest in either list.
}

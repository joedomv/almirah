import { flatten, htmlToText } from '../apps/server/src/core/sources/capturing.ts'
const mod = await import(process.argv[2]!)
for (const rule of Object.values(mod) as any[]) for (const f of [...rule.fixtures, ...(rule.mustNotRead ?? [])]) console.log(JSON.stringify(flatten(f.text ?? htmlToText(f.html))), '\n')

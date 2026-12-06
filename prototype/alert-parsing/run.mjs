// PROTOTYPE. node run.mjs [llm-results.json]  — scores rules, an LLM, and rules-then-LLM on the same fixtures.
import fs from 'node:fs'; import { fixtures } from './fixtures.mjs'; import { parse, flat } from './rules.mjs';
const FIELDS = ['kind', 'direction', 'amount', 'account', 'date', 'payee', 'ref'];
const same = (a, b) => (a ?? null) === (b ?? null) || String(a ?? '').toLowerCase().trim() === String(b ?? '').toLowerCase().trim();
const wrong = (got, want) => got == null ? ['(no result)'] : FIELDS.filter(f => f in want && !same(got[f], want[f]));
const file = process.argv.slice(2).find(a => !a.startsWith('--')), llm = file ? Object.fromEntries(JSON.parse(fs.readFileSync(file, 'utf8')).map(x => [x.id, x])) : null;
const tally = {}; const add = (name, f, bad) => { const t = tally[name] ??= { seen: [0, 0], unseen: [0, 0] }; const k = f.seen ? 'seen' : 'unseen'; t[k][1]++; if (!bad.length) t[k][0]++; };
for (const f of fixtures) { const rules = parse(f), rb = wrong(rules, f.want); add('rules', f, rb); let line = `${rb.length ? 'FAIL' : 'ok  '} rules  ${f.id}${rb.length ? '  wrong: ' + rb.join(',') : ''}`;
  if (llm) { const lb = wrong(llm[f.id], f.want); add('llm', f, lb); add('rules, then llm', f, rules ? rb : lb); line += `\n${lb.length ? 'FAIL' : 'ok  '} llm    ${f.id}${lb.length ? '  wrong: ' + lb.map(k => `${k}=${JSON.stringify(llm[f.id]?.[k])}`).join(',') : ''}`; }
  console.log(line); }
console.log('\nemails fully correct      seen formats   unseen formats'); for (const [n, t] of Object.entries(tally)) console.log(n.padEnd(22), `${t.seen[0]}/${t.seen[1]}`.padEnd(14), `${t.unseen[0]}/${t.unseen[1]}`);
const chars = fixtures.map(f => flat(f.text).length), avg = chars.reduce((a, b) => a + b) / chars.length, tokIn = avg / 4 + 450, tokOut = 110;
console.log(`\naverage flattened body ${Math.round(avg)} chars, about ${Math.round(tokIn)} input and ${tokOut} output tokens per email (estimate: 4 chars per token, 450-token prompt)`);
for (const [m, i, o] of [['Haiku 5.5', 0.10, 0.50], ['Sonnet 5.5', 2, 10]]) console.log(`${m}: about $${((tokIn * i + tokOut * o) / 1e6).toFixed(5)} per email, $${((tokIn * i + tokOut * o) / 1e6 * 6000).toFixed(2)} per 6,000 emails a year`);
if (process.argv.includes('--dump')) fs.writeFileSync('/tmp/llm-in/inputs.json', JSON.stringify(fixtures.map(({ id, from, subject, text }) => ({ id, from, subject, text: flat(text) })), null, 1));

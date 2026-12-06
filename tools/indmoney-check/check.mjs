#!/usr/bin/env node
// THROWAWAY task script for issue #21. Checks whether INDmoney's MCP server accepts a self-hosted client.
// No dependencies; needs Node 22+. Prints field NAMES and types only, never your values.
// Tokens are saved to ~/.almirah-indmoney-check.json (mode 600), outside the repo. Delete that file when done.
//
// On atlas, prefix each line with: docker exec -it runner run indmoney-check
//   node check.mjs discover            read INDmoney's public OAuth metadata (no sign-in)
//   node check.mjs login               register a client, sign in (OTP + MPIN in your browser), list tools, show the snapshot's shape
//   node check.mjs call <tool> '<json>'  show the shape of any tool's result, e.g. call networth_holdings '{"asset_class":"MF"}'
//   node check.mjs shapes              show the result shape of the portfolio and family tools in one go
//   node check.mjs check               later: refresh the token and report how long the session has lasted
import http from 'node:http'; import crypto from 'node:crypto'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import assert from 'node:assert';

// On atlas the runner sets PORT and CALLBACK_URL (tailnet-only), so sign-in works from a phone. Without them it falls back to this machine.
const MCP = 'https://mcp.indmoney.com/mcp', PORT = process.env.PORT || 8765, ORIGIN = process.env.CALLBACK_URL, REDIRECT = `${(ORIGIN || `http://127.0.0.1:${PORT}`).replace(/\/$/, '')}/callback`;
const STORE = path.join(os.homedir(), '.almirah-indmoney-check.json');
const SCOPE = 'portfolio:read market:read'; // read scopes only; never insights:write

// Replace every value with its type so nothing personal is printed.
// A string may hide JSON or a markdown table. Show its structure, with every letter and digit masked unless it is a JSON key or a table header.
const str = v => { const t = v.trim();
  if (/^[\[{]/.test(t)) try { return { '(JSON inside a string)': shape(JSON.parse(t)) }; } catch {}
  const rows = t.split('\n').filter(l => l.trim().startsWith('|'));
  if (rows.length > 1) return { '(markdown table)': rows[0].trim(), rows: rows.length - 2 };
  return v.length < 80 ? 'string' : { '(text)': v.length + ' chars, ' + t.split('\n').length + ' lines', skeleton: t.slice(0, 300).replace(/[a-z]/gi, 'a').replace(/\d/g, '9') }; };
const shape = v => typeof v === 'string' ? str(v) : Array.isArray(v) ? (v.length ? [shape(v[0]), `(${v.length} items)`] : []) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)])) : typeof v;
assert.deepEqual(shape({ a: 1, b: [{ c: 'x' }, { c: 'y' }] }), { a: 'number', b: [{ c: 'string' }, '(2 items)'] });

const j = async (url, init) => { const r = await fetch(url, init); const t = await r.text(); if (!r.ok) throw new Error(`${init?.method || 'GET'} ${url} -> ${r.status}\n${t.slice(0, 500)}`); return JSON.parse(t); };
const form = o => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o) });
const load = () => JSON.parse(fs.readFileSync(STORE, 'utf8'));
const save = s => fs.writeFileSync(STORE, JSON.stringify(s, null, 2), { mode: 0o600 });

async function discover() {
  const prm = await j('https://mcp.indmoney.com/.well-known/oauth-protected-resource/mcp');
  const as = prm.authorization_servers[0].replace(/\/$/, '');
  const meta = await j(`${as}/.well-known/oauth-authorization-server`);
  return { resource: prm.resource || MCP, meta };
}

let rpcId = 0;
async function rpc(s, method, params, notify) {
  const r = await fetch(MCP, { method: 'POST', headers: { authorization: `Bearer ${s.tokens.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(s.session ? { 'mcp-session-id': s.session } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(notify ? {} : { id: ++rpcId }) }) });
  if (r.headers.get('mcp-session-id')) s.session = r.headers.get('mcp-session-id');
  const t = await r.text(); if (!r.ok) throw new Error(`${method} -> ${r.status}\n${t.slice(0, 500)}`);
  if (notify) return;
  const body = (r.headers.get('content-type') || '').includes('event-stream') ? t.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5)).pop() : t;
  const m = JSON.parse(body); if (m.error) throw new Error(`${method}: ${JSON.stringify(m.error)}`); return m.result;
}
async function open(s) { s.session = undefined; await rpc(s, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'almirah-check', version: '0' } }); await rpc(s, 'notifications/initialized', undefined, true); }
async function callShape(s, name, args) {
  const res = await rpc(s, 'tools/call', { name, arguments: args });
  const parsed = res.structuredContent ?? (res.content || []).map(c => { if (c.type !== 'text') return c.type; try { return JSON.parse(c.text); } catch { return `text (${c.text.length} chars, not JSON)`; } });
  console.log(`\n${name} result shape (values hidden):\n` + JSON.stringify(shape(parsed), null, 2));
}

const [cmd = 'login', a1, a2] = process.argv.slice(2);
if (cmd === 'discover') { const d = await discover(); console.log(JSON.stringify({ resource: d.resource, ...d.meta }, null, 2)); }

if (cmd === 'login') {
  const { resource, meta } = await discover();
  const client = await j(meta.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Almirah self-hosted check', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'client_secret_post', scope: SCOPE }) });
  console.log('1. Registration accepted for a non-Claude client with redirect', REDIRECT);
  const verifier = crypto.randomBytes(32).toString('base64url'), state = crypto.randomBytes(16).toString('hex');
  const url = `${meta.authorization_endpoint}?` + new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, scope: SCOPE, state, resource, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  console.log('\n2. Open this URL and sign in with OTP + MPIN:\n\n' + url + '\n');
  const code = await new Promise((ok, bad) => { const srv = http.createServer((q, r) => { const u = new URL(q.url, REDIRECT); if (!u.pathname.endsWith('/callback')) return r.end(); r.end('Done. Go back to the terminal.'); srv.close(); u.searchParams.get('state') === state && u.searchParams.get('code') ? ok(u.searchParams.get('code')) : bad(new Error('callback: ' + u.search)); }).listen(PORT, ORIGIN ? '0.0.0.0' : '127.0.0.1'); });
  const tokens = await j(meta.token_endpoint, form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: client.client_id, client_secret: client.client_secret ?? '', code_verifier: verifier, resource }));
  const s = { client, tokens, token_endpoint: meta.token_endpoint, resource, signed_in_at: new Date().toISOString() }; save(s);
  console.log('3. Signed in. access token expires_in:', tokens.expires_in, '| refresh token issued:', !!tokens.refresh_token, '| scope:', tokens.scope);
  await open(s); const { tools } = await rpc(s, 'tools/list', {});
  console.log('\n4. Tools and their inputs:'); for (const t of tools) console.log(' -', t.name, JSON.stringify(t.inputSchema?.properties ?? {}));
  await callShape(s, 'networth_snapshot', {}); save(s);
  console.log(`\nSaved to ${STORE}. Run "node check.mjs check" each day to measure the session length.`);
}

if (cmd === 'shapes') { const s = load(); await open(s);
  for (const [n, a] of [['networth_snapshot', {}], ['get_family_members', {}], ['get_family_portfolio', {}], ...['MF', 'IND_STOCK', 'US_STOCK', 'SA', 'EPF'].map(t => ['networth_holdings', { asset_type: t }])])
    try { console.log('\n# ' + n + ' ' + JSON.stringify(a)); await callShape(s, n, a); } catch (e) { console.log('failed: ' + e.message.slice(0, 200)); } }

if (cmd === 'call') { const s = load(); await open(s); await callShape(s, a1, JSON.parse(a2 || '{}')); }

if (cmd === 'check' && !fs.existsSync(STORE)) console.log('Not signed in yet. Run login first.');
else if (cmd === 'check') {
  const s = load(), days = ((Date.now() - new Date(s.signed_in_at)) / 864e5).toFixed(1);
  try {
    const t = await j(s.token_endpoint, form({ grant_type: 'refresh_token', refresh_token: s.tokens.refresh_token, client_id: s.client.client_id, client_secret: s.client.client_secret ?? '', resource: s.resource }));
    s.tokens = { ...s.tokens, ...t }; save(s); // refresh tokens may rotate, so keep the new one
    await open(s); await rpc(s, 'tools/list', {});
    console.log(`Still valid ${days} days after sign-in (no OTP needed).`);
    // One more fact for Cross-check: is investment_code an ISIN? Prints counts and masked patterns only.
    for (const t of ['MF', 'IND_STOCK', 'US_STOCK']) { const r = await rpc(s, 'tools/call', { name: 'networth_holdings', arguments: { asset_type: t } });
      const codes = JSON.parse(r.structuredContent.result).holdings.map(h => String(h.investment_code));
      console.log(t, 'codes:', codes.length, '| look like ISINs:', codes.filter(c => /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(c)).length, '| patterns:', [...new Set(codes.map(c => c.replace(/[a-z]/gi, 'A').replace(/\d/g, '9')))].slice(0, 4).join(' ')); }
  } catch (e) { console.log(`Session ended ${days} days after sign-in:\n${e.message}`); }
}

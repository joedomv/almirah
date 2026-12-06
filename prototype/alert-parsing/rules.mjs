// PROTOTYPE. Candidate 1: hand-written rules, one anchored regex per sender and email type.
const A = String.raw`[\d,]+(?:\.\d+)?`, r = (s, ...v) => new RegExp(String.raw(s, ...v));
const HDFC = /@hdfcbank\.(bank\.in|net|com)$/, ICICI = /@icici(bank\.com|\.bank\.in)$/, IDFC = /@idfcfirst(bank\.com|\.bank\.in)$/;
const RULES = [
 // Match OTP mails on the body, not the subject: a real card alert is titled "...without OTP".
 { id: 'otp', from: /./, re: /One Time Password|is your OTP|OTP is \d/i, kind: 'ignore' },
 { id: 'hdfc.card.debit', from: HDFC, dir: 'debit', re: r`Rs\.? ?(?<amt>${A}) has been debited from your HDFC Bank Credit Card ending (?<acct>\d{4}) towards (?<payee>.+?) on (?<date>\d{1,2} \w{3}, \d{4}) at (?<time>[\d:]+)` },
 { id: 'hdfc.emandate.paid', from: HDFC, dir: 'debit', re: r`Your (?<payee>.+?) bill, set up through E-mandate .*?Credit Card ending (?<acct>\d{4})\. Transaction Details: Amount: INR (?<amt>${A}) Date: (?<date>[\d/]+) Mandate ID: (?<ref>\w+)` },
 { id: 'hdfc.card.no-otp', from: HDFC, dir: 'debit', re: r`Thank you for using your HDFC Bank Card XX(?<acct>\d{4}) for Rs\.? ?(?<amt>${A}) at (?<payee>.+?) on (?<date>[\d-]+) (?<time>[\d:]+)\. Authorization code: (?<ref>\w+)` },
 { id: 'hdfc.account.nach', from: HDFC, dir: 'debit', re: r`Rs\.? ?(?<amt>${A}) has been debited from HDFC Bank Account Number X*(?<acct>\d{4}) towards (?<payee>.+?) with UMRN (?<ref>\w+) on (?<date>[\w-]+)\.` },
 { id: 'hdfc.upi.debit', from: HDFC, dir: 'debit', re: r`Rs\.? ?(?<amt>${A}) is debited from your account ending (?<acct>\d{4}) towards VPA \S+ \((?<payee>.+?)\) on (?<date>[\d-]+)\. UPI transaction reference no\.: (?<ref>\d+)` },
 { id: 'icici.card.debit', from: ICICI, dir: 'debit', re: r`Your ICICI Bank Credit Card XX(?<acct>\d{4}) has been used for a transaction of INR (?<amt>${A}) on (?<date>\w{3} \d{1,2}, \d{4}) at (?<time>[\d:]+)\. Info: (?<payee>.+?)\. The Available` },
 { id: 'icici.si.paid', from: ICICI, dir: 'debit', re: r`successfully processed your payment of INR (?<amt>${A}) towards (?<payee>.+?), with Standing Instruction (?<ref>\w+), on (?<date>[\d/]+), through your ICICI Bank Credit Card (?<acct>\d{4})` },
 { id: 'icici.si.upcoming', from: ICICI, dir: 'debit', kind: 'upcoming', re: r`Your payment of INR (?<amt>${A}) towards (?<payee>.+?) through Standing Instruction (?<ref>\w+) is due on (?<date>[\d/]+) and will be debited from your ICICI Bank Credit Card (?<acct>\d{4})` },
 { id: 'icici.fastag', from: ICICI, dir: 'debit', re: r`Transaction of ₹ ?(?<amt>${A}) ICICI Bank FASTag \d*?(?<acct>\d{4}) .*?On: (?<date>\w{3} \d{1,2}, \d{4}) At: (?<time>[\d:]+).*?Toll Plaza: (?<payee>.+?) Available balance: ₹ ?(?<bal>${A})` },
 { id: 'icici.card.payment', from: ICICI, dir: 'credit', re: r`received payment of INR (?<amt>${A}) on your ICICI Bank Credit Card account [\dX ]*?(?<acct>\d{4}) on (?<date>[\w-]+)\.` },
 { id: 'idfc.account.credit', from: IDFC, dir: 'credit', re: r`Your A/C X*(?<acct>\d{4}) has been credited with INR (?<amt>${A}) on (?<date>[\d-]+) (?<time>[\d:]+) vide \w+ payment reference (?<ref>\w+) received from (?<payee>.+?)\. New balance is INR (?<bal>${A})\.` },
 { id: 'idfc.beneficiary', from: IDFC, dir: 'debit', re: r`Your beneficiary (?<payee>.+?) has received ₹ ?(?<amt>${A}) on (?<date>[\d-]+) transferred via \w+ UTR (?<ref>\w+)\.` },
];
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const iso = (y, m, d) => `${String(y).length === 2 ? '20' + y : y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
export function date(s) { let m;
  if ((m = s.match(/(\d{1,2})[ -]([A-Za-z]{3}),?[ -](\d{4})/))) return iso(m[3], MON[m[2].toLowerCase()], m[1]);
  if ((m = s.match(/([A-Za-z]{3}) (\d{1,2}), ?(\d{4})/))) return iso(m[3], MON[m[1].toLowerCase()], m[2]);
  if ((m = s.match(/(\d{2})[/-](\d{2})[/-](\d{2,4})/))) return iso(m[3], m[2], m[1]); // Indian banks write day first
  return null; }
export const money = s => Number(s.replace(/,/g, '')).toFixed(2);
// Gmail's plain text keeps table pipes, bold stars and links; flatten them before matching.
export const flat = t => t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*/g, '').replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
export function parse({ from, subject, text }) {
  const body = flat(text);
  for (const R of RULES) { if (!R.from.test(from)) continue;
    const m = body.match(R.re); if (!m) continue; const g = m.groups;
    if (R.kind === 'ignore') return { rule: R.id, kind: 'ignore' };
    return { rule: R.id, kind: R.kind || 'transaction', direction: R.dir, amount: money(g.amt), account: g.acct ?? null, date: date(g.date), payee: g.payee?.trim(), ref: g.ref, balance: g.bal && money(g.bal) }; }
  return null; }

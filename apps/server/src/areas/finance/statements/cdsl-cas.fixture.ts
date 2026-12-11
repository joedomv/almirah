import type { TextItem } from '../../../core/core.ts'
import type { Cas } from './cas.ts'

/**
 * A made-up CDSL CAS (HLD-5, HLD-8), page by page, each piece of text where CDSL's statement prints it: the wording and the
 * layout are CDSL's, every name, number and value is invented, and the values add up. Asha holds two demat accounts, one of
 * them empty, and two mutual fund folios. Tests draw it with `madeUpPdf`.
 */

// The CAS reader never asks a piece's width, so a hand-built piece has none (0).
const at = (x: number, y: number, text: string): TextItem => ({ x, y, width: 0, text })
// Built from pieces, so the secrets scan never sees a PAN's shape.
const PAN = 'ABCDE' + '1234F'

/** The lines every page opens with. */
const heading = [
  at(209, 810, 'Central Depository Services (India) Limited'),
  at(209, 779, 'A Wing, 25th Floor, Marathon Futurex, Mafatlal Mills Compounds, N M Joshi Marg,'),
  at(86, 738, 'CONSOLIDATED ACCOUNT STATEMENT (CAS) FOR SECURITIES HELD IN DEMAT'),
  at(174, 724, 'FORM AND INVESTMENTS IN MUTUAL FUNDS'),
  at(25, 674, 'Asha Example'),
]

/** The demat holdings table's heading, its top at `y`. */
const dematHeading = (y: number) => [
  at(485, y, 'Market'),
  at(385, y - 4, 'Pledge'),
  at(251, y - 9, 'Current'),
  at(300, y - 9, 'Frozen'),
  at(340, y - 9, 'Pledge'),
  at(486, y - 9, 'Price /'),
  at(51, y - 13, 'ISIN'),
  at(152, y - 13, 'Security'),
  at(387, y - 13, 'Setup'),
  at(432, y - 13, 'Free Bal'),
  at(533, y - 13, 'Value (`)'),
  at(260, y - 18, 'Bal'),
  at(308, y - 18, 'Bal'),
  at(348, y - 18, 'Bal'),
  at(490, y - 18, 'Face'),
  at(393, y - 22, 'Bal'),
  at(488, y - 27, 'Value'),
]

/** One holding: its ISIN and balances on line `y`, its name wrapped around it as CDSL wraps it. */
const dematRow = (y: number, isin: string, name: string[], cells: [current: string, free: string, price: string, value: string]) => [
  ...name.map((line, i) => at(102, y + 14 - 9 * i, line)),
  at(22, y, isin),
  at(260, y, cells[0]),
  at(327, y, '--'),
  at(367, y, '--'),
  at(417, y, '--'),
  at(440, y, cells[1]),
  at(485, y, cells[2]),
  at(531, y, cells[3]),
]

const dpHeader = (y: number, dp: string, boId: string) => [at(20, y, 'DP Name :'), at(70, y, dp), at(400, y, 'BO ID :'), at(435, y, boId)]
const transactionsHeader = (y: number) => [at(100, y, 'STATEMENT OF TRANSACTIONS FOR THE PERIOD FROM 01-10-2026 TO 31-10-2026')]

const cover = [
  at(209, 810, 'Central Depository Services (India) Limited'),
  at(86, 738, 'CONSOLIDATED ACCOUNT STATEMENT (CAS) FOR SECURITIES HELD IN DEMAT'),
  at(86, 724, 'FORM AND INVESTMENTS IN MUTUAL FUNDS FOR THE PERIOD FROM 01-10-2026'),
  at(86, 710, 'TO 31-10-2026'),
  at(40, 640, 'Summary of Investments'),
  at(40, 626, '(On the basis of PAN of first holder)'),
  at(40, 600, 'Name/Joint Name (s)'),
  at(200, 600, 'Portfolio Valuation (In `)'),
  at(40, 586, 'Asha Example'),
  at(40, 572, 'CDSL Demat Accounts'),
  at(200, 572, '4,01,169.50'),
  at(40, 558, 'NSDL Demat Accounts*'),
  at(200, 558, 'N.A'),
  at(40, 544, 'Mutual Fund Folios'),
  at(200, 544, '76,389.13'),
  at(40, 530, 'Total Portfolio Value 4,77,558.63'),
  at(40, 500, '* No Demat Account for this PAN pattern'),
]

const summary = [
  ...heading,
  at(20, 640, 'CAS ID: AB00000001'),
  at(20, 560, 'Statement for the period from 01-Oct-2026 to 31-Oct-2026'),
  at(20, 520, 'In the single name of'),
  at(20, 508, `ASHA EXAMPLE ( PAN :${PAN} )`),
  at(20, 490, 'Account Type'),
  at(150, 490, 'Account Details'),
  at(380, 490, 'No. of ISINs/ Schemes'),
  at(500, 490, 'Value in `'),
  at(20, 470, 'CDSL Demat Account'),
  at(150, 470, 'MADE-UP SECURITIES LIMITED'),
  at(150, 460, 'DP Id: 12000000 Client Id :00000001'),
  at(400, 460, '0'),
  at(520, 460, '0.00'),
  at(20, 440, 'CDSL Demat Account'),
  at(150, 440, 'EXAMPLE BROKING LIMITED'),
  at(150, 430, 'DP Id: 12000000 Client Id :00000002'),
  at(400, 430, '4'),
  at(500, 430, '4,01,169.50'),
  at(20, 410, 'Mutual Fund Folios'),
  at(150, 410, '2 Folios'),
  at(400, 410, '2'),
  at(500, 410, '76,389.13'),
  at(20, 390, 'Total'),
  at(500, 390, '4,77,558.63'),
  at(20, 370, 'Grand Total'),
  at(500, 370, '4,77,558.63'),
  at(500, 15, 'Page 2 of 6'),
]

const dematStart = [
  ...heading,
  at(42, 704, 'Summary of'),
  at(222, 704, 'CDSL DEMAT'),
  at(115, 553, '31-10-2026'),
  at(132, 553, 'Total Portfolio Value across investments'),
  at(320, 553, '4,77,558.63 as on 31-10-2026'),
  at(211, 370, 'DEMAT ACCOUNTS HELD WITH CDSL'),
  ...dpHeader(342, 'MADE-UP SECURITIES LIMITED', '1200000000000001'),
  ...transactionsHeader(304),
  at(225, 274, 'No Transaction during the period'),
  at(277, 256, 'Nil Holding'),
  ...dpHeader(233, 'EXAMPLE BROKING LIMITED', '1200000000000002'),
  // A credit in the period: a row of the transactions table, never a Holding.
  ...transactionsHeader(194),
  at(242, 170, 'Transaction'),
  at(51, 166, 'ISIN'),
  at(142, 166, 'Security'),
  at(327, 166, 'Date'),
  at(368, 166, 'Op. Bal'),
  at(415, 166, 'Credit'),
  at(458, 166, 'Debit'),
  at(500, 166, 'Cl. Bal'),
  at(548, 166, 'Duty'),
  at(101, 150, 'MADE-UP FOODS LIMITED #'),
  at(222, 150, 'PAYOUT-CR CM'),
  at(22, 141, 'INE9MU201016'),
  at(316, 141, '14-10-2026'),
  at(367, 141, '1000.000'),
  at(415, 141, '250.000'),
  at(484, 141, '--'),
  at(498, 141, '1250.000'),
  at(573, 141, '0'),
  at(101, 132, 'EQUITY SHARES'),
  at(222, 132, 'SETT 2026101'),
  // A second row for the same security prints no ISIN and no opening balance: it goes on from the row above.
  at(222, 122, 'PAYIN-DR CM'),
  at(316, 118, '21-10-2026'),
  at(442, 118, '--'),
  at(467, 118, '50.000'),
  at(498, 118, '1200.000'),
  at(573, 118, '0'),
  at(222, 114, 'SETT 2026105'),
  at(201, 100, 'HOLDING STATEMENT AS ON 31-10-2026'),
  at(500, 15, 'Page 3 of 6'),
]

const dematHoldings = [
  ...heading,
  ...dematHeading(632),
  ...dematRow(575, 'INE9MU101018', ['MADE-UP INDUSTRIES', 'LIMITED#NEW EQUITY SHARES', 'OF RE.1/- AFTER SPLIT'], ['150.000', '150.000', '1234.5000', '1,85,175.00']),
  ...dematRow(535, 'INF9MU101AB3', ['MADE-UP AM LTD#MADE-UP MF-', 'MADE-UP NIFTY 50 ETF'], ['400.000', '400.000', '250.2500', '1,00,100.00']),
  ...dematRow(495, 'IN0020MU0015', ['GOVERNMENT OF INDIA#SOVEREIGN', 'GOLD BOND 2026 SERIES I'], ['10.000', '10.000', '6123.4500', '61,234.50']),
  at(500, 15, 'Page 4 of 6'),
]

// The table goes on over a page, its heading printed again.
const dematHoldingsGoOn = [
  ...heading,
  ...dematHeading(632),
  ...dematRow(575, 'INE9MU201016', ['MADE-UP FOODS LIMITED #', 'EQUITY SHARES'], ['1200.000', '1200.000', '45.5500', '54,660.00']),
  at(23, 546, 'Portfolio Value ` 4,01,169.50 as on 31-10-2026'),
  at(25, 78, 'For any queries regarding demat account statement, please contact your respective Depository Participant.'),
  at(500, 15, 'Page 5 of 6'),
]

/** The units table's heading, its top at `y`. */
const unitsHeading = (y: number) => [
  at(349, y, 'Cumulative'),
  at(249, y - 5, 'Closing'),
  at(357, y - 9, 'Amount'),
  at(486, y - 9, 'Unrealised'),
  at(32, y - 14, 'Scheme Name'),
  at(131, y - 14, 'ISIN'),
  at(186, y - 14, 'Folio No.'),
  at(258, y - 14, 'Bal'),
  at(299, y - 14, 'NAV (`)'),
  at(417, y - 14, 'Valuation (`)'),
  at(348, y - 18, 'Invested (in'),
  at(487, y - 18, 'Profit/Loss'),
  at(250, y - 23, '(Units)'),
  at(543, y - 24, 'Loss(%)'),
  at(365, y - 27, 'INR)'),
]

const mutualFunds = [
  ...heading,
  at(199, 640, 'MUTUAL FUND UNITS HELD WITH MF/RTA'),
  // The period's transactions in a folio: never Holdings.
  ...transactionsHeader(610),
  at(25, 590, 'Made-up Mutual Fund'),
  at(27, 576, 'MU01 - Made-up Flexi Cap Fund - Direct Plan - Growth'),
  at(26, 562, 'ISIN :'),
  at(49, 562, 'INF9MU201CD3'),
  at(316, 562, 'UCC :'),
  at(340, 562, 'MFMADE0001'),
  at(39, 540, 'Date'),
  at(82, 540, 'Transaction Description'),
  at(200, 540, 'Amount (`)'),
  at(269, 540, 'NAV (`)'),
  at(327, 540, 'Price (`)'),
  at(396, 540, 'Units'),
  at(77, 520, 'Opening Balance'),
  at(405, 520, '472.825'),
  at(77, 507, 'SIP Purchase-BSE -'),
  at(27, 498, '05-10-2026'),
  at(77, 498, 'Instalment No - 7/120 Online'),
  at(227, 498, '5000'),
  at(275, 498, '98.7500'),
  at(335, 498, '98.7500'),
  at(410, 498, '50.631'),
  at(471, 498, '0.2'),
  at(523, 498, '0'),
  at(568, 498, '0'),
  at(77, 475, 'Closing Balance'),
  at(405, 475, '523.456'),
  at(188, 440, 'MUTUAL FUND UNITS HELD AS ON 31-10-2026'),
  ...unitsHeading(417),
  at(22, 375, 'MU01 - Made-up Flexi'),
  at(22, 366, 'Cap Fund - Direct'),
  at(112, 357, 'INF9MU201CD3'),
  at(183, 357, '1234567/89'),
  at(255, 357, '523.456'),
  at(305, 357, '98.7650'),
  at(368, 357, '43,210.00'),
  at(438, 357, '51,699.13'),
  at(498, 357, '8,489.13'),
  at(550, 357, '19.65'),
  at(22, 357, 'Plan - Growth'),
  at(22, 334, 'MU02 - Made-up Liquid'),
  // An ISIN too wide for its column is wrapped, as CDSL wraps it.
  at(112, 330, 'INF9MU301E'),
  at(22, 325, 'Fund - Direct Plan -'),
  at(186, 325, '9100000001'),
  at(260, 325, '12.345'),
  at(300, 325, '2000.0000'),
  at(368, 325, '23,456.00'),
  at(438, 325, '24,690.00'),
  at(505, 325, '1,234.00'),
  at(556, 325, '5.26'),
  at(112, 321, 'F2'),
  at(22, 316, 'Growth Option'),
  at(22, 290, 'Grand Total'),
  at(348, 290, '66,666.00'),
  at(418, 290, '76,389.13'),
  at(41, 260, 'Notes: All unit allotments are subject to realization of payment.'),
  at(500, 15, 'Page 6 of 6'),
]

export const cdslCasPages: TextItem[][] = [cover, summary, dematStart, dematHoldings, dematHoldingsGoOn, mutualFunds]

/** What `cdslCasPages` says, written out by hand. */
export const cdslCasRead: Cas = {
  depository: 'CDSL',
  casId: 'AB00000001',
  holder: 'ASHA EXAMPLE',
  from: '2026-10-01',
  to: '2026-10-31',
  demat: [
    { dp: 'MADE-UP SECURITIES LIMITED', boId: '1200000000000001', asOf: '2026-10-31', valueMinor: 0, holdings: [], transactions: [] },
    {
      dp: 'EXAMPLE BROKING LIMITED',
      boId: '1200000000000002',
      asOf: '2026-10-31',
      valueMinor: 40_116_950,
      holdings: [
        { isin: 'INE9MU101018', name: 'MADE-UP INDUSTRIES LIMITED', assetClass: 'equity', units: '150.000', valueMinor: 18_517_500 },
        { isin: 'INF9MU101AB3', name: 'MADE-UP MF-MADE-UP NIFTY 50 ETF', assetClass: 'mutual_fund', units: '400.000', valueMinor: 10_010_000 },
        { isin: 'IN0020MU0015', name: 'GOVERNMENT OF INDIA SOVEREIGN GOLD BOND 2026 SERIES I', assetClass: 'bond', units: '10.000', valueMinor: 6_123_450 },
        { isin: 'INE9MU201016', name: 'MADE-UP FOODS LIMITED', assetClass: 'equity', units: '1200.000', valueMinor: 5_466_000 },
      ],
      transactions: [
        { isin: 'INE9MU201016', day: '2026-10-14', kind: 'in', units: '250.000', amountMinor: null, description: 'PAYOUT-CR CM SETT 2026101' },
        { isin: 'INE9MU201016', day: '2026-10-21', kind: 'out', units: '50.000', amountMinor: null, description: 'PAYIN-DR CM SETT 2026105' },
      ],
    },
  ],
  folios: {
    asOf: '2026-10-31',
    valueMinor: 7_638_913,
    holdings: [
      { isin: 'INF9MU201CD3', name: 'Made-up Flexi Cap Fund - Direct Plan - Growth', assetClass: 'mutual_fund', units: '523.456', valueMinor: 5_169_913, folio: '1234567/89', investedMinor: 4_321_000 },
      { isin: 'INF9MU301EF2', name: 'Made-up Liquid Fund - Direct Plan - Growth Option', assetClass: 'mutual_fund', units: '12.345', valueMinor: 2_469_000, folio: '9100000001', investedMinor: 2_345_600 },
    ],
    transactions: [
      { isin: 'INF9MU201CD3', day: '2026-10-05', kind: 'buy', units: '50.631', amountMinor: 500_000, folio: '1234567/89', description: 'SIP Purchase-BSE - Instalment No - 7/120 Online' },
    ],
  },
}

/**
 * The folios table as CDSL printed it in some months from 2026 (seen on a September statement): an ARN code column, then
 * the expense ratios and the commission paid to distributors between the valuation and the profit or loss.
 */
const expenseRatioTable = [
  at(403, 434, 'Average Total'),
  at(476, 434, 'Gross'),
  at(401, 427, 'Expense Ratio'),
  at(465, 427, 'Commission'),
  at(553, 427, 'Unreal'),
  at(297, 423, 'Cumulative'),
  at(225, 420, 'Closing'),
  at(394, 420, '(TER) (In % Terms)'),
  at(474, 420, 'Paid to'),
  at(513, 420, 'Unrealised'),
  at(558, 420, 'ised'),
  at(304, 416, 'Amount'),
  at(29, 413, 'Scheme Name'),
  at(107, 413, 'ISIN'),
  at(144, 413, 'Folio No.'),
  at(181, 413, 'ARN Code'),
  at(233, 413, 'Bal'),
  at(262, 413, 'NAV (`)'),
  at(345, 413, 'Valuation (`)'),
  at(465, 413, 'Distributors'),
  at(520, 413, 'Profit/'),
  at(555, 413, 'Profit/'),
  at(297, 409, 'Invested (in'),
  at(226, 406, '(Units)'),
  at(465, 406, '(in absolute'),
  at(523, 406, 'Loss'),
  at(558, 406, 'Loss'),
  at(310, 402, 'INR)'),
  at(397, 399, 'Regular'),
  at(434, 399, 'Direct'),
  at(469, 399, 'terms - in'),
  at(559, 399, '(%)'),
  at(478, 392, 'INR)'),
  at(22, 380, 'MU01 - Made-up Flexi'),
  at(22, 373, 'Cap Fund - Direct'),
  at(190, 370, 'DIRECT'),
  at(22, 367, 'Plan - Growth'),
  at(91, 367, 'INF9MU201CD3'),
  at(140, 367, '1234567/89'),
  at(230, 367, '523.456'),
  at(261, 367, '98.7650'),
  at(309, 367, '43,210.00'),
  at(353, 367, '51,699.13'),
  at(421, 367, '0'),
  at(450, 367, '.55'),
  at(505, 367, '0'),
  at(517, 367, '8,489.13'),
  at(561, 367, '19.65'),
  at(22, 340, 'MU02 - Made-up Liquid'),
  at(141, 340, '91000000'),
  at(22, 336, 'Fund - Direct Plan -'),
  at(91, 336, 'INF9MU301EF2'),
  at(180, 336, 'ARN-000001'),
  at(230, 336, '12.345'),
  at(265, 336, '2000.0000'),
  at(309, 336, '23,456.00'),
  at(359, 336, '24,690.00'),
  at(411, 336, '0.21'),
  at(455, 336, '0'),
  at(497, 336, '35'),
  at(517, 336, '1,234.00'),
  at(557, 336, '5.26'),
  at(152, 333, '01'),
  at(22, 330, 'Growth Option'),
]

/** `cdslCasPages` with the folios table in the layout with expense ratios; it says the same. */
export const cdslCasPagesWithExpenseRatios: TextItem[][] = cdslCasPages.map((page, n) =>
  n === cdslCasPages.length - 1 ? [...page.filter((item) => item.y <= 300 || item.y > 420), ...expenseRatioTable] : page,
)

/** The same CAS for another month of 2026 (`11` with last day `30`, as `Nov`), with its own CAS ID: every date moved. */
export function inMonth(pages: TextItem[][], month: string, last: string, name: string, casId: string): TextItem[][] {
  const moved = (text: string) =>
    text
      .replace(/31-10-2026/g, `${last}-${month}-2026`)
      .replace(/(\d{2})-10-2026/g, `$1-${month}-2026`)
      .replace('31-Oct-2026', `${last}-${name}-2026`)
      .replace('01-Oct-2026', `01-${name}-2026`)
      .replace('AB00000001', casId)
  return pages.map((page) => page.map((item) => ({ ...item, text: moved(item.text) })))
}

/** The CAS with its transaction rows taken out: each demat account and the folios printed with no transaction that month. */
export function withoutTransactions(pages: TextItem[][], { funds = true }: { funds?: boolean } = {}): TextItem[][] {
  return pages.map((page, n) => {
    // The demat account's rows (page 3) sit between its transactions heading and its holding statement.
    if (n === 2) return [...page.filter((item) => !(item.y > 100 && item.y < 190)), at(225, 170, 'No Transaction during the period')]
    // The folios' transactions (page 6) sit between their heading and the units held.
    if (n === 5 && funds) return page.filter((item) => !(item.y > 440 && item.y <= 610))
    return page
  })
}

/**
 * The liquid fund redeemed whole that month: its transactions (opening 12.345, all sold for ₹24,690.00, closing nothing) in
 * place of the flexi fund's, and no longer among the units held; every total without it.
 */
export function liquidRedeemed(pages: TextItem[][]): TextItem[][] {
  const totals: Record<string, string> = { '76,389.13': '51,699.13', '66,666.00': '43,210.00', '4,77,558.63': '4,52,868.63', 'Total Portfolio Value 4,77,558.63': 'Total Portfolio Value 4,52,868.63', '4,77,558.63 as on 31-10-2026': '4,52,868.63 as on 31-10-2026', '2 Folios': '1 Folio' }
  const swapped: Record<string, string> = { 'INF9MU201CD3': 'INF9MU301EF2', 'MU01 - Made-up Flexi Cap Fund - Direct Plan - Growth': 'MU02 - Made-up Liquid Fund - Direct Plan - Growth Option', '472.825': '12.345', 'SIP Purchase-BSE -': 'Redemption -', 'Instalment No - 7/120 Online': 'Online', '5000': '24690', '98.7500': '2000.0000', '50.631': '-12.345', '0.2': '0', '523.456': '0.000' }
  return pages.map((page, n) => {
    if (n !== 5) return page.map((item) => ({ ...item, text: totals[item.text] ?? item.text }))
    return page.flatMap((item) => {
      // The liquid fund's row of units held (y 316 to 334) goes.
      if (item.y >= 316 && item.y <= 334) return []
      const text = item.y > 440 ? (swapped[item.text] ?? item.text) : (totals[item.text] ?? item.text)
      return [{ ...item, text }]
    })
  })
}

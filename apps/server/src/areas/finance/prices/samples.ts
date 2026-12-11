// Made-up market files, laid out as each feed's real file was on 2026-12-11 (headers, separators, line endings, the
// lines between the rows). The ISINs are the CAS fixture's made-up ones (`MU`); every name, code and price is made up.
// Each holds rows a reader must skip and count, as the real files do.

const crlf = (lines: string[]) => lines.join('\r\n') + '\r\n'

/** AMFI's NAVAll.txt: category and fund-house lines between the rows, CRLF, `N.A.` where a scheme has no NAV. */
export const amfiLatest = crlf([
  'Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date',
  ' ',
  'Open Ended Schemes(Equity Scheme - Flexi Cap Fund)',
  ' ',
  'Made-up Mutual Fund',
  ' ',
  '990001;INF9MU201CD3;-;Made-up Flexi Cap Fund;Direct Plan;Growth Option;101.2345;09-Dec-2026',
  '990002;INF9MU301EF2;-;Made-up Liquid Fund;Direct Plan;Growth Option;2010.5000;09-Dec-2026',
  '990003;INF9MU999AA1;INF9MU999AB9;Made-up Other Fund;Regular Plan;IDCW Option;12.3400;09-Dec-2026',
  '990004;-;-;Made-up Closed Fund;Direct Plan;Growth Option;N.A.;09-Dec-2026',
  '990005;INF9MU401GH1;-;Made-up Broken Row;Direct Plan;Growth',
  ' ',
])

/** AMFI's NAV history report for one day: other columns in another order, blank lines between groups. */
export const amfiDay = crlf([
  'Scheme Code;Scheme Name;Plan;Option;ISIN Div Payout/ISIN Growth;ISIN Div Reinvestment;Net Asset Value;Date',
  '',
  'Open Ended Schemes ( Equity Scheme - Flexi Cap Fund )',
  '',
  '',
  'Made-up Mutual Fund',
  '',
  '990001;Made-up Flexi Cap Fund;Direct Plan;GROWTH;INF9MU201CD3;;98.7600;01-Jun-2026',
  '990002;Made-up Liquid Fund;Direct Plan;GROWTH;INF9MU301EF2;;1990.2500;01-Jun-2026',
  '990006;Made-up Garbled Fund;Direct Plan;GROWTH;INF9MU501JK7;;12,34;01-Jun-2026',
])

const udiffHeader =
  'TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,FininstrmActlXpryDt,StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,TtlTrfVal,TtlNbOfTxsExctd,SsnId,NewBrdLotQty,Rmks,Rsvd1,Rsvd2,Rsvd3,Rsvd4'

/** NSE's UDiFF bhavcopy (inside its zip): one row per ISIN and series, the close in ClsPric. LF, as the real one. */
export const nseDay = [
  udiffHeader,
  '2026-12-09,2026-12-09,CM,NSE,STK,90001,INE9MU101018,MADEUPIND,EQ,,,,,MADE-UP INDUSTRIES LIMITED,1230.00,1240.00,1225.00,1234.50,1234.00,1229.00,,1234.50,,,1200,1481400.00,310,F1,1,,,,,',
  '2026-12-09,2026-12-09,CM,NSE,STK,90002,INE9MU201016,MADEUPFOOD,BE,,,,,MADE-UP FOODS LIMITED,45.00,46.10,44.90,45.65,45.60,45.20,,45.65,,,800,36520.00,40,F1,1,,,,,',
  '2026-12-09,2026-12-09,CM,NSE,STK,90002,INE9MU201016,MADEUPFOOD,EQ,,,,,MADE-UP FOODS LIMITED,45.10,46.00,45.00,45.60,45.55,45.20,,45.60,,,9000,410400.00,600,F1,1,,,,,',
  '2026-12-09,2026-12-09,CM,NSE,STK,90003,INF9MU101AB3,MADEUPNIFTY,EQ,,,,,MADE-UP NIFTY 50 ETF,25.00,25.20,24.90,25.11,25.10,25.05,,25.11,,,50000,1255500.00,900,F1,1,,,,,',
  '2026-12-09,2026-12-09,CM,NSE,STK,90004,IN0020MU0015,SGBMADEUP,GB,,,,,2.5%GOLDBONDS2026SR-I,12800.00,12850.00,12790.00,12811.39,12810.00,12808.33,,12811.39,,,138,1768277.96,38,F1,1,,,,,',
  '2026-12-09,2026-12-09,CM,NSE,STK,90005,INE9MU301014,MADEUPBAD,EQ,,,,,MADE-UP BROKEN LIMITED,1.00,1.00,1.00,-,1.00,1.00,,1.00,,,1,1.00,1,F1,1,,,,,',
  '2026-12-09,2026-12-09,CM,NSE,STK,90006,INE9MU401012',
].join('\n') + '\n'

/** BSE's UDiFF bhavcopy: the same columns, CRLF, plain CSV. */
export const bseDay = crlf([
  udiffHeader,
  '2026-12-09,2026-12-09,CM,BSE,STK,590001,INE9MU101018,MADEUPIND,A,,,,,MADE-UP INDUSTRIES LTD.,1231.00,1239.00,1226.00,1234.40,1234.00,1229.10,,1234.40,,,300,370320.00,90,F1,1,,,,,',
  '2026-12-09,2026-12-09,CM,BSE,STK,590007,INE9MU601010,MADEUPBSE,B,,,,,MADE-UP BSE ONLY LTD.,10.00,10.50,9.90,10.25,10.20,10.00,,10.25,,,100,1025.00,5,F1,1,,,,,',
])

/** What BSE answers for a day with no file: a web page, with status 200. */
export const bseNoFile = '<!DOCTYPE html><html><head><title>Made-up page</title></head><body>Not found</body></html>'

/** NPS Trust's daily NAV "excel" file: really tab-separated text, LF. */
export const npsLatest = [
  'ID\tDATE OF NAV\tPFM NAME\tSCHEME ID\tSCHEME NAME\tNAV VALUE',
  '1\t2026-12-09\tMade-up Pension Fund Pvt. Ltd.\tSM990001\tMADE-UP PENSION FUND SCHEME E - TIER I\t59.1477',
  '2\t2026-12-09\tMade-up Pension Fund Pvt. Ltd.\tSM990002\tMADE-UP PENSION FUND SCHEME G - TIER I\t31.0042',
  '3\t2026-12-09\tMade-up Pension Fund Pvt. Ltd.\tSM990003\tMADE-UP PENSION FUND SCHEME C - TIER I\t',
].join('\n') + '\n'

/**
 * Tiingo's end-of-day prices for one ticker, as its documentation shows them. Unverified against a real reply: the
 * Almirah has no Tiingo key of its own (each self-hoster brings theirs).
 */
export const tiingoPrices = JSON.stringify([
  { date: '2026-12-07T00:00:00.000Z', close: 190.12, high: 191.0, low: 188.5, open: 189.0, volume: 1000, adjClose: 190.12, adjHigh: 191.0, adjLow: 188.5, adjOpen: 189.0, adjVolume: 1000, divCash: 0.0, splitFactor: 1.0 },
  { date: '2026-12-08T00:00:00.000Z', close: 191.5, high: 192.0, low: 189.5, open: 190.2, volume: 1100, adjClose: 191.5, adjHigh: 192.0, adjLow: 189.5, adjOpen: 190.2, adjVolume: 1100, divCash: 0.0, splitFactor: 1.0 },
  { date: 'made-up', close: 1, high: 1, low: 1, open: 1, volume: 1, adjClose: 1, adjHigh: 1, adjLow: 1, adjOpen: 1, adjVolume: 1, divCash: 0.0, splitFactor: 1.0 },
])

/** RBI's reference rate archive: an ASP.NET page whose form is posted back with its hidden fields. */
export const rbiForm = [
  '<form method="post" action="./ReferenceRateArchive.aspx" id="frmReferenceRateArchive">',
  '<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="made-up-view-state" />',
  '<input type="hidden" name="__VIEWSTATEGENERATOR" id="__VIEWSTATEGENERATOR" value="MADEUP01" />',
  '<input type="hidden" name="__EVENTVALIDATION" id="__EVENTVALIDATION" value="made-up-validation" />',
  '<input id="chkUSD" type="checkbox" name="chkUSD" onclick="return onCheckBoxClick(this);" />',
  '<input name="txtFromDate" type="text" id="txtFromDate" class="date-input" placeholder="DD/MM/YYYY" readonly="" />',
  '</form>',
].join('\r\n')

/** The page RBI answers the post with: the rates on one line of table cells, newest first. */
export const rbiRates = [
  '<table width="100%" border="0" align="center" cellpadding="0" cellspacing="0" class="tablebg">',
  '                        <tr><td class="tableheader" height="20" align="left"><b>Date</b></td><td class="tableheader" height="20" align="right"> <b>USD (INR / 1 USD) </b></td></tr><tr><td height="20" >09/12/2026</td><td height="20" align="right">88.1234</td></tr><tr><td height="20" >08/12/2026</td><td height="20" align="right">88.0500</td></tr><tr><td height="20" >07/12/2026</td><td height="20" align="right">made-up</td></tr><tr><td height="20" >04/12/2026</td><td height="20" align="right">87.9001</td></tr>',
  '</table>',
].join('\r\n')

/** FBIL's reference rates for a range: every pair, by day, the rate a JSON number. */
export const fbilRates = JSON.stringify([
  { processRunDate: '2026-12-04 00:00:00', subProdName: 'INR / 1 USD', displayTime: '2026-12-04 13:00:00', rate: 87.9001, comments: '' },
  { processRunDate: '2026-12-04 00:00:00', subProdName: 'INR / 1 GBP', displayTime: '2026-12-04 13:00:00', rate: 111.2222, comments: '' },
  { processRunDate: '2026-12-03 00:00:00', subProdName: 'INR / 1 USD', displayTime: '2026-12-03 13:00:00', rate: 87.8, comments: '' },
  { processRunDate: 'made-up', subProdName: 'INR / 1 USD', displayTime: 'made-up', rate: 1, comments: '' },
])

/** The ECB's reference rates of the last 90 days: euro rates, so INR per USD is INR's over USD's. */
export const ecbRates = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">',
  '\t<gesmes:subject>Reference rates</gesmes:subject>',
  '\t<gesmes:Sender>',
  '\t\t<gesmes:name>European Central Bank</gesmes:name>',
  '\t</gesmes:Sender>',
  '\t<Cube>',
  "\t\t<Cube time='2026-12-09'>",
  "\t\t\t<Cube currency='USD' rate='1.1000'/>",
  "\t\t\t<Cube currency='JPY' rate='170.00'/>",
  "\t\t\t<Cube currency='INR' rate='96.8000'/>",
  '\t\t</Cube>',
  "\t\t<Cube time='2026-12-08'>",
  "\t\t\t<Cube currency='USD' rate='1.0000'/>",
  "\t\t\t<Cube currency='INR' rate='88.0000'/>",
  '\t\t</Cube>',
  "\t\t<Cube time='2026-12-05'>",
  "\t\t\t<Cube currency='USD' rate='1.2'/>",
  '\t\t</Cube>',
  '\t</Cube>',
  '</gesmes:Envelope>',
].join('\n')

// What the rules of one bank share: its sender addresses, and the layout its alerts arrive in.

/** The banks' alerts come from their .bank.in domains; the older domains stay for older mail. */
export const HDFC = /@hdfcbank\.(bank\.in|net|com)$/
export const ICICI = /@icici(\.bank\.in|bank\.com)$/
export const IDFC = /@idfcfirst(\.bank\.in|bank\.com)$/

/** Gmail's plain text of an HDFC alert: the message sits in a table, between a logo link and a footer. */
export const inHdfcLayout = (message: string) =>
  ` HDFC BANK\n\n| |\n| [](https://example.invalid/t/abc%2Fdef) |\n\n| |\n| |\n| ${message} |\n| |\n| For more details on Service charges and Fees, [* click here.*](https://example.invalid/t/xyz) |\n| © HDFC Bank |`

/** The flattened start and end of that layout, around a pattern for the message. */
export const hdfcLayout = (message: string) =>
  new RegExp(String.raw`^(?:HDFC BANK )?${message}(?: For more details on Service charges and Fees, click here\. © HDFC Bank)?$`)

/** What HDFC writes under a card alert, as Gmail gives it; the card's last four digits are made up. */
export const hdfcCardHelp = (card: string) =>
  ` *Important Note:* If you did not authorise this transaction, please act immediately. *What You Can Do:* 1. *Report Unauthorised Transaction** Call HDFC Bank Helpline at *1800 258 6161** Submit the Online Dispute Form: *Click Here[](https://example.invalid/dispute)** *3. Block Your Credit Card:* *Via SMS* * From your registered mobile number, type *BLOCK CC ${card}** Send it to *7308080808* *Need Help?* Call us at *1800 1600* or *1800 2600* (Toll-free, across India) |\n\nThank you for banking with us.`

/** That help text, flattened: bounded, as its wording is not what the rule reads. */
export const HDFC_CARD_HELP = String.raw` Important Note: If you did not authorise this transaction, please act immediately\. [^©]{0,600}? Thank you for banking with us\.`

/** Gmail's plain text of an ICICI credit card standing instruction notice: the message, then the sign-off, in a table. */
export const inIciciNoticeLayout = (message: string) => `| |\n\n| |\n| ${message} |\n| |\n| Sincerely, Team ICICI Bank |`

/** IDFC's greeting, flattened: the account holder's name in capitals, or none ("Dear ,"); never a sentence, so a mail that copies an alert under its own greeting is not read. */
export const IDFC_GREETING = String.raw`^Dear (?:[A-Z][A-Z.' ]{0,60}[A-Z.])?, Greetings from IDFC FIRST Bank\. `

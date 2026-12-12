# Almirah in plain words

This page explains what Almirah is and how it works for a family, with no technical background needed. Almirah is built in parts, and this page describes the first one, money. Finance v1 is implemented and in final review.

## What it is

Almirah is a private app where a family keeps the important parts of its life in one place, and can ask questions about them. An almirah is the cupboard where a household keeps what matters, and the app is meant to be that.

It is built one part at a time. Each part is called an **Area**:

- **Money** comes first. It keeps track of what the family spends, what bills are due, and what the family owns and owes, and it fills itself in from the emails banks already send. The rest of this page is about this Area.
- **Health** comes next: lab reports, medical history, medicines, and how results change over time, for each person in the family.
- **Home** may follow: sensors and devices around the house.

Every Area uses the same people, the same privacy rules and the same app, so adding one does not change how the others work.

It runs on a small computer at home, not on a company's servers. The family owns the data.

## What the first version does: money

- **Spending.** Every card swipe, UPI payment and bank transfer shows up without anyone typing it in, sorted into categories such as groceries, fuel and eating out.
- **Bills.** Rent, electricity, insurance, loan payments and subscriptions are listed with their due dates. You get a reminder when one is due or late.
- **What we own and owe.** Bank balances, mutual funds, shares, provident fund, loans and credit card dues add up to one figure, with a chart of how it has changed.
- **Investments.** Each fund and share, what it is worth today, and how it has done.
- **Questions.** You can ask in plain words, for example "why is the credit card bill so high this month?" or "which bills are due this week?", and get an answer that shows which records it used.

## How it gets the information

- **Bank emails.** From January 2027, Indian banks must email an alert for every transaction. Almirah reads those alerts from your Gmail. What it reads in a connected inbox:
  - **Mail from approved senders.** It opens in full only emails from the banks and billers the family has approved (the Tracked senders), and puts a label on each email it has read, so you can see exactly what it touched.
  - **Anything you label `Almirah/Include`.** If you put that label on an email yourself, Almirah opens it in full and reads it, as long as Gmail confirms who sent it.
  - **Mail whose sender Gmail cannot confirm** is opened only to check it is not a one-time password, and nothing of it is kept but who it claims to be from, its subject and its date; you are told about it.
  - **The sender and subject of other new mail, to suggest senders.** For an adult with a full sign-in, once a day it looks at who sent each new email and its subject line, never the email itself, to suggest banks and billers you may want to approve. You can turn this off for your inbox in Manage. It never runs on the inbox of a child or a parent with a limited sign-in.
- **Statements.** Monthly bank, card and investment statements arrive by email as PDFs. Almirah opens them and uses them to confirm what the alerts said.
- **Files you upload.** Anything that doesn't come by email can be uploaded.
- **Things you enter.** A few items have no email or statement, such as gold or property. You enter their value yourself.

When Almirah isn't sure about something, it doesn't guess. It asks.

## What the app looks like

The app works on the iPhone and in a web browser. It has four sections:

- **Home:** one card for each Area. In the first version that is the money card: the family's net worth, spending this month and bills due. A health card will sit beside it later. You can switch between the whole family (the Almirah chip) and one person.
- **Ask:** type a question. In the first version it answers about money, and later about health too.
- **Notifications:** things that need you, such as a bill that is overdue, or a question like "you paid someone ₹420, what was it for?"
- **Manage:** people, accounts, connections and settings.

## What is yours and what is shared

- **Every account belongs to someone:** to you, to your spouse, to a child, or to the family jointly.
- **By default, both adults see everything.** That is the point of a family app.
- **You can mark any account of yours Private.** Then only you, and your Guardian if you have one, see it. It disappears from your spouse's screens and totals, and from the answers they get when they ask questions.
- **A Guardian sees everything of the person they look after, Private included.** A child, or a parent with a limited sign-in, can have a Guardian: an adult in the family with a full sign-in. Marking an account Private does not hide it from that person's Guardian.
- **Joint accounts can't be Private.**
- **One honest limit:** Private hides things from other family members inside the app. It does not hide them from whoever looks after the home computer, because the data is stored there.

## Who can use it

- **Adults in the family** each have their own sign-in and see everything that isn't Private, and everything of the people they are Guardian to.
- **A child or a parent with a sign-in** sees only their own accounts.
- **Children without a sign-in** can still have accounts tracked for them, such as a PPF account. Their parents look after those.

## What it asks of you

Once, at the start:

1. Install the app and sign in.
2. Connect your Gmail, so it can read your bank emails.
3. Confirm the list of accounts it found, and mark any you want Private.
4. Enter the passwords for your statement PDFs, when it asks.

After that, now and then:

- Answer a question about a payment it couldn't categorise.
- Confirm a bill it has spotted.
- Fix a category it got wrong. It remembers the correction.

## How it keeps the data safe

- **The data lives at home,** on the family's own computer.
- **Backups are locked** with a password before they leave the house, so the place they are stored cannot read them.
- **The AI sees very little.** When you ask a question, the AI is sent the question and the figures needed to answer it. It is never sent account numbers, card numbers, your PAN, your emails or your documents. You can turn the AI off for yourself.
- **Almirah only reads.** It cannot move money, pay a bill or change anything at a bank.

## What the first version does not do

- Health. It is the next Area, and it will get its own design.
- Planning: retirement goals, "can we afford this?", comparing funds.
- Tax reports.
- Reading SMS messages.
- Alerting you the moment a payment happens. Bill reminders do reach the phone. Other notices wait until you open the app.

## Words you will see in the app

| Word | Meaning |
|---|---|
| Almirah | The family's shared space in the app |
| Member | Someone with a sign-in |
| Dependent | Someone tracked without a sign-in, such as a child |
| Guardian | The adult responsible for a Dependent or for someone with a limited sign-in, who sees everything of theirs, Private included |
| Owner | Who an account belongs to: a person, or the family jointly |
| Private | Visible only to its Owner, and to the Owner's Guardian if they have one |
| Account | Anything with a balance: a bank account, a card, a loan, an investment |
| Transaction | One movement of money in an Account |
| Transfer | Money moved between the family's own Accounts, which is not spending |
| Bill | A payment expected again and again |
| Review | The list of things Almirah wants you to decide |

The full list is in [`GLOSSARY.md`](../GLOSSARY.md).

## Where to read more

The [specs](spec/README.md) describe each part in detail, starting with a short summary of each.

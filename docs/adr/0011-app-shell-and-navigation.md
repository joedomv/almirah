---
status: accepted
---

# The app shell: navigation by function, Areas reached from Home

The first home-screen prototype was a Finance dashboard and would have needed a redesign when Health arrived. A bottom bar with one tab per Area also grows with every Area. So the shell is organised by what a Member does, and it knows nothing about any one Area.

## Decision

- **Bottom bar, fixed:** Home · Ask · Notifications · Manage. On a wide web screen the same items form a sidebar.
- **Home** shows the Almirah and Person chips (amended 2026-12-12: the first was called Household), then one summary card per registered Area. Tapping a card opens that Area, with a link back to Home. With Finance alone, Home shows one card.
- **Notifications** holds the "needs you" items from every Area plus the Review queue, with a count badge on the tab.
- **Reminders while the app is closed** (amended in #52, decided in build, owner to confirm): only the iOS app gives them, as local notifications that say "A Bill is due" and nothing more, cleared on sign-out. The web app has none in v1: what is due shows in Notifications and on Home when it is opened.
- **Manage** holds People, Accounts, Sources, Documents, AI models, Backups, and Devices and sign-in (amended 2026-12-12: no Areas section in v1, where Finance is the only Area and has nothing to manage; it arrives with a second Area).
- **What an Area contributes to the shell:** a summary card, its "needs you" items, its rows for a Person, its Review item views and its own screens. This refines the client side of ADR 0009: Areas no longer add navigation entries.
- **Private** looks the same everywhere: a lock pill on the record, and "As visible to you" on any total or list that leaves something out.

## Considered Options

- **One tab per Area:** rejected. The bar changes with every Area and passes five tabs at three Areas.
- **One feed across Areas, or a card per Person, as the home:** not chosen for v1. Either can become a view inside Home later.

The prototype is on the unmerged `prototype/home-screen` branch.

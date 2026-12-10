// The built-in Category list (CAT-5), India-tuned, for the owner to review (spec open question 1). Two levels: each group,
// then its Categories. `key` never changes once shipped: the merchant list and code name Categories by it, so a Member may
// rename any Category without breaking them. A fresh Almirah starts with this list; any Full Member edits it from there.
// shortcut: an Almirah set up before a change here keeps its own list; once installs exist, ship changes as a migration.

export interface BuiltInGroup {
  key: string
  name: string
  kind: 'expense' | 'income'
  categories: Record<string, string>
}

export const builtInCategories: readonly BuiltInGroup[] = [
  {
    key: 'food',
    name: 'Food & Dining',
    kind: 'expense',
    categories: { 'food.groceries': 'Groceries', 'food.delivery': 'Food delivery', 'food.restaurants': 'Restaurants', 'food.cafes': 'Cafés & snacks' },
  },
  {
    key: 'shopping',
    name: 'Shopping',
    kind: 'expense',
    categories: { 'shopping.online': 'Online shopping', 'shopping.clothing': 'Clothing & footwear', 'shopping.electronics': 'Electronics', 'shopping.home': 'Home & furnishing', 'shopping.personal-care': 'Personal care' },
  },
  {
    key: 'transport',
    name: 'Transport',
    kind: 'expense',
    categories: { 'transport.fuel': 'Fuel', 'transport.cabs': 'Cabs & autos', 'transport.public': 'Metro & local transport', 'transport.tolls': 'Tolls & FASTag', 'transport.parking': 'Parking', 'transport.vehicle': 'Vehicle service & insurance' },
  },
  {
    key: 'bills',
    name: 'Bills & Utilities',
    kind: 'expense',
    categories: { 'bills.electricity': 'Electricity', 'bills.mobile': 'Mobile & broadband', 'bills.dth': 'DTH & cable', 'bills.water': 'Water', 'bills.gas': 'Gas & LPG', 'bills.rent': 'Rent', 'bills.maintenance': 'Society maintenance' },
  },
  {
    key: 'health',
    name: 'Health',
    kind: 'expense',
    categories: { 'health.doctors': 'Doctors & hospitals', 'health.pharmacy': 'Pharmacy', 'health.tests': 'Lab tests', 'health.insurance': 'Health insurance', 'health.fitness': 'Fitness' },
  },
  {
    key: 'education',
    name: 'Education',
    kind: 'expense',
    categories: { 'education.fees': 'School & college fees', 'education.tuition': 'Tuition & coaching', 'education.books': 'Books & courses' },
  },
  {
    key: 'entertainment',
    name: 'Entertainment',
    kind: 'expense',
    categories: { 'entertainment.streaming': 'Streaming & subscriptions', 'entertainment.movies': 'Movies & events', 'entertainment.hobbies': 'Hobbies & games' },
  },
  {
    key: 'travel',
    name: 'Travel',
    kind: 'expense',
    categories: { 'travel.flights': 'Flights', 'travel.trains': 'Trains', 'travel.buses': 'Buses', 'travel.hotels': 'Hotels & stays', 'travel.holidays': 'Holidays' },
  },
  {
    key: 'home',
    name: 'Home & Family',
    kind: 'expense',
    categories: { 'home.help': 'Household help', 'home.childcare': 'Childcare', 'home.repairs': 'Repairs & services', 'home.gifts': 'Gifts & occasions', 'home.pets': 'Pets', 'home.donations': 'Religious & donations' },
  },
  {
    key: 'money',
    name: 'Money & Taxes',
    kind: 'expense',
    categories: { 'money.emi': 'Loan EMIs & interest', 'money.fees': 'Bank & card fees', 'money.life-insurance': 'Life insurance', 'money.taxes': 'Taxes', 'money.cash': 'Cash withdrawals' },
  },
  {
    key: 'income',
    name: 'Income',
    kind: 'income',
    categories: { 'income.salary': 'Salary', 'income.business': 'Business & freelance', 'income.interest': 'Interest', 'income.dividends': 'Dividends', 'income.rent': 'Rental income', 'income.cashback': 'Cashback & rewards', 'income.gifts': 'Gifts received', 'income.other': 'Other income' },
  },
  {
    key: 'uncategorised',
    name: 'Uncategorised',
    kind: 'expense',
    // CAT-12: payments to people wait here until their Spender says what they were for.
    categories: { 'uncategorised.people': 'People', 'uncategorised.other': 'Other' },
  },
]

/** The Categories code relies on, which no Member may delete (CAT-12). */
export const kept = ['uncategorised', 'uncategorised.people'] as const

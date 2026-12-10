// The built-in merchant list (CAT-7 step 2), for the owner to review (spec open question 1): common Indian merchants, by
// the way a bank alert or statement writes them. Each pattern names the company, never a word a person's name may hold
// ("BHARTI", "APOLLO", "SPENCER"): `categorising.test.ts` lists near misses beside the merchants. `match` is tried on the raw name, upper-cased with spaces collapsed;
// `category` is a key from `builtin-categories.ts`. Public company names only. Earlier lines win.

export interface BuiltInMerchant {
  match: RegExp
  name: string
  category: string
}

const m = (match: RegExp, name: string, category: string): BuiltInMerchant => ({ match, name, category })

export const builtInMerchants: readonly BuiltInMerchant[] = [
  // Food delivery, groceries, restaurants
  m(/\bINSTAMART\b/, 'Swiggy Instamart', 'food.groceries'),
  m(/\bSWIGGY\b/, 'Swiggy', 'food.delivery'),
  m(/\bZOMATO\b/, 'Zomato', 'food.delivery'),
  m(/\bBLINKIT\b|\bGROFERS\b/, 'Blinkit', 'food.groceries'),
  m(/\bZEPTO\b|\bKIRANAKART\b/, 'Zepto', 'food.groceries'),
  m(/\bBIG ?BASKET\b|\bBBNOW\b/, 'BigBasket', 'food.groceries'),
  m(/\bDMART\b|\bAVENUE SUPERMARTS\b/, 'DMart', 'food.groceries'),
  m(/\bJIOMART\b/, 'JioMart', 'food.groceries'),
  m(/\bRELIANCE (?:FRESH|SMART|RETAIL)\b/, 'Reliance Retail', 'food.groceries'),
  m(/\bMORE RETAIL\b/, 'More', 'food.groceries'),
  m(/\bSPENCER'?S (?:RETAIL|DAILY|HYPER)\b|\bSPENCERS RETAIL\b/, "Spencer's", 'food.groceries'),
  m(/\bSTARBUCKS\b|\bTATA STARBUCKS\b/, 'Starbucks', 'food.cafes'),
  m(/\bCHAAYOS\b/, 'Chaayos', 'food.cafes'),
  m(/\bCAFE COFFEE DAY\b|\bCOFFEE DAY\b/, 'Café Coffee Day', 'food.cafes'),
  m(/\bDOMINO'?S\b|\bJUBILANT FOOD/, "Domino's", 'food.restaurants'),
  m(/\bMC ?DONALD'?S\b|\bHARDCASTLE\b|\bCONNAUGHT PLAZA\b/, "McDonald's", 'food.restaurants'),
  m(/\bKFC\b/, 'KFC', 'food.restaurants'),
  m(/\bPIZZA ?HUT\b/, 'Pizza Hut', 'food.restaurants'),
  m(/\bBURGER KING\b/, 'Burger King', 'food.restaurants'),
  m(/\bHALDIRAM'?S?\b/, "Haldiram's", 'food.restaurants'),
  // Shopping
  m(/\bAMAZON ?PAY\b.*\b(?:BILL|RECHARGE)\b/, 'Amazon Pay', 'bills.mobile'),
  m(/\bAMAZON\b|\bAMZN\b/, 'Amazon', 'shopping.online'),
  m(/\bFLIPKART\b|\bFKRT\b/, 'Flipkart', 'shopping.online'),
  m(/\bMEESHO\b/, 'Meesho', 'shopping.online'),
  m(/\bMYNTRA\b/, 'Myntra', 'shopping.clothing'),
  m(/\bAJIO\b/, 'AJIO', 'shopping.clothing'),
  m(/\bTRENT LTD\b|\bWESTSIDE\b|\bZUDIO\b/, 'Trent', 'shopping.clothing'),
  m(/\bDECATHLON\b/, 'Decathlon', 'shopping.clothing'),
  m(/\bNYKAA\b/, 'Nykaa', 'shopping.personal-care'),
  m(/\bCROMA\b|\bINFINITI RETAIL\b/, 'Croma', 'shopping.electronics'),
  m(/\bRELIANCE DIGITAL\b/, 'Reliance Digital', 'shopping.electronics'),
  m(/\bIKEA\b/, 'IKEA', 'shopping.home'),
  m(/\bPEPPERFRY\b/, 'Pepperfry', 'shopping.home'),
  m(/\bURBAN ?COMPANY\b|\bURBANCLAP\b/, 'Urban Company', 'home.repairs'),
  // Transport and fuel
  m(/\bUBER\b/, 'Uber', 'transport.cabs'),
  m(/\bOLA ?CABS\b|\bANI TECHNOLOGIES\b|\bOLACABS\b/, 'Ola', 'transport.cabs'),
  m(/\bRAPIDO\b|\bROPPEN\b/, 'Rapido', 'transport.cabs'),
  m(/\bINDIAN ?OIL\b|\bIOCL\b/, 'Indian Oil', 'transport.fuel'),
  m(/\bHINDUSTAN PETROLEUM\b|\bHPCL\b/, 'HPCL', 'transport.fuel'),
  m(/\bBHARAT PETROLEUM\b|\bBPCL\b/, 'BPCL', 'transport.fuel'),
  m(/\bSHELL (?:INDIA|PETROL|FUEL|SERVICE STATION)\b/, 'Shell', 'transport.fuel'),
  m(/\bFASTAG\b|\bNETC\b/, 'FASTag', 'transport.tolls'),
  m(/\bMETRO RAIL\b|\bDMRC\b|\bBMRCL\b/, 'Metro', 'transport.public'),
  // Travel
  m(/\bIRCTC\b/, 'IRCTC', 'travel.trains'),
  m(/\bINDIGO (?:AIRLINES?|AIR)\b|\bGOINDIGO\b|\bINTERGLOBE AVIATION\b/, 'IndiGo', 'travel.flights'),
  m(/\bAIR ?INDIA\b/, 'Air India', 'travel.flights'),
  m(/\bAKASA\b/, 'Akasa Air', 'travel.flights'),
  m(/\bMAKE ?MY ?TRIP\b/, 'MakeMyTrip', 'travel.holidays'),
  m(/\bGOIBIBO\b/, 'Goibibo', 'travel.holidays'),
  m(/\bCLEARTRIP\b/, 'Cleartrip', 'travel.flights'),
  m(/\bREDBUS\b/, 'redBus', 'travel.buses'),
  m(/\bOYO (?:ROOMS|HOTELS?)\b|\bORAVEL\b/, 'OYO', 'travel.hotels'),
  // Bills and utilities
  m(/\bAIRTEL\b|\bBHARTI AIRTEL\b|\bBHARTI HEXACOM\b/, 'Airtel', 'bills.mobile'),
  m(/\bRELIANCE JIO\b|\bJIO (?:RECHARGE|PREPAID|POSTPAID|FIBER|PLATFORMS)\b|\bMYJIO\b/, 'Jio', 'bills.mobile'),
  m(/\bVODAFONE\b|\bVI (?:POSTPAID|PREPAID)\b|\bIDEA CELLULAR\b/, 'Vi', 'bills.mobile'),
  m(/\bBSNL\b/, 'BSNL', 'bills.mobile'),
  m(/\bACT FIBERNET\b/, 'ACT Fibernet', 'bills.mobile'),
  m(/\bTATA ?PLAY\b|\bTATA ?SKY\b/, 'Tata Play', 'bills.dth'),
  m(/\bBESCOM\b/, 'BESCOM', 'bills.electricity'),
  m(/\bTATA POWER\b/, 'Tata Power', 'bills.electricity'),
  m(/\bADANI ELECTRICITY\b/, 'Adani Electricity', 'bills.electricity'),
  m(/\bMSEDCL\b|\bMAHAVITARAN\b/, 'MSEDCL', 'bills.electricity'),
  m(/\bTANGEDCO\b|\bTNEB\b/, 'TANGEDCO', 'bills.electricity'),
  m(/\bBSES\b/, 'BSES', 'bills.electricity'),
  m(/\bINDANE\b/, 'Indane', 'bills.gas'),
  m(/\bMAHANAGAR GAS\b|\bINDRAPRASTHA GAS\b/, 'Piped gas', 'bills.gas'),
  m(/\bNOBROKER\b/, 'NoBroker', 'bills.rent'),
  m(/\bMYGATE\b|\bNOBROKERHOOD\b/, 'MyGate', 'bills.maintenance'),
  // Entertainment
  m(/\bNETFLIX\b/, 'Netflix', 'entertainment.streaming'),
  m(/\bSPOTIFY\b/, 'Spotify', 'entertainment.streaming'),
  m(/\bHOTSTAR\b|\bJIOCINEMA\b/, 'JioHotstar', 'entertainment.streaming'),
  m(/\bYOUTUBE\b|\bGOOGLE ?PLAY\b/, 'Google', 'entertainment.streaming'),
  m(/\bAPPLE\.COM\b|\bITUNES\b/, 'Apple', 'entertainment.streaming'),
  m(/\bBOOK ?MY ?SHOW\b|\bBIGTREE\b/, 'BookMyShow', 'entertainment.movies'),
  m(/\bPVR (?:CINEMAS|INOX|LTD)\b|\bINOX LEISURE\b/, 'PVR INOX', 'entertainment.movies'),
  // Health
  m(/\bAPOLLO PHARMACY\b/, 'Apollo Pharmacy', 'health.pharmacy'),
  m(/\bAPOLLO (?:HOSPITALS?|CLINIC|HEALTH ?CO|24\/7)\b/, 'Apollo Hospitals', 'health.doctors'),
  m(/\bPHARMEASY\b/, 'PharmEasy', 'health.pharmacy'),
  m(/\b1 ?MG\b/, 'Tata 1mg', 'health.pharmacy'),
  m(/\bNETMEDS\b/, 'Netmeds', 'health.pharmacy'),
  m(/\bMEDPLUS\b/, 'MedPlus', 'health.pharmacy'),
  m(/\bPRACTO\b/, 'Practo', 'health.doctors'),
  m(/\bCULT ?FIT\b|\bCUREFIT\b/, 'cult.fit', 'health.fitness'),
  m(/\bDR\.? ?LAL PATH|\bTHYROCARE\b|\bMETROPOLIS\b/, 'Diagnostics lab', 'health.tests'),
  // Insurance and money
  m(/\bLIC OF INDIA\b|\bLIFE INSURANCE CORP|\bLIC PREMIUM\b/, 'LIC', 'money.life-insurance'),
  m(/\bINCOME TAX\b|\bTIN NSDL\b|\bCBDT\b/, 'Income Tax Department', 'money.taxes'),
]

/** The merchant a raw name is, if any. */
export const merchantOf = (raw: string) => builtInMerchants.find(({ match }) => match.test(raw))

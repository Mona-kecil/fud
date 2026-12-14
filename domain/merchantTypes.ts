import type { GroupId } from "./groups";

export const minBusinessConfidence = 0.9;
export const businessTypes = {
  convenience_store: "Minimarket or convenience store",
  supermarket: "Supermarket or hypermarket",
  retail: "Physical retailer of non-food goods",
  marketplace: "E-commerce platform or online store",
  ride_hailing: "Taxi, ride hailing or ride-based super-app",
  transit: "Public transport or rail operator",
  fuel: "Fuel station",
  travel_service: "Airline, accommodation or travel booking site",
  wallet: "E-wallet or stored-value service",
  processor: "Payment processor or payment intermediary",
  utility: "Electricity, water, internet or telecom operator",
  streaming: "Music or video streaming platform",
  digital_store: "App store or general purpose digital billing platform",
  software: "Software, AI service, hosting or cloud services",
  diversified: "Diversified technology company, service unspecified",
  games: "Video game publisher, shop or game platform",
  membership: "Creator membership platform",
  cinema: "Cinema, movie tickets or arcade",
  restaurant: "Restaurant or prepared food outlet",
  coffee_shop: "Coffee shop or cafe",
  snacks: "Bakery, dessert shop or tea and specialty drinks shop",
  delivery: "Meal delivery platform",
  coworking: "Coworking space",
  pharmacy: "Pharmacy or drugstore",
  insurer: "Insurance provider",
  charity: "Charity or donation collection",
  unknown: "Insufficient evidence, ambiguous name or unrecognized business",
};
export type BusinessType = keyof typeof businessTypes;

const defaults: Record<BusinessType, GroupId | null> = {
  convenience_store: "groceries",
  supermarket: "groceries",
  retail: "shopping",
  marketplace: "shopping",
  ride_hailing: "transport",
  transit: "transport",
  fuel: "transport",
  travel_service: "travel",
  wallet: "wallets",
  processor: null,
  utility: "bills",
  streaming: "subscriptions",
  digital_store: null,
  software: "subscriptions",
  diversified: null,
  games: "entertainment",
  membership: "subscriptions",
  cinema: "entertainment",
  restaurant: "food",
  coffee_shop: "food",
  snacks: "food",
  delivery: "food",
  coworking: null,
  pharmacy: "health",
  insurer: "insurance",
  charity: "gifts",
  unknown: null,
};

// Never interpolate a suffix from an email into a background request.
const brands = [
  "INDOMARET",
  "ALFAMART",
  "ALFAMIDI",
  "FAMILYMART",
  "LAWSON",
  "SUPERINDO",
  "HYPERMART",
  "TRANSMART",
  "RANCH MARKET",
  "GRAND LUCKY",
  "LOTTE MART",
  "AEON",
  "CIRCLE K",
  "YOGYA MART",
  "AZKO",
  "ACE HARDWARE",
  "MUJI",
  "MR DIY",
  "MINISO",
  "UNIQLO",
  "DECATHLON",
  "IKEA",
  "GRAMEDIA",
  "ZALORA",
  "ERAFONE",
  "DIGIMAP",
  "IBOX",
  "KKV",
  "SPORTS STATION",
  "SOCIOLLA",
  "TOKOPEDIA",
  "LAZADA",
  "SHOPEE",
  "TIKTOK SHOP",
  "BLIBLI",
  "BUKALAPAK",
  "AMAZON",
  "GRAB",
  "GOJEK",
  "GOCAR",
  "GORIDE",
  "BLUEBIRD",
  "TRANSJAKARTA",
  "MRT JAKARTA",
  "KAI ACCESS",
  "KERETA API INDONESIA",
  "SHELL",
  "PERTAMINA",
  "CITILINK",
  "AIRASIA",
  "GARUDA INDONESIA",
  "TRAVELOKA",
  "TIKET.COM",
  "AGODA",
  "AIRBNB",
  "BOOKING.COM",
  "GOPAY",
  "OVO",
  "LINKAJA",
  "SHOPEEPAY",
  "DANA WALLET",
  "PAYPAL",
  "XENDIT",
  "MIDTRANS",
  "ESPAY",
  "FLIP.ID",
  "PLN",
  "PDAM",
  "TELKOMSEL",
  "INDIHOME",
  "INDOSAT",
  "BIZNET",
  "XL AXIATA",
  "MYREPUBLIC",
  "FIRST MEDIA",
  "SMARTFREN",
  "NETFLIX",
  "SPOTIFY",
  "ICLOUD",
  "YOUTUBE PREMIUM",
  "YOUTUBE",
  "APPLE.COM/BILL",
  "GOOGLE PLAY",
  "GOOGLE ONE",
  "GOOGLE CLOUD",
  "GOOGLE",
  "MICROSOFT",
  "GITHUB",
  "OPENAI",
  "CHATGPT",
  "ANTHROPIC",
  "CURSOR.COM",
  "DIGITALOCEAN",
  "AWS",
  "CLOUDFLARE",
  "VERCEL",
  "SUMOPOD",
  "HOSTINGER",
  "FIGMA",
  "NOTION LABS",
  "CANVA",
  "ADOBE",
  "STEAM",
  "DISCORD",
  "DISNEY PLUS",
  "VIDIO",
  "PRIME VIDEO",
  "DISNEY HOTSTAR",
  "CRUNCHYROLL",
  "NINTENDO",
  "PLAYSTATION",
  "VALVE",
  "RIOT GAMES",
  "PATREON",
  "PADDLE.NET",
  "ZOOM.US",
  "CINEMA XXI",
  "CGV",
  "TIMEZONE",
  "CINEPOLIS",
  "TIX ID",
  "KFC",
  "MCDONALDS",
  "STARBUCKS",
  "BURGER KING",
  "PIZZA HUT",
  "HOKBEN",
  "DOMINOS PIZZA",
  "SUBWAY",
  "WINGSTOP",
  "YOSHINOYA",
  "MARUGAME UDON",
  "SUSHI TEI",
  "SUSHI HIRO",
  "SUSHI GO",
  "RAMENYA",
  "GOLDEN LAMIAN",
  "ICHIBAN SUSHI",
  "SOLARIA",
  "TA WAN",
  "MIE GACOAN",
  "RICHEESE FACTORY",
  "BAKMI GM",
  "KOPI KENANGAN",
  "JANJI JIWA",
  "TOMORO COFFEE",
  "FORE COFFEE",
  "KOPI TUKU",
  "KOPI SOE",
  "KOPI NAKO",
  "POINT COFFEE",
  "EXCELSO",
  "JCO",
  "BREADTALK",
  "HOLLAND BAKERY",
  "TOUS LES JOURS",
  "ROTIBOY",
  "MIXUE",
  "CHATIME",
  "GONG CHA",
  "XIBOBA",
  "ESTEH INDONESIA",
  "TEH POCI",
  "DUNKIN DONUTS",
  "BASKIN ROBBINS",
  "DAIRY QUEEN",
  "GRABFOOD",
  "GOFOOD",
  "SHOPEEFOOD",
  "WEWORK",
  "WATSONS",
  "GUARDIAN",
  "APOTEK K24",
  "KIMIA FARMA",
  "BPJS",
  "ALLIANZ",
  "PRUDENTIAL",
  "BAZNAS",
];
const aliases = new Map(brands.map((brand) => [brand, brand]));
for (const [alias, brand] of Object.entries({
  "IDM INDOMARET": "INDOMARET",
  IDM: "INDOMARET",
  "FAMILY MART": "FAMILYMART",
  "SUPER INDO": "SUPERINDO",
  "BLUE BIRD": "BLUEBIRD",
  "MCDONALD'S": "MCDONALDS",
  "KENANGAN COFFEE": "KOPI KENANGAN",
  "KOPI JANJI JIWA": "JANJI JIWA",
  "TOKO KOPI TUKU": "KOPI TUKU",
  "APPLE SERVICES": "APPLE.COM/BILL",
  XXI: "CINEMA XXI",
  TOMORO: "TOMORO COFFEE",
  "HOKA HOKA BENTO": "HOKBEN",
}))
  aliases.set(alias, brand);

export function publicBrand(name: string) {
  if (/@|\b(?:TRF|TRANSFER|REKENING|PERSONAL|BPK|IBU)\b/i.test(name)) return null;
  const words = name
    .toUpperCase()
    .replace(/^(?:(?:PT|QRIS|IDN|CV|EDC) )+/, "")
    .split(/[\s*#,-]+/, 4);
  while (words.length) {
    const brand = aliases.get(words.join(" "));
    if (brand) return brand;
    words.pop();
  }
  return null;
}

export type MerchantEvidence = {
  name: string;
  brand: string;
  kind: BusinessType;
  confidence: number;
  confirmed: GroupId | null;
};

export function merchantPolicy(rows: MerchantEvidence[]) {
  const votes = new Map<BusinessType, Map<string, Set<GroupId>>>();
  for (const { brand, kind, confidence, confirmed } of rows) {
    if (!confirmed || confidence < minBusinessConfidence || kind === "unknown") continue;
    const voters = votes.get(kind) ?? new Map<string, Set<GroupId>>();
    const labels = voters.get(brand) ?? new Set<GroupId>();
    labels.add(confirmed);
    voters.set(brand, labels);
    votes.set(kind, voters);
  }
  return (brand: string, kind: BusinessType) => {
    if (kind === "unknown" || !Object.hasOwn(defaults, kind)) return null;
    const voters = votes.get(kind);
    const labels = new Set<GroupId>();
    let count = 0;
    for (const [other, groups] of voters ?? []) {
      if (other === brand) continue;
      for (const group of groups) labels.add(group);
      count++;
    }
    const [choice] = labels;
    return count >= 2 && labels.size === 1 && choice !== "own" && choice !== "people"
      ? choice
      : defaults[kind];
  };
}

export function safeBusinessName(name: string) {
  return (
    /^[\p{L}\p{M} .&'’/-]{2,100}$/u.test(name) &&
    !/\b(?:TRANSFER|TRF|REKENING|BPK|IBU)\b/i.test(name)
  );
}

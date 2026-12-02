// Decides whether a delivery address is inside or outside Dhaka city, which sets the
// delivery charge. "Inside Dhaka" follows the usual courier zoning: the Dhaka city
// corporation areas (DNCC/DSCC). Suburbs in the wider Dhaka district/division such as
// Savar, Keraniganj, Gazipur and Narayanganj count as outside, like most couriers price them.
// To change that, move a name between DHAKA_CITY_AREAS and DHAKA_SUBURBS.

export type DeliveryZone = "inside_dhaka" | "outside_dhaka";

export interface ZoneDetection {
  zone: DeliveryZone;
  /** The place name that decided it, e.g. "Mirpur" or "Chattogram". */
  matched: string;
  /** Which address field it was found in. */
  field: "city" | "area" | "address";
}

export const ZONE_LABEL: Record<DeliveryZone, string> = {
  inside_dhaka: "Inside Dhaka",
  outside_dhaka: "Outside Dhaka",
};

/** Areas and thanas of Dhaka city (DNCC + DSCC), with common spellings and Bangla. */
const DHAKA_CITY_AREAS = [
  "dhaka", "dhaka city", "ঢাকা",
  "mirpur", "মিরপুর", "pallabi", "পল্লবী", "kafrul", "কাফরুল", "shah ali", "darus salam", "rupnagar", "bhashantek",
  "uttara", "উত্তরা", "dakshinkhan", "dakkhinkhan", "uttarkhan", "turag", "diabari", "airport", "kawla", "ashkona",
  "khilkhet", "খিলক্ষেত", "nikunja", "নিকুঞ্জ", "kuril", "কুড়িল", "bashundhara", "বসুন্ধরা", "baridhara", "বারিধারা",
  "gulshan", "গুলশান", "banani", "বনানী", "mohakhali", "মহাখালী", "niketan", "vatara", "ভাটারা", "badda", "বাড্ডা",
  "rampura", "রামপুরা", "banasree", "banashree", "বনশ্রী", "aftabnagar", "আফতাবনগর", "khilgaon", "খিলগাঁও", "basabo", "বাসাবো",
  "malibagh", "মালিবাগ", "mouchak", "moghbazar", "mogbazar", "মগবাজার", "eskaton", "ramna", "রমনা", "shahbagh", "শাহবাগ",
  "tejgaon", "তেজগাঁও", "farmgate", "ফার্মগেট", "karwan bazar", "kawran bazar", "কারওয়ান বাজার", "panthapath", "green road",
  "dhanmondi", "ধানমন্ডি", "kalabagan", "কলাবাগান", "jigatola", "hazaribagh", "হাজারীবাগ", "lalbagh", "লালবাগ",
  "mohammadpur", "মোহাম্মদপুর", "adabor", "আদাবর", "shyamoli", "shymoli", "শ্যামলী", "agargaon", "আগারগাঁও",
  "sher-e-bangla nagar", "sher e bangla nagar", "kallyanpur", "kalyanpur", "gabtoli", "gabtali", "গাবতলী", "sheorapara", "kazipara",
  "shewrapara", "monipuripara", "cantonment", "ক্যান্টনমেন্ট", "ibrahimpur", "matikata", "manikdi", "mirpur dohs", "mohakhali dohs",
  "motijheel", "মতিঝিল", "paltan", "পল্টন", "segunbagicha", "kakrail", "shantinagar", "শান্তিনগর", "fakirapool", "arambagh",
  "kamalapur", "কমলাপুর", "sabujbagh", "সবুজবাগ", "mugda", "মুগদা", "manda", "goran", "maniknagar", "golapbagh",
  "jatrabari", "যাত্রাবাড়ী", "shonir akhra", "dania", "kadamtali", "কদমতলী", "shyampur", "শ্যামপুর", "postogola", "dholaipar",
  "wari", "ওয়ারী", "gendaria", "গেন্ডারিয়া", "sutrapur", "সূত্রাপুর", "kotwali", "kotowali", "chawkbazar", "চকবাজার",
  "bangshal", "বংশাল", "old dhaka", "পুরান ঢাকা", "puran dhaka", "nawabpur", "islampur", "sadarghat", "সদরঘাট", "azimpur", "আজিমপুর",
  "new market", "nilkhet", "palashi", "bakshibazar", "kamrangirchar", "কামরাঙ্গীরচর", "demra", "ডেমরা", "sarulia", "matuail",
  "hatirjheel", "hatirpool", "elephant road", "science lab", "katabon", "banglamotor", "bijoy sarani", "mohanagar",
];

/** Places near Dhaka that couriers price as outside the city. */
const DHAKA_SUBURBS = [
  "savar", "সাভার", "ashulia", "আশুলিয়া", "hemayetpur", "nabinagar", "dhamrai", "ধামরাই", "keraniganj", "কেরানীগঞ্জ",
  "kaliganj", "dohar", "দোহার", "nawabganj", "নবাবগঞ্জ", "gazipur", "গাজীপুর", "tongi", "টঙ্গী", "joydebpur", "kaliakair",
  "sreepur", "kapasia", "narayanganj", "নারায়ণগঞ্জ", "fatullah", "ফতুল্লা", "siddhirganj", "সিদ্ধিরগঞ্জ", "rupganj", "রূপগঞ্জ",
  "sonargaon", "সোনারগাঁও", "araihazar", "purbachal", "পূর্বাচল", "munshiganj", "মুন্সীগঞ্জ", "manikganj", "মানিকগঞ্জ",
];

/** The other districts of Bangladesh (and common alternate spellings). */
const OTHER_DISTRICTS = [
  "chattogram", "chittagong", "চট্টগ্রাম", "ctg", "cox's bazar", "coxs bazar", "cox bazar", "কক্সবাজার", "cumilla", "comilla", "কুমিল্লা",
  "feni", "ফেনী", "noakhali", "নোয়াখালী", "lakshmipur", "laxmipur", "লক্ষ্মীপুর", "chandpur", "চাঁদপুর", "brahmanbaria", "ব্রাহ্মণবাড়িয়া",
  "rangamati", "রাঙ্গামাটি", "khagrachari", "khagrachhari", "খাগড়াছড়ি", "bandarban", "বান্দরবান",
  "sylhet", "সিলেট", "moulvibazar", "maulvibazar", "মৌলভীবাজার", "habiganj", "হবিগঞ্জ", "sunamganj", "সুনামগঞ্জ",
  "rajshahi", "রাজশাহী", "bogura", "bogra", "বগুড়া", "pabna", "পাবনা", "sirajganj", "সিরাজগঞ্জ", "natore", "নাটোর", "naogaon", "নওগাঁ",
  "chapainawabganj", "chapai nawabganj", "চাঁপাইনবাবগঞ্জ", "joypurhat", "জয়পুরহাট",
  "khulna", "খুলনা", "jashore", "jessore", "যশোর", "satkhira", "সাতক্ষীরা", "bagerhat", "বাগেরহাট", "kushtia", "কুষ্টিয়া",
  "jhenaidah", "ঝিনাইদহ", "magura", "মাগুরা", "narail", "নড়াইল", "chuadanga", "চুয়াডাঙ্গা", "meherpur", "মেহেরপুর",
  "barishal", "barisal", "বরিশাল", "patuakhali", "পটুয়াখালী", "bhola", "ভোলা", "pirojpur", "পিরোজপুর", "barguna", "বরগুনা",
  "jhalokati", "jhalokathi", "ঝালকাঠি",
  "rangpur", "রংপুর", "dinajpur", "দিনাজপুর", "kurigram", "কুড়িগ্রাম", "gaibandha", "গাইবান্ধা", "nilphamari", "নীলফামারী",
  "lalmonirhat", "লালমনিরহাট", "thakurgaon", "ঠাকুরগাঁও", "panchagarh", "পঞ্চগড়", "saidpur",
  "mymensingh", "ময়মনসিংহ", "jamalpur", "জামালপুর", "netrokona", "netrakona", "নেত্রকোনা", "sherpur", "শেরপুর",
  "tangail", "টাঙ্গাইল", "kishoreganj", "কিশোরগঞ্জ", "narsingdi", "নরসিংদী", "faridpur", "ফরিদপুর", "gopalganj", "গোপালগঞ্জ",
  "madaripur", "মাদারীপুর", "shariatpur", "শরীয়তপুর", "rajbari", "রাজবাড়ী",
];

const normalize = (s: string) => s.toLowerCase().replace(/[’`]/g, "'").replace(/[.,/#()\-_]+/g, " ").replace(/\s+/g, " ").trim();

/** Finds the longest name from `names` in `text`, as whole words for Latin text, as a substring for Bangla. */
function findName(text: string, names: string[]): string | null {
  let best: string | null = null;
  for (const name of names) {
    const n = normalize(name);
    const hit = /[a-z]/.test(n)
      ? new RegExp(`(^|[^a-z])${n.replace(/[.*+?^${}()|[\]\\']/g, "\\$&")}($|[^a-z])`).test(text)
      : text.includes(n);
    if (hit && (!best || n.length > best.length)) best = name;
  }
  return best;
}

/** Checks one piece of text. A suburb wins over "Dhaka" ("Savar, Dhaka" is outside the city). */
function classify(text: string): { zone: DeliveryZone; matched: string } | null {
  const t = normalize(text);
  if (!t) return null;
  const suburb = findName(t, DHAKA_SUBURBS);
  if (suburb) return { zone: "outside_dhaka", matched: suburb };
  const district = findName(t, OTHER_DISTRICTS);
  if (district) return { zone: "outside_dhaka", matched: district };
  const area = findName(t, DHAKA_CITY_AREAS);
  if (area) return { zone: "inside_dhaka", matched: area };
  return null;
}

/**
 * Works out the delivery zone from an address. Fields are checked from the most to the
 * least reliable (city, then area, then the street line), and the first one that names a
 * known place decides. Returns null when no field names a known place, so the caller can
 * ask the customer instead of guessing.
 */
export function detectDeliveryZone(address: { city?: string; area?: string; line1?: string }): ZoneDetection | null {
  const fields: [ZoneDetection["field"], string | undefined][] = [
    ["city", address.city],
    ["area", address.area],
    ["address", address.line1],
  ];
  // A suburb anywhere in the address beats "Dhaka" in the city field ("city: Dhaka, area: Savar").
  for (const [field, value] of fields) {
    const suburb = value && findName(normalize(value), DHAKA_SUBURBS);
    if (suburb) return { zone: "outside_dhaka", matched: suburb, field };
  }
  for (const [field, value] of fields) {
    const hit = value ? classify(value) : null;
    if (hit) return { ...hit, field };
  }
  return null;
}

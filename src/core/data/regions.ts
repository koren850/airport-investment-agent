// US Census divisions (state lists) and the four Census regions built from them. Data only.
const DIVISIONS: Record<string, string[]> = {
  "new-england": ["CT", "ME", "MA", "NH", "RI", "VT"],
  "middle-atlantic": ["NJ", "NY", "PA"],
  "east-north-central": ["IL", "IN", "MI", "OH", "WI"],
  "west-north-central": ["IA", "KS", "MN", "MO", "NE", "ND", "SD"],
  "south-atlantic": ["DE", "DC", "FL", "GA", "MD", "NC", "SC", "VA", "WV"],
  "east-south-central": ["AL", "KY", "MS", "TN"],
  "west-south-central": ["AR", "LA", "OK", "TX"],
  mountain: ["AZ", "CO", "ID", "MT", "NV", "NM", "UT", "WY"],
  pacific: ["AK", "CA", "HI", "OR", "WA"],
  territories: ["AS", "GU", "MP", "PR", "VI"],
};

// Names people say that the Census does not define. The state lists are a common reading, not an official one, so the tool states them.
const INFORMAL: Record<string, string[]> = {
  southeast: ["AL", "FL", "GA", "KY", "MS", "NC", "SC", "TN", "VA", "WV"],
  "west-coast": ["CA", "OR", "WA"],
  "pacific-northwest": ["ID", "OR", "WA"],
};

const join = (...d: string[]) => d.flatMap((x) => DIVISIONS[x] ?? []);
/**
 * Every region name score_airports takes, with its states: the Census divisions, the four Census regions and the informal names.
 * Keys are lower case with hyphens (see regionKey).
 */
export const REGIONS: Record<string, string[]> = {
  ...DIVISIONS,
  northeast: join("new-england", "middle-atlantic"),
  midwest: join("east-north-central", "west-north-central"),
  south: join("south-atlantic", "east-south-central", "west-south-central"),
  west: join("mountain", "pacific"),
  ...INFORMAL,
};

const SPELLINGS = new Map([
  ["south-east", "southeast"],
  ["north-east", "northeast"],
  ["mid-west", "midwest"],
  ["pnw", "pacific-northwest"],
]);

/** "New England", "new_england" and "the new-england" all mean the same region; "Mid-West" is midwest. */
export function regionKey(text: string): string {
  const key = text
    .trim()
    .toLowerCase()
    .replace(/^the\s+/, "")
    .replace(/[\s_]+/g, "-");
  return SPELLINGS.get(key) ?? key;
}

/** The states of a region, in any spelling regionKey accepts, or undefined for a name that is not a region. */
export const statesOf = (region: string): string[] | undefined =>
  Object.hasOwn(REGIONS, regionKey(region)) ? REGIONS[regionKey(region)] : undefined; // own keys only: "constructor" is not a region
/** True for a name like "southeast" that has no official state list. */
export const isInformalRegion = (region: string): boolean => Object.hasOwn(INFORMAL, regionKey(region));

// State names, for "Portland Maine" and "Portland, ME".
const STATE_NAMES = new Map(
  Object.entries({
    alabama: "AL",
    alaska: "AK",
    arizona: "AZ",
    arkansas: "AR",
    california: "CA",
    colorado: "CO",
    connecticut: "CT",
    delaware: "DE",
    florida: "FL",
    georgia: "GA",
    hawaii: "HI",
    idaho: "ID",
    illinois: "IL",
    indiana: "IN",
    iowa: "IA",
    kansas: "KS",
    kentucky: "KY",
    louisiana: "LA",
    maine: "ME",
    maryland: "MD",
    massachusetts: "MA",
    michigan: "MI",
    minnesota: "MN",
    mississippi: "MS",
    missouri: "MO",
    montana: "MT",
    nebraska: "NE",
    nevada: "NV",
    "new hampshire": "NH",
    "new jersey": "NJ",
    "new mexico": "NM",
    "new york": "NY",
    "north carolina": "NC",
    "north dakota": "ND",
    ohio: "OH",
    oklahoma: "OK",
    oregon: "OR",
    pennsylvania: "PA",
    "rhode island": "RI",
    "south carolina": "SC",
    "south dakota": "SD",
    tennessee: "TN",
    texas: "TX",
    utah: "UT",
    vermont: "VT",
    virginia: "VA",
    washington: "WA",
    "west virginia": "WV",
    wisconsin: "WI",
    wyoming: "WY",
    "puerto rico": "PR",
  }),
);
const STATE_CODES = new Set(Object.values(DIVISIONS).flat());

/** The 2-letter code for a state name or code ("Maine", "me", "ME"), or undefined. */
export function stateCode(text: string): string | undefined {
  const t = text.trim().toLowerCase();
  return STATE_NAMES.get(t) ?? (STATE_CODES.has(t.toUpperCase()) ? t.toUpperCase() : undefined);
}

/** The Census division a state belongs to, for display. */
export const divisionOf = (state: string | null): string | null =>
  Object.entries(DIVISIONS).find(([, s]) => state && s.includes(state))?.[0] ?? null;

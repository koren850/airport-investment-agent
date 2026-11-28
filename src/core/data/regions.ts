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

const join = (...d: string[]) => d.flatMap((x) => DIVISIONS[x] ?? []);
export const REGIONS: Record<string, string[]> = {
  ...DIVISIONS,
  northeast: join("new-england", "middle-atlantic"),
  midwest: join("east-north-central", "west-north-central"),
  south: join("south-atlantic", "east-south-central", "west-south-central"),
  west: join("mountain", "pacific"),
};

/** "New England", "new_england" and "new-england" all mean the same region. */
const regionKey = (text: string) => text.trim().toLowerCase().replace(/[\s_]+/g, "-");

export const statesOf = (region: string): string[] | undefined => Object.hasOwn(REGIONS, regionKey(region)) ? REGIONS[regionKey(region)] : undefined; // own keys only: "constructor" is not a region

/** The Census division a state belongs to, for display. */
export const divisionOf = (state: string | null): string | null =>
  Object.entries(DIVISIONS).find(([, s]) => state && s.includes(state))?.[0] ?? null;

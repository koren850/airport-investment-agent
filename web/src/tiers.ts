// Which columns of the ranking table (Ranking.tsx) are on screen at which width. Plain values and functions, no React.
/** How much room the ranking table has: "wide" (all columns), "narrow" (the conversation panel), "tight" (a phone). */
export type Tier = "wide" | "narrow" | "tight";
/** Under this width of the ranking itself (the conversation panel, a phone) the Range, Confidence and Flags columns give way. */
export const NARROW_PX = 700;
/** Under this width (a phone) the Added boardings column gives way too. */
export const TIGHT_PX = 460;
/** The tier for a box of this width. */
export const tierOf = (width: number): Tier => (width < TIGHT_PX ? "tight" : width < NARROW_PX ? "narrow" : "wide");
/** The tier a column gives way at (undefined: it never does). */
export type Hides = "narrow" | "tight" | undefined;
/** The columns in order: #, Airport, Score, Verdict, Range, Confidence, Added boardings, Flags. */
export const COLUMN_HIDES: Hides[] = [undefined, undefined, undefined, undefined, "narrow", "narrow", "tight", "narrow"];
/** True when a column that gives way at `hides` is hidden in `tier`. */
export const hiddenIn = (hides: Hides, tier: Tier): boolean =>
  hides === "narrow" ? tier !== "wide" : hides === "tight" ? tier === "tight" : false;
/** The number of columns on screen in a tier (the breakdown row spans exactly those). */
export const columnCount = (tier: Tier): number => COLUMN_HIDES.filter((h) => !hiddenIn(h, tier)).length;

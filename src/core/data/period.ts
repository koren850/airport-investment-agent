// Which period the shipped data covers. The ETL queries, the delay tool's description and the data-dates note read these values.
// It is not the only place the year is written: column and field names (enpl_2025, boardings2025, dep25, seats25) and some
// tool descriptions (score_airports, lookup_airport) still say 2025, so a new data year also means renaming those.
// Changing a value here means rebuilding the data (npm run data:serve); test/golden.ts pins the same window by hand.

/** The latest full calendar year in the data: FAA boardings and the T-100 route tables. */
export const DATA_YEAR = 2025;

/** The 12 months of on-time data the delay figures are built on (yyyymm, inclusive). */
export const OTP_WINDOW = { from: 202510, to: 202609 } as const;

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 202510 -> "Oct 2025" */
export const monthLabel = (yyyymm: number): string => `${MONTH_NAMES[(yyyymm % 100) - 1]} ${Math.floor(yyyymm / 100)}`;
/** "Oct 2025 - Sep 2026" */
export const windowLabel = (from: number, to: number): string => `${monthLabel(from)} - ${monthLabel(to)}`;
/** The on-time window as text, for the tool descriptions and the data-dates note. */
export const OTP_WINDOW_LABEL = windowLabel(OTP_WINDOW.from, OTP_WINDOW.to);

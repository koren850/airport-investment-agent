// Hand-checked golden rows. Each was read by hand in `sqlite3 data/snapshot.sqlite`
// on 28 Nov 2026 (SQL in the comment). Every row carries its year / month / threshold.
// One source of truth: the data tests, the tool tests and the eval checks import from here.

export const OTP_WINDOW = { from: 202510, to: 202609, label: "Oct 2025 - Sep 2026" } as const;

// G1: select total+intl_us_flag+intl_foreign_flag from taf_enplanements where locid='BOS' and fy=2024;
export const G1_BOS_TAF_FY2024 = { locid: "BOS", fy: 2024, enplanements: 20_871_588 } as const;

// G5: select del15, flights-cancelled from otp_airport_month where airport='LAX' and year=2026 and month=8 and dir='dep';
export const G5_LAX_AUG2026_DEP = { airport: "LAX", year: 2026, month: 8, dir: "dep", del15: 3572, scheduled: 16_360, pct: 21.83 } as const;

// G6: 12-month departure delay, del15 / (flights - cancelled), Oct 2025 - Sep 2026
export const G6_DEP_DELAY_12M = { LAX: 20.99, SNA: 21.01, SFO: 26.21, DFW: 28.99 } as const;
// August 2026 only, 1 decimal
export const DEP_DELAY_AUG2026 = { LAX: 21.8, SNA: 23.6, SFO: 31.9 } as const;

// G7: SFO 12-month arrivals: delay 34.86 %, NAS minutes per scheduled arrival 11.04
export const G7_SFO_ARR_12M = { airport: "SFO", dir: "arr", pct: 34.86, nasMinPerFlight: 11.04 } as const;

// G8: ANC 2025, class F, domestic + international (src GEE + FJE): 36,053 departures; share at 2,000 / 2,500 / 3,000 mi
export const G8_ANC_2025 = {
  origin: "ANC",
  year: 2025,
  scope: "F",
  departures: 36_053,
  longDepartures: { 2000: 5170, 2500: 3654, 3000: 999 },
  pct: { 2000: 14.3, 2500: 10.1, 3000: 2.8 }, // 1 decimal, as the agent says them
} as const;

// G9 (not one of the 8 hand rows): ANC 2024, class F, domestic only, >= 2,000 mi: 4,763 / 39,802 = 12.0 %
export const G9_ANC_2024_DOM = { origin: "ANC", year: 2024, src: "GEE", mi: 2000, long: 4763, departures: 39_802, pct: 12.0 } as const;

// G10: ANC 2025, all classes (cargo included), 2,500 mi: 43.1 % (more than the class F share of 10.1 %)
export const G10_ANC_2025_ALL = {
  origin: "ANC",
  year: 2025,
  scope: "all",
  mi: 2500,
  departures: 88_001,
  longDepartures: 37_969,
  pct: 43.1,
} as const;

// G13: SFO arrivals, Oct 2025 - Mar 2026 only: 24.64 % late, 7.14 NAS min (the airside_delay flag would be false)
export const G13_SFO_ARR_OCT25_MAR26 = { airport: "SFO", dir: "arr", from: 202510, to: 202603, pct: 24.64, nasMinPerFlight: 7.14 } as const;

// BOS CY2025 boardings: select enplanements from enplanements_cy where locid='BOS' and year=2025;
export const G_BOS_CY2025 = { locid: "BOS", year: 2025, enplanements: 21_021_153 } as const;

// 20% more than BOS CY2025 boardings: 21,021,153 x 1.2 (the calculate tool returns it rounded, 25,225,384)
export const G_BOS_CY2025_PLUS_20PCT = { boardings: 25_225_383.6 } as const;

// Bangor's share of the CY2025 boardings of New England's top two candidates (BGR 437,108 + PWM 1,287,041 = 1,724,149), in percent
export const G_BGR_SHARE_OF_TOP2_NE = { pct: 25.35 } as const;

// National busiest by CY2025 boardings (sortBy: "enplanements")
export const NATIONAL_BUSIEST_CY2025 = { locid: "ATL", year: 2025, enplanements: 51_459_786 } as const;

// TAF all-in boardings added, FY2025 -> FY2035 (scenario 1). Exact values; the plan quotes them rounded.
export const TAF_ADDED_FY2025_2035 = {
  BGR: 103_055,
  PWM: 278_078,
  PVD: 348_264,
  MHT: 114_449,
  BOS: 5_612_088,
  SFO: 8_460_579,
  ORD: 11_437_065,
} as const;

// "London" matches two US airports, GON and LOZ (and no London UK)
export const LONDON_MATCHES = ["GON", "LOZ"] as const;

// Serving DB structure checks (M5 "Done when")
export const SERVING_CHECKS = {
  present: ["SJU", "GUM", "AZA", "DJT"],
  absent: ["IWA", "PBI"],
  hubAirports: 402,
  t100RouteOriginDJT: 69,
  t100RouteOriginPBI: 0,
  t100RouteTotal: [17_250, 17_260],
  rowsTotal: [55_000, 70_000],
  maxBytes: 10_000_000,
} as const;

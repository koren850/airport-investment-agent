import { DATA_YEAR, OTP_WINDOW_LABEL } from "../data/period.js";

// The two lines every tool result carries: data dates and scope. One copy, so no tool can forget them.
export const BASE = [
  `Data dates: FAA boardings CY${DATA_YEAR}; T-100 flights CY${DATA_YEAR}; on-time data ${OTP_WINDOW_LABEL}; FAA forecast issued Mar 2026 (fiscal years).`,
  "US airports only, passenger terminals only. The FAA counts boardings (enplanements): passengers getting on a plane. 'Total passengers' counts arrivals too and is about twice the boardings.",
];

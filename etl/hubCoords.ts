// Hub airports that have no OurAirports row (so no coordinates in the snapshot). Approximate airport
// reference points from the public FAA airport records and OurAirports, to about 0.01 degrees:
// enough to place a dot on a map, not for navigation.
/** Airport code -> coordinates. build-serving.ts writes them only to an airport row that has no latitude. */
export const HUB_COORDS: Record<string, { lat: number; lon: number }> = {
  SJU: { lat: 18.4394, lon: -66.0018 },
  BQN: { lat: 18.4949, lon: -67.1294 },
  PSE: { lat: 18.0083, lon: -66.563 },
  VQS: { lat: 18.1158, lon: -65.4936 },
  CPX: { lat: 18.3127, lon: -65.3034 },
  RVR: { lat: 18.2453, lon: -65.6434 },
  SIG: { lat: 18.4568, lon: -66.0981 },
  STT: { lat: 18.3373, lon: -64.9734 },
  STX: { lat: 17.7019, lon: -64.7985 },
  GUM: { lat: 13.4834, lon: 144.796 },
  SPN: { lat: 15.119, lon: 145.729 },
  TNI: { lat: 14.9992, lon: 145.619 },
  PPG: { lat: -14.331, lon: -170.7105 },
  JKA: { lat: 30.2897, lon: -87.6721 },
  "1G4": { lat: 36.0079, lon: -113.81 },
};

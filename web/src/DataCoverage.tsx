// "What you can ask about" on the landing page (the Welcome section of App.tsx): the metrics in the snapshot, by topic, with their
// source and how recent they are. Static text: the data dates follow table_meta in data/snapshot.sqlite and change only with a rebuild.

/** One topic: what a reader may ask, what the data holds for it, where it comes from and up to when. */
interface Topic {
  topic: string;
  metrics: string;
  source: string;
  through: string;
}

export const TOPICS: Topic[] = [
  {
    topic: "Expansion score",
    metrics: "0–100 score from growth, terminal pressure, scale and carrier mix, cut by verified constraints (caps, curfews, runways)",
    source: "Computed from the rows below",
    through: "—",
  },
  {
    topic: "Passengers and growth",
    metrics: "Yearly boardings 2018–2025; FAA forecast to 2035",
    source: "FAA enplanements, Terminal Area Forecast",
    through: "2025 · forecast 2035",
  },
  {
    topic: "Delays and congestion",
    metrics: "On-time rate, delay minutes by cause, taxi time and a congestion index for large and medium hubs, over 12 months",
    source: "BTS on-time performance",
    through: "Sep 2026",
  },
  {
    topic: "Load and capacity",
    metrics: "Flights, seats, passengers and load factor by month; months of 85%+ full planes",
    source: "BTS T-100",
    through: "Aug 2026",
  },
  {
    topic: "Routes and long haul",
    metrics: "Long-haul share at 2,000 / 2,500 / 3,000 miles and the top long-haul destinations",
    source: "BTS T-100",
    through: "2025",
  },
  {
    topic: "Airlines",
    metrics: "Departures and seats by airline; share of the largest one",
    source: "BTS T-100",
    through: "2025",
  },
  {
    topic: "Unmet demand",
    metrics: "Recovery since 2019 against peers of the same class, load factor, delays: a range, never one number",
    source: "FAA and BTS, above",
    through: "2025",
  },
  {
    topic: "Airport facts",
    metrics: "FAA hub class, runways and the longest one, location, IATA and city names",
    source: "OurAirports, FAA",
    through: "Nov 2026",
  },
];

export function DataCoverage() {
  return (
    <section className="coverage" aria-labelledby="coverage-title">
      <h3 id="coverage-title" className="block-title">
        What you can ask about
      </h3>
      <div className="coverage-scroll">
        <table className="coverage-table">
          <thead>
            <tr>
              <th scope="col">Topic</th>
              <th scope="col">In the data</th>
              <th scope="col">Source</th>
              <th scope="col">Up to</th>
            </tr>
          </thead>
          <tbody>
            {TOPICS.map((t) => (
              <tr key={t.topic}>
                <th scope="row">{t.topic}</th>
                <td>{t.metrics}</td>
                <td className="coverage-src">{t.source}</td>
                <td className="coverage-date">{t.through}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="coverage-note">
        398 of 402 US commercial airports, one snapshot. Not in public data: gate counts, terminal area, construction cost, non-airline
        revenue.
      </p>
    </section>
  );
}

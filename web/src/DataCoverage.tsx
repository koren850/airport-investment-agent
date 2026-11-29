// "What you can ask about" on the landing page (the Welcome section of App.tsx): the metrics in the snapshot, by topic, with their
// source and how recent they are. Static text: the data dates follow table_meta in data/serving.sqlite and change only with a rebuild.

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
    metrics:
      "0–100 from growth, terminal pressure, scale, carrier mix and hub size; cut by verified caps, slots, curfews and new capacity, and by airfield delays, short runways and seasonal traffic",
    source: "Computed from the rows below and a hand-checked list of caps, slots and curfews",
    through: "—",
  },
  {
    topic: "Passengers",
    metrics: "Boardings 2024–2025, growth since 2019, FAA forecast to 2035",
    source: "FAA enplanements, Terminal Area Forecast",
    through: "2025",
  },
  {
    topic: "Delays",
    metrics: "Late flights, cancellations, average and air-traffic (NAS) delay, taxi time; a congestion index for large and medium hubs",
    source: "BTS on-time performance, 12 months",
    through: "Sep 2026",
  },
  {
    topic: "Load",
    metrics: "Load factor, months of 85%+ full planes, flights and seats against 2019",
    source: "BTS T-100",
    through: "2025 · months to Aug 2026",
  },
  {
    topic: "Long haul",
    metrics: "Long-haul share at 2,000 / 2,500 / 3,000 miles, top long-haul destinations",
    source: "BTS T-100",
    through: "2025",
  },
  {
    topic: "Airlines",
    metrics: "Whether one airline holds most of the seats (a score input and a flag; the share is in the score breakdown)",
    source: "BTS T-100",
    through: "2025",
  },
  {
    topic: "Unmet demand",
    metrics: "Recovery since 2019 against same-class peers, load and delays: a range, never one number",
    source: "FAA and BTS, above",
    through: "Sep 2026",
  },
  {
    topic: "Airport facts",
    metrics: "Hub class, runways, location, codes and city names",
    source: "OurAirports, FAA",
    through: "Nov 2026",
  },
];

export function DataCoverage() {
  return (
    <section className="coverage">
      <h3 id="coverage-title" className="block-title">
        What you can ask about
      </h3>
      <div className="coverage-scroll" tabIndex={0} role="region" aria-labelledby="coverage-title">
        <table className="coverage-table">
          <thead>
            <tr>
              <th scope="col">Topic</th>
              <th scope="col">In the data</th>
              <th scope="col">Up to</th>
            </tr>
          </thead>
          <tbody>
            {TOPICS.map((t) => (
              <tr key={t.topic}>
                <th scope="row">{t.topic}</th>
                <td>
                  {t.metrics}
                  <span className="coverage-src">
                    <span className="sr-only">Source: </span>
                    {t.source}
                  </span>
                </td>
                <td className="coverage-date">{t.through}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="coverage-note">
        402 US airports with an FAA hub class, 398 with enough data for a score. One snapshot. Not in this data: gate counts, terminal area,
        construction cost, non-airline revenue.
      </p>
    </section>
  );
}

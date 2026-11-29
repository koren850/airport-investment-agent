// "What you can ask about" on the landing page (the Welcome section of App.tsx): the metrics in the snapshot, by topic, with their
// source and how recent they are. Static text: the data dates follow table_meta in data/serving.sqlite and change only with a rebuild.

/** One topic: what a reader may ask, what the data holds for it, where it comes from and up to when. */
interface Topic {
  topic: string;
  /** The topic in plain words, for a reader new to aviation data: shown as the topic's tooltip. */
  help: string;
  metrics: string;
  source: string;
  through: string;
}

export const TOPICS: Topic[] = [
  {
    topic: "Expansion score",
    help: "How strong the case is for a bigger terminal, compared with airports of the same size. 65 or more is a strong candidate.",
    metrics:
      "0–100 from growth, terminal pressure, scale, carrier mix and hub size; cut by verified caps, slots, curfews and new capacity, and by airfield delays, short runways and seasonal traffic",
    source: "Computed from the rows below and a hand-checked list of caps, slots and curfews",
    through: "—",
  },
  {
    topic: "Passengers",
    help: "How many people board planes there each year, how fast that number grows, and the FAA's own forecast.",
    metrics: "Boardings 2024–2025, growth since 2019, FAA forecast to 2035",
    source: "FAA enplanements, Terminal Area Forecast",
    through: "2025",
  },
  {
    topic: "Delays",
    help: "How often flights run late. Air-traffic (NAS) delay comes from runways and air traffic control, which a bigger terminal cannot fix.",
    metrics: "Late flights, cancellations, average and air-traffic (NAS) delay, taxi time; a congestion index for large and medium hubs",
    source: "BTS on-time performance, 12 months",
    through: "Sep 2026",
  },
  {
    topic: "Load",
    help: "Load factor is the share of seats that are filled. Planes 85% full or more mean demand is pressing on capacity.",
    metrics: "Load factor, months of 85%+ full planes, flights and seats against 2019",
    source: "BTS T-100",
    through: "2025 · months to Aug 2026",
  },
  {
    topic: "Long haul",
    help: "Flights of 2,500 miles or more by default (2,000 and 3,000 are also shown). They use bigger planes and need more terminal space per flight.",
    metrics: "Long-haul share at 2,000 / 2,500 / 3,000 miles, top long-haul destinations",
    source: "BTS T-100",
    through: "2025",
  },
  {
    topic: "Airlines",
    help: "When one airline holds most of the seats, the airport depends on that airline's plans.",
    metrics: "Whether one airline holds most of the seats (a score input and a flag; the share is in the score breakdown)",
    source: "BTS T-100",
    through: "2025",
  },
  {
    topic: "Unmet demand",
    help: "People who would fly if there were room. It cannot be measured directly, so the agent gives a range from several clues.",
    metrics: "Recovery since 2019 against same-class peers, load and delays: a range, never one number",
    source: "FAA and BTS, above",
    through: "Sep 2026",
  },
  {
    topic: "Airport facts",
    help: "Hub class is the FAA's size group: large, medium, small or non-hub, by share of US passengers.",
    metrics: "Hub class, runways, location, codes and city names",
    source: "OurAirports, FAA",
    through: "Nov 2026",
  },
];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z]+/g, "-");

export function DataCoverage() {
  return (
    <section className="coverage" aria-labelledby="coverage-title">
      <h3 id="coverage-title" className="block-title">
        What you can ask about
      </h3>
      <div className="coverage-box">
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
                <th scope="row" className="has-tip" tabIndex={0} aria-describedby={`tip-${slug(t.topic)}`}>
                  <span className="tip-term">{t.topic}</span>
                  <span id={`tip-${slug(t.topic)}`} role="tooltip" className="tip tip-below">
                    {t.help}
                  </span>
                </th>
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

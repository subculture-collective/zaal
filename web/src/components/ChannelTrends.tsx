// The producer desk's trends: a channel's figures over a range of days, and one of them charted
// by day, week or month. It adds up the streams controld stores (control/history).

import { useEffect, useState } from "react";
import { api } from "../account-api.ts";
import { formatLength, noData, type StreamTotals } from "../stream-summary.ts";
import {
  addDays,
  buckets,
  customRange,
  dayValue,
  defaultGroup,
  endOf,
  type Group,
  lastDays,
  longestDays,
  type Metric,
  metrics,
  type Range,
  shift,
  step,
  total,
} from "../trends.ts";
import { TrendChart } from "./TrendChart.tsx";
import "../styles/summary.css";

const presets = [7, 30, 90];

export function formatFigure(metric: Metric, value: number): string {
  if (metric === "time_streamed") return value === 0 ? "0 min" : formatLength(value);
  return value.toLocaleString("en", { maximumFractionDigits: 1 });
}

const day = (date: Date) =>
  date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export function ChannelTrends({ broadcast }: { broadcast: string }) {
  const [range, setRange] = useState(() => lastDays(30, new Date()));
  const [custom, setCustom] = useState(false);
  const [group, setGroup] = useState<Group>();
  const [metric, setMetric] = useState<Metric>("average_viewers");
  // The last answer and the range it is for; the old one stays up while the next one loads.
  const [loaded, setLoaded] = useState<{ range: Range; streams: StreamTotals[] } | null>();
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({
      broadcast,
      from: range.first.toISOString(),
      to: endOf(range).toISOString(),
    });
    void api<{ streams: StreamTotals[] }>("GET", `/api/channel/streams?${query}`)
      .catch(() => null)
      .then((value) => {
        if (active) setLoaded(value?.streams ? { range, streams: value.streams } : null);
      });
    return () => {
      active = false;
    };
  }, [broadcast, range]);

  return (
    <section aria-labelledby="trends-title">
      <h2 id="trends-title">Channel trends</h2>
      <RangePicker
        range={range}
        custom={custom}
        onRange={setRange}
        onCustom={setCustom}
        onPreset={(days) => {
          setCustom(false);
          setRange(lastDays(days, new Date()));
        }}
      />
      {loaded === undefined ? (
        <p>Loading figures…</p>
      ) : !loaded ? (
        <p>Trends are unavailable.</p>
      ) : (
        <div className="trends" aria-busy={loaded.range !== range}>
          {loaded.streams.length === 0 ? (
            <p>{noData}. No finished stream started in this period.</p>
          ) : (
            <Figures
              broadcast={broadcast}
              range={loaded.range}
              streams={loaded.streams}
              group={group ?? defaultGroup(loaded.range.days)}
              metric={metric}
              onGroup={setGroup}
              onMetric={setMetric}
            />
          )}
        </div>
      )}
      <p>
        <a href="/docs/#figures" target="_blank" rel="noreferrer">
          What these figures mean
        </a>
      </p>
    </section>
  );
}

function RangePicker({
  range,
  custom,
  onRange,
  onCustom,
  onPreset,
}: {
  range: Range;
  custom: boolean;
  onRange: (range: Range) => void;
  onCustom: (custom: boolean) => void;
  onPreset: (days: number) => void;
}) {
  const last = addDays(range.first, range.days - 1);
  // The inputs hold what was typed, which may not be a range yet.
  const [typed, setTyped] = useState<{ from: string; to: string }>();
  const { from, to } = typed ?? { from: dayValue(range.first), to: dayValue(last) };
  function type(next: { from: string; to: string }) {
    setTyped(next);
    const found = customRange(next.from, next.to);
    if (found) onRange(found);
  }
  function move(direction: -1 | 1) {
    setTyped(undefined);
    onRange(shift(range, direction));
  }
  return (
    <>
      <label>
        Range
        <select
          value={custom ? "custom" : range.days}
          onChange={(event) => {
            setTyped(undefined);
            if (event.target.value === "custom") onCustom(true);
            else onPreset(Number(event.target.value));
          }}
        >
          {presets.map((days) => (
            <option key={days} value={days}>
              {days} days
            </option>
          ))}
          <option value="custom">Custom</option>
        </select>
      </label>
      {custom && (
        <div className="field-row">
          <label>
            From
            <input
              type="date"
              value={from}
              onChange={(event) => type({ from: event.target.value, to })}
            />
          </label>
          <label>
            To
            <input
              type="date"
              value={to}
              onChange={(event) => type({ from, to: event.target.value })}
            />
          </label>
        </div>
      )}
      {custom && !customRange(from, to) && (
        <p role="alert">
          Choose a first and last day in order, at most {longestDays} days together.
        </p>
      )}
      <div className="range-step">
        <button className="btn" type="button" onClick={() => move(-1)}>
          Previous
        </button>
        <p role="status">
          {day(range.first)} to {day(last)}
        </p>
        <button
          className="btn"
          type="button"
          disabled={endOf(range) > new Date()}
          onClick={() => move(1)}
        >
          Next
        </button>
      </div>
    </>
  );
}

function Figures({
  broadcast,
  range,
  streams,
  group,
  metric,
  onGroup,
  onMetric,
}: {
  broadcast: string;
  range: Range;
  streams: StreamTotals[];
  group: Group;
  metric: Metric;
  onGroup: (group: Group) => void;
  onMetric: (metric: Metric) => void;
}) {
  const label = metrics.find((m) => m.key === metric)?.label ?? "";
  const points = buckets(range, group).map((bucket) => ({
    label: bucket.start.toLocaleDateString(
      undefined,
      group === "month" ? { month: "short", year: "numeric" } : { day: "numeric", month: "short" },
    ),
    value: step(streams, bucket, metric),
  }));
  const text = (value: number | null) => (value === null ? noData : formatFigure(metric, value));
  // The server cuts the file's days at this zone's midnights, so it matches the chart.
  const download = new URLSearchParams({
    broadcast,
    from: range.first.toISOString(),
    to: endOf(range).toISOString(),
    group,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  return (
    <>
      <fieldset className="stat-tiles">
        <legend className="sr">Figure to chart</legend>
        {metrics.map((m) => {
          const value = total(streams, m.key);
          return (
            <button
              key={m.key}
              type="button"
              aria-pressed={m.key === metric}
              onClick={() => onMetric(m.key)}
            >
              <span>{m.label}</span>
              <strong>{value === null ? noData : formatFigure(m.key, value)}</strong>
            </button>
          );
        })}
      </fieldset>
      {streams.some((stream) => stream.counting) && (
        <p>A stream that just ended is still being counted.</p>
      )}
      <label>
        Chart by
        <select value={group} onChange={(event) => onGroup(event.target.value as Group)}>
          <option value="day">Day</option>
          <option value="week">Week</option>
          <option value="month">Month</option>
        </select>
      </label>
      <TrendChart
        title={`${label} by ${group}`}
        points={points}
        metric={metric}
        format={(value) => formatFigure(metric, value)}
      />
      <details>
        <summary>Show as a table</summary>
        <table className="moments">
          <thead>
            <tr>
              <th scope="col">
                {group === "week" ? "Week from" : group === "day" ? "Day" : "Month"}
              </th>
              <th scope="col">{label}</th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.label}>
                <th scope="row">{point.label}</th>
                <td>{text(point.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      <p>
        <a className="btn" href={`/api/channel/trends.csv?${download}`} download>
          Download CSV
        </a>
      </p>
    </>
  );
}

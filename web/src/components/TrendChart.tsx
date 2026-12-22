// A bar for each step of a trend, drawn in SVG to the card's width. One series, so one colour
// and no legend. The table beside it gives keyboards and screen readers every value.

import { useEffect, useRef, useState } from "react";
import { type Metric, ticks } from "../trends.ts";

interface Props {
  title: string;
  points: { label: string; value: number | null }[];
  metric: Metric;
  format: (value: number) => string;
}

const height = 200;
const left = 56;
const top = 8;
const bottom = 24;

export function TrendChart({ title, points, metric, format }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [over, setOver] = useState<number>();
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => {
      // A hidden section measures nothing.
      if (entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);

  const max = Math.max(0, ...points.map((point) => point.value ?? 0));
  // Time reads in hours once there are a few of them.
  const unit = metric !== "time_streamed" ? 1 : max >= 7200 ? 3600 : 60;
  const suffix = metric !== "time_streamed" ? "" : unit === 3600 ? " h" : " min";
  const marks = ticks(max / unit, metric !== "average_viewers");
  const peak = marks[marks.length - 1] * unit;
  const base = height - bottom;
  const y = (value: number) => base - (value / peak) * (base - top);
  const slot = (width - left) / points.length;
  const bar = Math.max(1, Math.min(24, slot - 2));
  // Room for one date under every so many bars.
  const every = Math.max(1, Math.ceil(64 / slot));
  const best = points.findIndex((point) => point.value === max);
  const shown = over !== undefined ? points[over] : undefined;
  return (
    <figure className="trend-chart">
      <figcaption>{title}</figcaption>
      <p className="quiet" aria-hidden="true">
        {shown
          ? `${shown.label}: ${shown.value === null ? "Not enough data" : format(shown.value)}`
          : "Point at a bar for its figure."}
      </p>
      <div ref={box}>
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={
            best >= 0 && max > 0
              ? `${title}. Highest: ${format(max)}, ${points[best].label}.`
              : `${title}. Nothing above zero.`
          }
          onPointerLeave={() => setOver(undefined)}
        >
          {marks.map((mark) => (
            <g key={mark}>
              <line x1={left} x2={width} y1={y(mark * unit)} y2={y(mark * unit)} />
              <text x={left - 8} y={y(mark * unit) + 4} textAnchor="end">
                {mark.toLocaleString("en")}
                {suffix}
              </text>
            </g>
          ))}
          {points.map((point, i) => {
            const x = left + i * slot + (slot - bar) / 2;
            const tall = base - y(point.value ?? 0);
            const round = Math.min(4, bar / 2, tall);
            return (
              <g key={point.label}>
                {tall > 0 && (
                  <path
                    d={`M${x},${base}v${round - tall}q0,${-round} ${round},${-round}h${bar - 2 * round}q${round},0 ${round},${round}V${base}z`}
                    data-over={i === over || undefined}
                  />
                )}
                {i % every === 0 && (
                  <text
                    x={left + i * slot + slot / 2}
                    y={height - 6}
                    textAnchor={i === 0 ? "start" : "middle"}
                  >
                    {point.label}
                  </text>
                )}
                {/* The whole slot answers the pointer, not only a thin bar. */}
                <rect
                  x={left + i * slot}
                  y={top}
                  width={slot}
                  height={base - top}
                  onPointerEnter={() => setOver(i)}
                />
              </g>
            );
          })}
        </svg>
      </div>
    </figure>
  );
}

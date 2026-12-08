// Single-series bar chart (no legend needed: the title names the series). Thin bars with a 4px
// rounded data end, 2px gaps, recessive axis, per-bar hover tooltip, and a table fallback.
import { useState } from 'react';

export interface Datum {
  label: string;
  value: number;
}

export function BarChart({ title, data, horizontal = false, unit = '' }: { title: string; data: Datum[]; horizontal?: boolean; unit?: string }) {
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  const [table, setTable] = useState(false);
  const max = Math.max(1, ...data.map((d) => d.value));
  const W = 320;
  const H = horizontal ? Math.max(60, data.length * 26 + 10) : 150;
  const pad = horizontal ? { l: 150, r: 34, t: 4, b: 4 } : { l: 28, r: 6, t: 10, b: 22 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;

  return (
    <div className="card" style={{ position: 'relative' }}>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
        <h2 style={{ fontSize: 15, minWidth: 0 }}>{title}</h2>
        <button onClick={() => setTable(!table)} aria-pressed={table} style={{ flexShrink: 0, minHeight: 32, padding: '4px 10px', fontSize: 13 }}>
          {table ? 'График' : 'Таблица'}
        </button>
      </div>
      {!data.length ? <div className="muted">Пока нет данных.</div> : null}
      {table || !data.length ? (
        data.length ? (
          <table>
            <tbody>
              {data.map((d) => (
                <tr key={d.label}>
                  <td>{d.label}</td>
                  <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                    {d.value}
                    {unit}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${title}: ${data.map((d) => `${d.label} ${d.value}`).join(', ')}`} onMouseLeave={() => setHover(null)}>
          {!horizontal ? (
            <>
              <line x1={pad.l} x2={W - pad.r} y1={pad.t + innerH} y2={pad.t + innerH} stroke="var(--border)" />
              <text x={pad.l - 6} y={pad.t + 8} fontSize="10" textAnchor="end" fill="var(--text-2)">
                {max}
              </text>
              <text x={pad.l - 6} y={pad.t + innerH} fontSize="10" textAnchor="end" fill="var(--text-2)">
                0
              </text>
            </>
          ) : null}
          {data.map((d, i) => {
            if (horizontal) {
              const bw = Math.max(2, (d.value / max) * innerW);
              const y = pad.t + i * 26;
              return (
                <g key={d.label} onMouseMove={(e) => setHover({ i, x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY })}>
                  <rect x={0} y={y} width={W} height={24} fill="transparent" />
                  <text x={pad.l - 8} y={y + 15} fontSize="11" textAnchor="end" fill="var(--text)">
                    {d.label}
                  </text>
                  <path d={roundedBar(pad.l, y + 6, bw, 12, 'right')} fill="var(--series-1)" />
                  <text x={pad.l + bw + 6} y={y + 15} fontSize="11" fill="var(--text-2)">
                    {d.value}
                  </text>
                </g>
              );
            }
            const step = innerW / data.length;
            const bw = Math.max(2, Math.min(18, step - 2));
            const bh = (d.value / max) * innerH;
            const x = pad.l + i * step + (step - bw) / 2;
            return (
              <g key={d.label} onMouseMove={(e) => setHover({ i, x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY })}>
                <rect x={pad.l + i * step} y={pad.t} width={step} height={innerH} fill="transparent" />
                {bh > 0 ? <path d={roundedBar(x, pad.t + innerH - bh, bw, bh, 'top')} fill="var(--series-1)" /> : null}
                {i === 0 || i === data.length - 1 ? (
                  <text x={x + bw / 2} y={H - 6} fontSize="10" textAnchor="middle" fill="var(--text-2)">
                    {d.label.slice(5)}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      )}
      {hover && !table && data[hover.i] ? (
        <div className="tooltip" style={{ left: Math.min(hover.x + 16, 240), top: hover.y + 40 }}>
          {data[hover.i].label}: <strong>{data[hover.i].value}</strong>
          {unit}
        </div>
      ) : null}
    </div>
  );
}

function roundedBar(x: number, y: number, w: number, h: number, end: 'top' | 'right'): string {
  const r = Math.min(4, end === 'top' ? w / 2 : h / 2, end === 'top' ? h : w);
  if (end === 'top') return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
  return `M${x},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h - r} Q${x + w},${y + h} ${x + w - r},${y + h} H${x} Z`;
}

import React from 'react';
import { formatGnot, formatBpsPercent } from '../engine/math';
import type { RoundEvaluation } from '../engine/types';

interface Props {
  evaluation: RoundEvaluation;
  selectedProjectId: number;
  onSelectProject: (projectId: number) => void;
}

/**
 * Side-by-side horizontal SVG bar chart comparing Standard Unbounded QF against
 * GrantMatch Pairwise-Bounded QF with dedicated non-overlapping columns for labels,
 * bars, and tabular ugnot match / collusion delta values.
 */
export const AllocationComparisonChart: React.FC<Props> = ({
  evaluation,
  selectedProjectId,
  onSelectProject,
}) => {
  const rows = evaluation.projects;
  const viewWidth = 760;
  const leftLabelW = 196;
  const plotX = leftLabelW + 12;
  const plotW = 344;
  const rightColX = plotX + plotW + 16;
  const topPad = 12;
  const rowHeight = 64;
  const axisHeight = 32;
  const viewHeight = topPad + Math.max(rows.length, 1) * rowHeight + axisHeight;

  const poolMax = evaluation.matchingPoolUgnot > 0n ? evaluation.matchingPoolUgnot : 1n;
  let maxBarVal = 0n;
  for (const r of rows) {
    if (r.standardMatchUgnot > maxBarVal) maxBarVal = r.standardMatchUgnot;
    if (r.pairwiseMatchUgnot > maxBarVal) maxBarVal = r.pairwiseMatchUgnot;
  }
  const scaleMax = maxBarVal > 0n ? maxBarVal : poolMax;

  const barWidth = (val: bigint): number => {
    if (val <= 0n || scaleMax <= 0n) return 0;
    const ratio = Number((val * 10_000n) / scaleMax) / 10_000;
    return Math.max(3, Math.round(ratio * plotW));
  };

  const ticks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className="gm-chart-wrap">
      <svg
        className="gm-chart-svg"
        viewBox={`0 0 ${viewWidth} ${viewHeight}`}
        role="img"
        aria-label="Standard QF versus Pairwise-Bounded QF matching pool allocation comparison"
      >
        {/* Vertical gridlines */}
        {ticks.map((t) => {
          const x = plotX + Math.round(t * plotW);
          const tickVal = (scaleMax * BigInt(Math.round(t * 100))) / 100n;
          const axisY = topPad + rows.length * rowHeight;
          return (
            <g key={t}>
              <line
                x1={x}
                y1={topPad}
                x2={x}
                y2={axisY}
                stroke="#dce3d8"
                strokeWidth="1"
                strokeDasharray={t === 0 ? undefined : '2 3'}
              />
              <text
                x={x}
                y={axisY + 18}
                textAnchor={t === 0 ? 'start' : t === 1 ? 'end' : 'middle'}
                fontSize="11"
                fontFamily="IBM Plex Mono, monospace"
                fill="#66786d"
              >
                {formatGnot(tickVal).replace(' GNOT', '')}
              </text>
            </g>
          );
        })}

        {/* Axis unit caption */}
        <text
          x={viewWidth - 4}
          y={topPad + rows.length * rowHeight + 18}
          textAnchor="end"
          fontSize="11"
          fontFamily="IBM Plex Mono, monospace"
          fill="#66786d"
        >
          Pairwise match / delta (GNOT)
        </text>

        {/* Project comparison rows */}
        {rows.map((item, idx) => {
          const y = topPad + idx * rowHeight;
          const isSelected = item.project.id === selectedProjectId;
          const stdW = barWidth(item.standardMatchUgnot);
          const pwW = barWidth(item.pairwiseMatchUgnot);
          const isDamped = item.collusionDeltaUgnot < 0n;
          const isLift = item.collusionDeltaUgnot > 0n;
          const pwColor = isDamped ? '#b45309' : isLift ? '#1b6b4a' : '#85968b';
          const shortName =
            item.project.name.length > 24
              ? `${item.project.name.slice(0, 23)}…`
              : item.project.name;

          const deltaStr =
            item.collusionDeltaUgnot === 0n
              ? '0.00 GNOT'
              : formatGnot(item.collusionDeltaUgnot, true);
          const deltaColor = isLift ? '#1b6b4a' : isDamped ? '#b45309' : '#66786d';

          return (
            <g
              key={item.project.id}
              onClick={() => onSelectProject(item.project.id)}
              style={{ cursor: 'pointer' }}
            >
              {isSelected && (
                <rect
                  x={2}
                  y={y + 2}
                  width={viewWidth - 4}
                  height={rowHeight - 4}
                  rx={6}
                  fill="#eef5f0"
                  stroke="#c5dfd1"
                  strokeWidth="1"
                />
              )}

              {/* Left label column */}
              <text
                x={12}
                y={y + 25}
                fontSize="13"
                fontWeight="500"
                fontFamily="IBM Plex Sans, sans-serif"
                fill="#14231b"
              >
                {shortName}
              </text>
              <text
                x={12}
                y={y + 43}
                fontSize="11"
                fontFamily="IBM Plex Mono, monospace"
                fill="#66786d"
              >
                {item.project.contributorCount}{' '}
                {item.project.contributorCount === 1 ? 'donor' : 'donors'} ·{' '}
                {formatGnot(item.project.directUgnot).replace(' GNOT', '')} direct
              </text>

              {/* Standard QF (unbounded) slim reference bar */}
              <rect
                x={plotX}
                y={y + 13}
                width={stdW}
                height={12}
                rx={2}
                fill="#b9c5bc"
              />

              {/* Pairwise-Bounded QF primary bar */}
              <rect
                x={plotX}
                y={y + 31}
                width={pwW}
                height={18}
                rx={3}
                fill={pwColor}
              />

              {/* Dedicated right numeric column — never collides with bars */}
              <text
                x={viewWidth - 10}
                y={y + 25}
                textAnchor="end"
                fontSize="12"
                fontWeight="500"
                fontFamily="IBM Plex Mono, monospace"
                fill="#14231b"
              >
                {formatGnot(item.pairwiseMatchUgnot)} ({formatBpsPercent(item.pairwiseShareBps)})
              </text>
              <text
                x={viewWidth - 10}
                y={y + 44}
                textAnchor="end"
                fontSize="11"
                fontWeight="500"
                fontFamily="IBM Plex Mono, monospace"
                fill={deltaColor}
              >
                {deltaStr} vs Std QF
              </text>

              {/* Subtle row divider */}
              {idx < rows.length - 1 && (
                <line
                  x1={10}
                  y1={y + rowHeight}
                  x2={viewWidth - 10}
                  y2={y + rowHeight}
                  stroke="#eef2ea"
                  strokeWidth="1"
                />
              )}

              {/* Invisible accessible hit target */}
              <title>
                {item.project.name}: Standard QF {formatGnot(item.standardMatchUgnot)} vs
                Pairwise-Bounded QF {formatGnot(item.pairwiseMatchUgnot)} ({deltaStr})
              </title>
            </g>
          );
        })}

        {/* Vertical divider before right numeric column */}
        <line
          x1={rightColX - 8}
          y1={topPad}
          x2={rightColX - 8}
          y2={topPad + rows.length * rowHeight}
          stroke="#dce3d8"
          strokeWidth="1"
        />
      </svg>
    </div>
  );
};

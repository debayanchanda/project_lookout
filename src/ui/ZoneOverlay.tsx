import type { Zone, ZoneType } from '@contract/types';

export interface ZoneOverlayProps {
  zones: Zone[];
  draftPoints?: [number, number][];
  activeZoneId?: string | null;
  showLabels?: boolean;
  onSelectZone?: (zone: Zone) => void;
  className?: string;
}

const ZONE_STYLES: Record<
  ZoneType,
  {
    fill: string;
    stroke: string;
    dashArray?: string;
    tagLabel: string;
    pillClass: string;
  }
> = {
  normal: {
    fill: 'rgba(15, 118, 110, 0.16)',
    stroke: '#14B8A6',
    tagLabel: 'Room',
    pillClass: 'border-teal-400/70 bg-[#0B111B]/85 text-teal-200',
  },
  bed: {
    fill: 'rgba(79, 70, 229, 0.20)',
    stroke: '#818CF8',
    dashArray: '2.5 1.5',
    tagLabel: 'Bed',
    pillClass: 'border-indigo-400/70 bg-[#0B111B]/85 text-indigo-200',
  },
  sofa: {
    fill: 'rgba(99, 102, 241, 0.20)',
    stroke: '#A5B4FC',
    dashArray: '2.5 1.5',
    tagLabel: 'Sofa',
    pillClass: 'border-indigo-300/70 bg-[#0B111B]/85 text-indigo-200',
  },
  ignore: {
    fill: 'rgba(100, 116, 139, 0.24)',
    stroke: '#94A3B8',
    dashArray: '1 1.5',
    tagLabel: 'Ignore',
    pillClass: 'border-slate-400/70 bg-[#0B111B]/85 text-slate-200',
  },
  exit: {
    fill: 'rgba(217, 119, 6, 0.20)',
    stroke: '#FBBF24',
    dashArray: '4 1.5',
    tagLabel: 'Exit',
    pillClass: 'border-amber-400/70 bg-[#0B111B]/85 text-amber-200',
  },
};

function polygonCentroid(points: [number, number][]): [number, number] {
  if (points.length === 0) return [0.5, 0.5];
  let sumX = 0;
  let sumY = 0;
  for (const [x, y] of points) {
    sumX += x;
    sumY += y;
  }
  return [sumX / points.length, sumY / points.length];
}

function toSvgPoints(points: [number, number][]): string {
  return points.map(([x, y]) => `${(x * 100).toFixed(2)},${(y * 100).toFixed(2)}`).join(' ');
}

export function ZoneOverlay({
  zones,
  draftPoints,
  activeZoneId = null,
  showLabels = true,
  onSelectZone,
  className = '',
}: ZoneOverlayProps) {
  return (
    <div
      className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`}
      aria-label="Room zones overlay"
    >
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="h-full w-full"
        aria-hidden="true"
      >
        {zones.map((zone) => {
          if (zone.points.length < 3) return null;
          const style = ZONE_STYLES[zone.type];
          const isActive = activeZoneId === zone.id;

          return (
            <polygon
              key={zone.id}
              points={toSvgPoints(zone.points)}
              fill={style.fill}
              stroke={style.stroke}
              strokeWidth={isActive ? 1.1 : 0.65}
              strokeDasharray={style.dashArray}
              vectorEffect="non-scaling-stroke"
              className={onSelectZone ? 'pointer-events-auto cursor-pointer' : undefined}
              onClick={onSelectZone ? () => onSelectZone(zone) : undefined}
            />
          );
        })}

        {draftPoints && draftPoints.length >= 2 && (
          <polyline
            points={toSvgPoints(draftPoints)}
            fill="rgba(20, 184, 166, 0.14)"
            stroke="#2DD4BF"
            strokeWidth={0.9}
            strokeDasharray="2 1.2"
            vectorEffect="non-scaling-stroke"
          />
        )}

        {draftPoints &&
          draftPoints.map(([x, y], idx) => (
            <circle
              key={`draft-${idx}`}
              cx={x * 100}
              cy={y * 100}
              r={1.2}
              fill="#FFFFFF"
              stroke="#0F766E"
              strokeWidth={0.5}
              vectorEffect="non-scaling-stroke"
            />
          ))}
      </svg>

      {/* Crisp non-distorted zone name pills */}
      {showLabels &&
        zones.map((zone) => {
          if (zone.points.length < 3) return null;
          const [cx, cy] = polygonCentroid(zone.points);
          const style = ZONE_STYLES[zone.type];
          const clampedX = Math.max(8, Math.min(92, cx * 100));
          const clampedY = Math.max(8, Math.min(92, cy * 100));

          const labelContent = (
            <>
              <span className="capitalize">{zone.name}</span>
              {zone.type !== 'normal' && (
                <span className="opacity-75">· {style.tagLabel}</span>
              )}
            </>
          );

          if (onSelectZone) {
            return (
              <button
                key={`label-${zone.id}`}
                type="button"
                onClick={() => onSelectZone(zone)}
                style={{ left: `${clampedX}%`, top: `${clampedY}%` }}
                className={`pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold shadow-sm backdrop-blur-xs ${style.pillClass}`}
              >
                {labelContent}
              </button>
            );
          }

          return (
            <span
              key={`label-${zone.id}`}
              style={{ left: `${clampedX}%`, top: `${clampedY}%` }}
              className={`absolute -translate-x-1/2 -translate-y-1/2 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold shadow-sm backdrop-blur-xs ${style.pillClass}`}
            >
              {labelContent}
            </span>
          );
        })}
    </div>
  );
}

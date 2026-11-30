import { useEffect, useRef } from 'react';
import type { Landmark } from '@/types/app';
import { POSE_LM } from '@/vision/features';

export interface StickFigureTrack {
  id: string;
  landmarks: Landmark[];
  low?: boolean;
  fallen?: boolean;
  label?: string;
}

export interface StickFigureCanvasProps {
  tracks?: StickFigureTrack[];
  poses?: Landmark[][];
  width?: number;
  height?: number;
  privacyOnly?: boolean;
  showTrackIds?: boolean;
  minVisibility?: number;
  mirror?: boolean;
  className?: string;
}

const SKELETON_EDGES: ReadonlyArray<readonly [number, number]> = [
  // Head
  [POSE_LM.NOSE, POSE_LM.LEFT_EYE],
  [POSE_LM.NOSE, POSE_LM.RIGHT_EYE],
  [POSE_LM.LEFT_EYE, POSE_LM.LEFT_EAR],
  [POSE_LM.RIGHT_EYE, POSE_LM.RIGHT_EAR],
  // Torso
  [POSE_LM.LEFT_SHOULDER, POSE_LM.RIGHT_SHOULDER],
  [POSE_LM.LEFT_SHOULDER, POSE_LM.LEFT_HIP],
  [POSE_LM.RIGHT_SHOULDER, POSE_LM.RIGHT_HIP],
  [POSE_LM.LEFT_HIP, POSE_LM.RIGHT_HIP],
  // Arms
  [POSE_LM.LEFT_SHOULDER, POSE_LM.LEFT_ELBOW],
  [POSE_LM.LEFT_ELBOW, POSE_LM.LEFT_WRIST],
  [POSE_LM.RIGHT_SHOULDER, POSE_LM.RIGHT_ELBOW],
  [POSE_LM.RIGHT_ELBOW, POSE_LM.RIGHT_WRIST],
  // Legs
  [POSE_LM.LEFT_HIP, POSE_LM.LEFT_KNEE],
  [POSE_LM.LEFT_KNEE, POSE_LM.LEFT_ANKLE],
  [POSE_LM.RIGHT_HIP, POSE_LM.RIGHT_KNEE],
  [POSE_LM.RIGHT_KNEE, POSE_LM.RIGHT_ANKLE],
];

const JOINT_INDICES: readonly number[] = [
  POSE_LM.NOSE,
  POSE_LM.LEFT_SHOULDER,
  POSE_LM.RIGHT_SHOULDER,
  POSE_LM.LEFT_ELBOW,
  POSE_LM.RIGHT_ELBOW,
  POSE_LM.LEFT_WRIST,
  POSE_LM.RIGHT_WRIST,
  POSE_LM.LEFT_HIP,
  POSE_LM.RIGHT_HIP,
  POSE_LM.LEFT_KNEE,
  POSE_LM.RIGHT_KNEE,
  POSE_LM.LEFT_ANKLE,
  POSE_LM.RIGHT_ANKLE,
];

function toCanvasXY(
  lm: Landmark,
  w: number,
  h: number,
  mirror: boolean,
): [number, number] {
  const nx = mirror ? 1 - lm.x : lm.x;
  return [nx * w, lm.y * h];
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function StickFigureCanvas({
  tracks,
  poses,
  width = 640,
  height = 360,
  privacyOnly = false,
  showTrackIds = true,
  minVisibility = 0.25,
  mirror = false,
  className = '',
}: StickFigureCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
    const cssW = canvas.clientWidth > 0 ? canvas.clientWidth : width;
    const cssH = canvas.clientHeight > 0 ? canvas.clientHeight : height;

    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    // Dark obsidian privacy canvas + subtle geometric grid
    if (privacyOnly) {
      ctx.fillStyle = '#0B111B';
      ctx.fillRect(0, 0, cssW, cssH);

      ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
      ctx.lineWidth = 1;
      const step = 36;
      for (let gx = step; gx < cssW; gx += step) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, cssH);
        ctx.stroke();
      }
      for (let gy = step; gy < cssH; gy += step) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(cssW, gy);
        ctx.stroke();
      }
    }

    const renderTracks: StickFigureTrack[] =
      tracks ??
      (poses ?? []).map((landmarks, idx) => ({
        id: `P${idx + 1}`,
        landmarks,
      }));

    for (const track of renderTracks) {
      const lm = track.landmarks;
      if (!lm || lm.length === 0) continue;

      const alertTone = Boolean(track.fallen || track.low);
      const strokeColor = alertTone ? '#FB7185' : '#2DD4BF';
      const glowColor = alertTone
        ? 'rgba(251, 113, 133, 0.65)'
        : 'rgba(45, 212, 191, 0.55)';
      const jointFill = alertTone ? '#FFE4E6' : '#CCFBF1';

      // Limbs & torso strokes
      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = Math.max(2.5, Math.min(4.5, cssW / 180));
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.shadowColor = glowColor;
      ctx.shadowBlur = 10;

      for (const [aIdx, bIdx] of SKELETON_EDGES) {
        const a = lm[aIdx];
        const b = lm[bIdx];
        if (!a || !b) continue;
        if (a.visibility < minVisibility || b.visibility < minVisibility) continue;
        const [ax, ay] = toCanvasXY(a, cssW, cssH, mirror);
        const [bx, by] = toCanvasXY(b, cssW, cssH, mirror);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }

      // Friendly head ring centered on nose (or eye midpoint)
      const nose = lm[POSE_LM.NOSE];
      const ls = lm[POSE_LM.LEFT_SHOULDER];
      const rs = lm[POSE_LM.RIGHT_SHOULDER];
      if (nose && nose.visibility >= minVisibility) {
        const [nx, ny] = toCanvasXY(nose, cssW, cssH, mirror);
        let headRadius = Math.max(10, cssH * 0.04);
        if (ls && rs && ls.visibility >= minVisibility && rs.visibility >= minVisibility) {
          const [lsx, lsy] = toCanvasXY(ls, cssW, cssH, mirror);
          const [rsx, rsy] = toCanvasXY(rs, cssW, cssH, mirror);
          const shoulderSpan = Math.hypot(lsx - rsx, lsy - rsy);
          headRadius = Math.max(9, Math.min(28, shoulderSpan * 0.36));
        }
        ctx.beginPath();
        ctx.arc(nx, ny, headRadius, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Joint dots
      ctx.shadowBlur = 4;
      ctx.fillStyle = jointFill;
      const jointR = Math.max(2.5, Math.min(4.5, cssW / 190));
      for (const idx of JOINT_INDICES) {
        const pt = lm[idx];
        if (!pt || pt.visibility < minVisibility) continue;
        const [px, py] = toCanvasXY(pt, cssW, cssH, mirror);
        ctx.beginPath();
        ctx.arc(px, py, jointR, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Track ID pill
      if (showTrackIds) {
        let anchorX: number | null = null;
        let anchorY: number | null = null;

        for (const pt of lm) {
          if (!pt || pt.visibility < minVisibility) continue;
          const [px, py] = toCanvasXY(pt, cssW, cssH, mirror);
          if (anchorY === null || py < anchorY) {
            anchorX = px;
            anchorY = py;
          }
        }

        if (anchorX !== null && anchorY !== null) {
          const pillText = track.label
            ? `${track.id} · ${track.label}`
            : alertTone
              ? `${track.id} · Low`
              : track.id;
          ctx.save();
          ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
          const textW = ctx.measureText(pillText).width;
          const padX = 8;
          const pillW = textW + padX * 2;
          const pillH = 22;
          const px = Math.max(8, Math.min(cssW - pillW - 8, anchorX - pillW / 2));
          const py = Math.max(8, anchorY - pillH - 12);

          drawRoundedRect(ctx, px, py, pillW, pillH, 11);
          ctx.fillStyle = alertTone
            ? 'rgba(159, 18, 57, 0.92)'
            : 'rgba(11, 17, 27, 0.86)';
          ctx.fill();
          ctx.strokeStyle = alertTone ? '#FDA4AF' : '#2DD4BF';
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.fillStyle = '#FFFFFF';
          ctx.textBaseline = 'middle';
          ctx.fillText(pillText, px + padX, py + pillH / 2);
          ctx.restore();
        }
      }
    }

    ctx.restore();
  }, [tracks, poses, width, height, privacyOnly, showTrackIds, minVisibility, mirror]);

  return (
    <div
      className={`relative h-full w-full overflow-hidden ${
        privacyOnly ? 'bg-[#0B111B]' : 'bg-transparent'
      } ${className}`}
    >
      <canvas
        ref={canvasRef}
        width={width}
        height={height}
        role="img"
        aria-label={
          privacyOnly
            ? 'Stick-figure pose view (camera video hidden)'
            : 'Live pose skeleton overlay'
        }
        className="block h-full w-full"
      />
      {privacyOnly && (
        <span className="pointer-events-none absolute bottom-3 left-3 inline-flex items-center gap-1.5 rounded-full border border-teal-500/35 bg-[#121A28]/90 px-2.5 py-1 font-mono text-[11px] font-medium text-teal-200">
          Stick-figure view · video hidden
        </span>
      )}
    </div>
  );
}

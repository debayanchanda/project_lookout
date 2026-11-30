/**
 * Hybrid AI Room Zone Auto-Detection via Firebase AI Logic.
 *
 * Analyses a single user-triggered room snapshot (never continuous video) to
 * suggest editable safety zones: beds, sofas/chairs, TVs/mirrors (ignore),
 * and doorways (exit). Prefers on-device multimodal AI when available and
 * falls back to Gemini in the cloud via Firebase AI Logic.
 */
import {
  getGenerativeModel,
  InferenceMode,
  InferenceSource,
  type AI,
} from 'firebase/ai';
import type { InferenceRoute, Zone, ZoneType } from '@contract/types';

export interface DetectZonesResult {
  zones: Zone[];
  route: InferenceRoute;
  latencyMs: number;
}

const VALID_TYPES = new Set<ZoneType>(['normal', 'bed', 'sofa', 'ignore', 'exit']);

const ZONE_DETECT_PROMPT = [
  'Identify key safety zones in this home camera room photo.',
  'Detect only clearly visible:',
  '- beds or mattresses -> type "bed"',
  '- sofas, couches, or armchairs -> type "sofa"',
  '- TVs, computer monitors, or mirrors -> type "ignore"',
  '- doors or hallway exits -> type "exit"',
  'Return ONLY valid JSON with this exact shape:',
  '{"zones":[{"name":"Bed","type":"bed","box_2d":[ymin,xmin,ymax,xmax]}]}',
  'Use integer coordinates 0 to 1000 for box_2d [ymin, xmin, ymax, xmax].',
  'Keep names short (1-2 words, e.g. "Bed", "TV", "Doorway", "Sofa"). Maximum 8 zones.',
].join('\n');

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, Math.round(n * 1000) / 1000));
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) return fenced[1].trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) return trimmed.slice(start, end + 1);
  return trimmed;
}

interface RawDetectedZone {
  name?: unknown;
  type?: unknown;
  box_2d?: unknown;
}

/**
 * Parses Gemini JSON output into validated Contract v1 Zone polygons.
 * Accepts Gemini's standard 0..1000 [ymin, xmin, ymax, xmax] boxes or 0..1 floats.
 */
export function parseDetectedZonesJson(rawText: string, nowMs = Date.now()): Zone[] {
  const cleaned = stripJsonFences(rawText);
  let parsed: { zones?: RawDetectedZone[] } | RawDetectedZone[];
  try {
    parsed = JSON.parse(cleaned) as { zones?: RawDetectedZone[] } | RawDetectedZone[];
  } catch {
    return [];
  }

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.zones)
      ? parsed.zones
      : [];

  const result: Zone[] = [];
  const usedNames = new Map<string, number>();

  for (let i = 0; i < list.length && result.length < 12; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;

    const rawType = typeof item.type === 'string' ? item.type.toLowerCase().trim() : '';
    const type: ZoneType = VALID_TYPES.has(rawType as ZoneType)
      ? (rawType as ZoneType)
      : 'normal';

    if (!Array.isArray(item.box_2d) || item.box_2d.length !== 4) continue;
    const nums = item.box_2d.map((v) => Number(v));
    if (nums.some((n) => !Number.isFinite(n))) continue;

    const maxVal = Math.max(...nums);
    const scale = maxVal > 1.01 ? 1000 : 1;

    const y1 = clamp01(Math.min(nums[0]!, nums[2]!) / scale);
    const x1 = clamp01(Math.min(nums[1]!, nums[3]!) / scale);
    const y2 = clamp01(Math.max(nums[0]!, nums[2]!) / scale);
    const x2 = clamp01(Math.max(nums[1]!, nums[3]!) / scale);

    if (x2 - x1 < 0.03 || y2 - y1 < 0.03) continue;

    const baseName =
      typeof item.name === 'string' && item.name.trim().length > 0
        ? item.name.trim().slice(0, 60)
        : type === 'ignore'
          ? 'TV'
          : type === 'exit'
            ? 'Doorway'
            : type.charAt(0).toUpperCase() + type.slice(1);

    const count = (usedNames.get(baseName.toLowerCase()) ?? 0) + 1;
    usedNames.set(baseName.toLowerCase(), count);
    const uniqueName = count > 1 ? `${baseName} ${count}` : baseName;

    result.push({
      id: `auto-${type}-${nowMs}-${i}`,
      name: uniqueName,
      type,
      points: [
        [x1, y1],
        [x2, y1],
        [x2, y2],
        [x1, y2],
      ],
    });
  }

  return result;
}

/**
 * Extracts raw base64 and mimeType from a `data:image/...;base64,...` data URL.
 */
export function parseImageDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match || !match[1] || !match[2]) return null;
  return { mimeType: match[1], base64: match[2] };
}

/**
 * Runs single-frame AI room zone detection via Firebase AI Logic.
 */
export async function detectRoomZones(params: {
  aiInstance: AI | null;
  snapshotDataUrl: string;
  cloudModel?: string;
}): Promise<DetectZonesResult> {
  const { aiInstance, snapshotDataUrl, cloudModel = 'gemini-3.8-flash' } = params;
  if (!aiInstance) {
    throw new Error('Firebase AI is not configured in this session.');
  }

  const parsed = parseImageDataUrl(snapshotDataUrl);
  if (!parsed) {
    throw new Error('No room snapshot available. Open Zones while monitoring your camera first.');
  }

  const t0 = performance.now();
  const model = getGenerativeModel(aiInstance, {
    mode: InferenceMode.PREFER_ON_DEVICE,
    inCloudParams: {
      model: cloudModel,
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.1,
      },
    },
    onDeviceParams: {
      createOptions: {
        expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'image' }],
        expectedOutputs: [{ type: 'text', languages: ['en'] }],
      },
    },
  });

  const resp = await model.generateContent([
    { type: 'text', text: ZONE_DETECT_PROMPT },
    { type: 'inlineData', inlineData: { mimeType: parsed.mimeType, data: parsed.base64 } },
  ]);

  const rawText = resp.response.text();
  const route: InferenceRoute =
    resp.response.inferenceSource === InferenceSource.ON_DEVICE ? 'on_device' : 'in_cloud';
  const zones = parseDetectedZonesJson(rawText);

  return {
    zones,
    route,
    latencyMs: Math.round(performance.now() - t0),
  };
}

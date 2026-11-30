import { describe, expect, it } from 'vitest';
import { parseDetectedZonesJson, parseImageDataUrl } from './zoneDetect';

describe('parseDetectedZonesJson', () => {
  it('converts Gemini 0..1000 box_2d detections into normalized Zone polygons', () => {
    const raw = `\`\`\`json
    {
      "zones": [
        {"name": "Bed", "type": "bed", "box_2d": [500, 50, 900, 600]},
        {"name": "TV", "type": "ignore", "box_2d": [390, 650, 560, 790]},
        {"name": "Doorway", "type": "exit", "box_2d": [80, 840, 800, 990]}
      ]
    }
    \`\`\``;

    const zones = parseDetectedZonesJson(raw, 12345);
    expect(zones).toHaveLength(3);
    expect(zones[0]).toEqual({
      id: 'auto-bed-12345-0',
      name: 'Bed',
      type: 'bed',
      points: [
        [0.05, 0.5],
        [0.6, 0.5],
        [0.6, 0.9],
        [0.05, 0.9],
      ],
    });
    expect(zones[1]?.type).toBe('ignore');
    expect(zones[2]?.type).toBe('exit');
  });

  it('supports 0..1 float coordinates and deduplicates repeated names', () => {
    const raw = JSON.stringify({
      zones: [
        { name: 'Chair', type: 'sofa', box_2d: [0.4, 0.5, 0.9, 0.8] },
        { name: 'Chair', type: 'sofa', box_2d: [0.5, 0.0, 0.95, 0.2] },
        { name: 'Tiny', type: 'ignore', box_2d: [0.1, 0.1, 0.11, 0.11] },
      ],
    });

    const zones = parseDetectedZonesJson(raw, 99);
    expect(zones).toHaveLength(2);
    expect(zones[0]?.name).toBe('Chair');
    expect(zones[1]?.name).toBe('Chair 2');
  });

  it('returns empty list on invalid JSON', () => {
    expect(parseDetectedZonesJson('not json')).toEqual([]);
  });
});

describe('parseImageDataUrl', () => {
  it('parses base64 JPEG data URLs', () => {
    expect(parseImageDataUrl('data:image/jpeg;base64,abc123==')).toEqual({
      mimeType: 'image/jpeg',
      base64: 'abc123==',
    });
    expect(parseImageDataUrl('https://example.com/foo.jpg')).toBeNull();
  });
});

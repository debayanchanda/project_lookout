import { AppError } from './errors';

export const MAX_ALERT_IMAGE_BYTES = 102_400; // 100 KiB
export const MAX_ALERT_IMAGE_DIMENSION = 512;

const DATA_URL_PREFIX = /^data:image\/jpeg;base64,/i;
const STRICT_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export interface ValidatedJpeg {
  buffer: Buffer;
  bytes: number;
  width?: number;
  height?: number;
}

/**
 * Parses JPEG SOF0/SOF1/SOF2 markers to extract width & height if present.
 * Returns null if no SOF frame header is found.
 */
export function parseJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return null;
  }

  let offset = 2;
  while (offset + 1 < buf.length) {
    // Skip any fill 0xFF bytes before marker
    while (offset < buf.length && buf[offset] === 0xff) {
      offset++;
    }
    if (offset >= buf.length) break;

    const marker = buf[offset];
    offset++;

    // EOI or SOS (entropy-coded data follows SOS)
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }

    // Standalone markers without length field (RST0..RST7, SOI, TEM)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }

    if (offset + 2 > buf.length) break;
    const segmentLen = buf.readUInt16BE(offset);
    if (segmentLen < 2 || offset + segmentLen > buf.length) {
      break;
    }

    // SOF0 (Baseline), SOF1 (Extended Sequential), SOF2 (Progressive)
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (segmentLen >= 7 && offset + 7 <= buf.length) {
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        return { width, height };
      }
      break;
    }

    offset += segmentLen;
  }

  return null;
}

/**
 * Decodes and validates a base64-encoded JPEG alert image per §29.3 & storage.rules:
 *  - valid base64 (optionally with data:image/jpeg;base64, prefix)
 *  - byte length > 0 and <= 102400 (100 KiB)
 *  - actual JPEG SOI magic header (0xFF 0xD8 0xFF)
 *  - actual JPEG EOI trailer (0xFF 0xD9)
 *  - if SOF dimensions are present, width & height are 1..512 px
 */
export function decodeAndValidateAlertJpeg(imageBase64: unknown): ValidatedJpeg {
  if (typeof imageBase64 !== 'string') {
    throw new AppError('invalid-argument', 'imageBase64 must be a string.');
  }

  const stripped = imageBase64.trim().replace(DATA_URL_PREFIX, '').replace(/\s+/g, '');
  if (stripped.length === 0 || stripped.length % 4 !== 0 || !STRICT_BASE64.test(stripped)) {
    throw new AppError('invalid-argument', 'Invalid base64 image encoding.');
  }

  // Fast pre-check before allocating oversized buffers (~1.37x base64 overhead)
  const estimatedBytes = Math.floor((stripped.length * 3) / 4);
  if (estimatedBytes > MAX_ALERT_IMAGE_BYTES + 4) {
    throw new AppError(
      'invalid-argument',
      `Alert image exceeds maximum size of ${MAX_ALERT_IMAGE_BYTES} bytes.`,
    );
  }

  const buffer = Buffer.from(stripped, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_ALERT_IMAGE_BYTES) {
    throw new AppError(
      'invalid-argument',
      `Alert image must be between 1 and ${MAX_ALERT_IMAGE_BYTES} bytes.`,
    );
  }

  // Validate JPEG SOI + first marker byte (0xFF 0xD8 0xFF) and EOI (0xFF 0xD9)
  const hasJpegHeader =
    buffer.length >= 5 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const hasJpegEoi =
    buffer.length >= 5 &&
    buffer[buffer.length - 2] === 0xff &&
    buffer[buffer.length - 1] === 0xd9;

  if (!hasJpegHeader || !hasJpegEoi) {
    throw new AppError('invalid-argument', 'Alert image must be a valid JPEG.');
  }

  const dims = parseJpegDimensions(buffer);
  if (dims) {
    if (
      dims.width <= 0 ||
      dims.height <= 0 ||
      dims.width > MAX_ALERT_IMAGE_DIMENSION ||
      dims.height > MAX_ALERT_IMAGE_DIMENSION
    ) {
      throw new AppError(
        'invalid-argument',
        `Alert image dimensions must be at most ${MAX_ALERT_IMAGE_DIMENSION}px on each side.`,
      );
    }
    return { buffer, bytes: buffer.length, width: dims.width, height: dims.height };
  }

  return { buffer, bytes: buffer.length };
}

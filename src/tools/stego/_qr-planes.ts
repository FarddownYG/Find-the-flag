/**
 * QR codes hidden in a bit plane: keep one bit of one channel (blue bit 0, say), draw it black
 * and white and scan that. A code written into the least significant bits is invisible in the
 * picture but plain in its plane. Shared by the QR tool and the image analysis.
 */
import type { RgbaImage } from '../../core/types';
import { bitPlaneImage, hasAlpha, planeStats } from './_pixels';
import { type QrHit, scanQrQuick } from './_qr-scan';

export const CHANNEL_LETTERS = ['R', 'G', 'B', 'A'] as const;

export interface PlaneQrHit {
  channel: number;
  bit: number;
  hit: QrHit;
  plane: RgbaImage;
}

export interface PlaneScanOptions {
  bits?: number[];
  /**
   * Skip planes whose neighbouring pixels agree less than this (0.5 = pure noise). 0 scans every
   * plane that is not flat.
   */
  minAgree?: number;
}

/** Scan the bit planes of R, G, B (and A when not opaque). One entry per distinct payload. */
export function scanQrPlanes(img: RgbaImage, opts: PlaneScanOptions = {}): PlaneQrHit[] {
  const bits = opts.bits ?? [0, 1, 2, 3, 4, 5, 6, 7];
  const minAgree = opts.minAgree ?? 0;
  const channels = hasAlpha(img) ? [0, 1, 2, 3] : [0, 1, 2];
  const seen = new Set<string>();
  const out: PlaneQrHit[] = [];
  for (const bit of bits) {
    for (const channel of channels) {
      const stats = planeStats(img, channel, bit);
      if (stats.ones < 0.002 || stats.ones > 0.998) continue; // flat: nothing written
      if (stats.agree < minAgree) continue;
      const plane = bitPlaneImage(img, channel, bit);
      for (const hit of scanQrQuick(plane, 2).hits) {
        const key = hit.code.binaryData.join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ channel, bit, hit, plane });
      }
    }
  }
  return out;
}

/** "blue bit 0" style label, from a translated channel name. */
export const planeKey = (h: PlaneQrHit): string => `${CHANNEL_LETTERS[h.channel]}${h.bit}`;

/**
 * Decodes a PNG to pixels, so screenshots are compared as pictures.
 *
 * The encoder is free to choose filters and compression, so the inflated bytes are
 * not the image: each scanline carries a filter type whose reversal depends on the
 * row above. `docs/testing/agent-scenario-generator.md` requires a golden screenshot,
 * and a comparison that used the encoded stream would call two runs of the same
 * picture different and treat a real change as noise.
 */

import { inflateSync } from "node:zlib";

/** One decoded image: RGBA samples, row by row. */
export interface DecodedImage {
  width: number;
  height: number;
  /** Four samples per pixel, `width * height * 4` bytes. */
  pixels: Buffer;
}

/**
 * Decodes an 8-bit non-interlaced PNG.
 *
 * That is what the browser lane produces: `page.screenshot` writes RGBA at the
 * viewport's size. Other forms are rejected rather than guessed at, because a decoder
 * that guessed would compare pictures it does not understand.
 */
export function decodePng(png: Buffer): DecodedImage {
  if (png.subarray(1, 4).toString("latin1") !== "PNG") throw new Error("not a PNG");
  let offset = 8;
  let header: { width: number; height: number; depth: number; colorType: number; interlace: number } | undefined;
  const parts: Buffer[] = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString("latin1");
    const body = png.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        depth: body.readUInt8(8),
        colorType: body.readUInt8(9),
        interlace: body.readUInt8(12),
      };
    } else if (type === "IDAT") {
      parts.push(body);
    }
    offset += 12 + length;
  }
  if (header === undefined) throw new Error("PNG has no header");
  if (header.depth !== 8) throw new Error(`unsupported PNG bit depth ${String(header.depth)}`);
  if (header.interlace !== 0) throw new Error("unsupported interlaced PNG");
  // 6 is RGBA and 2 is RGB; both are decoded, and RGB is widened to RGBA so a
  // comparison does not depend on which the encoder chose.
  const channels = header.colorType === 6 ? 4 : header.colorType === 2 ? 3 : undefined;
  if (channels === undefined) throw new Error(`unsupported PNG colour type ${String(header.colorType)}`);

  const raw = inflateSync(Buffer.concat(parts));
  const stride = header.width * channels;
  if (raw.length !== header.height * (stride + 1)) throw new Error("PNG scanline length does not match its header");

  const rows: Buffer[] = [];
  for (let row = 0; row < header.height; row += 1) {
    const start = row * (stride + 1);
    const filter = raw[start]!;
    const line = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    const above = rows[row - 1];
    for (let index = 0; index < line.length; index += 1) {
      const left = index >= channels ? line[index - channels]! : 0;
      const up = above === undefined ? 0 : above[index]!;
      const upLeft = above === undefined || index < channels ? 0 : above[index - channels]!;
      // The five filters PNG defines, applied in reverse.
      switch (filter) {
        case 0: break;
        case 1: line[index] = (line[index]! + left) & 0xff; break;
        case 2: line[index] = (line[index]! + up) & 0xff; break;
        case 3: line[index] = (line[index]! + ((left + up) >> 1)) & 0xff; break;
        case 4: line[index] = (line[index]! + paeth(left, up, upLeft)) & 0xff; break;
        default: throw new Error(`unknown PNG filter ${String(filter)}`);
      }
    }
    rows.push(line);
  }

  const pixels = Buffer.alloc(header.width * header.height * 4);
  for (let row = 0; row < header.height; row += 1) {
    const line = rows[row]!;
    for (let column = 0; column < header.width; column += 1) {
      const from = column * channels;
      const to = (row * header.width + column) * 4;
      pixels[to] = line[from]!;
      pixels[to + 1] = line[from + 1]!;
      pixels[to + 2] = line[from + 2]!;
      pixels[to + 3] = channels === 4 ? line[from + 3]! : 0xff;
    }
  }
  return { width: header.width, height: header.height, pixels };
}

/** The PNG Paeth predictor, which names the neighbour closest to `left + up - upLeft`. */
function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const toLeft = Math.abs(estimate - left);
  const toUp = Math.abs(estimate - up);
  const toUpLeft = Math.abs(estimate - upLeft);
  if (toLeft <= toUp && toLeft <= toUpLeft) return left;
  if (toUp <= toUpLeft) return up;
  return upLeft;
}

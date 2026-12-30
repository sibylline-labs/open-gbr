/**
 * Pure zero-Node ISO/IEC 24778 Full-Range Aztec 2D barcode encoder, pixel-level Reed-Solomon
 * verifier/decoder, and watermarked RSPS3001 / RSPS3030 SVG renderer.
 *
 * Follows RSPS3001 v03-00 §2.1–§2.3 (Full Aztec 7-layer 45×45 or 8-layer 49×49 with >=23%
 * Reed-Solomon error correction) and RSPS3030 Appendix B non-live test colour values
 * (`#FC3AE5` magenta modules on `#FFFFFF` white with `#FFC0CB` pink chrome and mandatory
 * `TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL` watermark).
 */

import { fn as heraFn } from "@sibylline-labs/hera/core";
import {
  RSPS3001_BARCODE_LENGTH,
  Rsps3001Error,
  TEST_ISSUING_SYSTEM_ID,
  TEST_UNACCREDITED_WATERMARK_BANNER,
} from "./rsps3001.ts";

// ---------------------------------------------------------------------------
// ISO/IEC 24778 Galois Field & Reed-Solomon Arithmetic
// ---------------------------------------------------------------------------

interface GaloisField {
  readonly size: number;
  readonly exp: Uint16Array;
  readonly log: Uint16Array;
}

const GF_CACHE = new Map<number, GaloisField>();

function getGaloisField(primitive: number, size: number): GaloisField {
  const cached = GF_CACHE.get(primitive);
  if (cached) return cached;
  const exp = new Uint16Array(size);
  const log = new Uint16Array(size);
  let x = 1;
  for (let i = 0; i < size; i++) {
    exp[i] = x;
    x <<= 1;
    if (x >= size) {
      x ^= primitive;
      x &= size - 1;
    }
  }
  for (let i = 0; i < size - 1; i++) {
    log[exp[i]!] = i;
  }
  const gf: GaloisField = { size, exp, log };
  GF_CACHE.set(primitive, gf);
  return gf;
}

function gfMul(gf: GaloisField, a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return gf.exp[(gf.log[a]! + gf.log[b]!) % (gf.size - 1)]!;
}

/** ISO/IEC 24778 Reed-Solomon encoder (generator roots alpha^1 .. alpha^ecCount). */
function reedSolomonEncode(
  data: readonly number[],
  ecCount: number,
  primitive: number,
  fieldSize: number,
): number[] {
  const gf = getGaloisField(primitive, fieldSize);
  let gen = [1];
  for (let i = 1; i <= ecCount; i++) {
    const root = gf.exp[i % (fieldSize - 1)]!;
    const next = Array.from({ length: gen.length + 1 }, () => 0);
    for (let j = 0; j < gen.length; j++) {
      next[j] = next[j]! ^ gen[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(gf, gen[j]!, root);
    }
    gen = next;
  }

  const rem = Array.from({ length: ecCount }, () => 0);
  for (const sym of data) {
    const factor = sym ^ rem[0]!;
    for (let j = 0; j < ecCount - 1; j++) {
      rem[j] = rem[j + 1]! ^ gfMul(gf, gen[j + 1]!, factor);
    }
    rem[ecCount - 1] = gfMul(gf, gen[ecCount]!, factor);
  }
  return [...data, ...rem];
}

/** Evaluates all `ecCount` Reed-Solomon syndromes C(alpha^1)..C(alpha^ecCount); all 0 iff valid. */
function reedSolomonSyndromes(
  codewords: readonly number[],
  ecCount: number,
  primitive: number,
  fieldSize: number,
): number[] {
  const gf = getGaloisField(primitive, fieldSize);
  const syndromes: number[] = [];
  for (let i = 1; i <= ecCount; i++) {
    const root = gf.exp[i % (fieldSize - 1)]!;
    let acc = 0;
    for (const cw of codewords) {
      acc = gfMul(gf, acc, root) ^ cw;
    }
    syndromes.push(acc);
  }
  return syndromes;
}

// ---------------------------------------------------------------------------
// ISO/IEC 24778 Bit-Stream Compaction (Upper / Digit / Byte Modes)
// ---------------------------------------------------------------------------

const UPPER_CHARS = " ABCDEFGHIJKLMNOPQRSTUVWXYZ"; // index 0 -> code 1 (space), A -> 2 .. Z -> 27
const DIGIT_CHARS = " 0123456789,."; // space -> 1, '0' -> 2 .. '9' -> 11, ',' -> 12, '.' -> 13

function pushBits(bits: number[], value: number, count: number): void {
  for (let i = count - 1; i >= 0; i--) {
    bits.push((value >>> i) & 1);
  }
}

/**
 * Compacts an ISO-8859-1 string into an ISO/IEC 24778 Aztec data bitstream using Upper (5-bit),
 * Digit (4-bit), and Byte-shift (8-bit) encoding. Optimised for RSPS3001 uppercase+digit strings.
 */
function encodeAztecDataBits(text: string): number[] {
  const bits: number[] = [];
  let mode: "upper" | "digit" = "upper";
  let i = 0;

  while (i < text.length) {
    const ch = text[i]!;
    const upperIdx = UPPER_CHARS.indexOf(ch);
    const digitIdx = DIGIT_CHARS.indexOf(ch);

    if (mode === "upper") {
      if (upperIdx !== -1) {
        pushBits(bits, upperIdx + 1, 5);
        i++;
        continue;
      }
      if (digitIdx !== -1) {
        // Count consecutive digits to decide whether latching to Digit saves bits
        let runEnd = i;
        while (runEnd < text.length && DIGIT_CHARS.indexOf(text[runEnd]!) !== -1) {
          runEnd++;
        }
        // Latch to Digit (code 30 = 11110)
        pushBits(bits, 30, 5);
        mode = "digit";
        for (let k = i; k < runEnd; k++) {
          pushBits(bits, DIGIT_CHARS.indexOf(text[k]!) + 1, 4);
        }
        i = runEnd;
        // Return to Upper immediately if next char is Upper (code 14 = 1110)
        if (i < text.length && UPPER_CHARS.indexOf(text[i]!) !== -1) {
          pushBits(bits, 14, 4);
          mode = "upper";
        }
        continue;
      }
      // Byte shift (code 31 = 11111) for non-Upper/non-Digit ISO-8859-1 characters
      const run: number[] = [];
      while (
        i < text.length &&
        UPPER_CHARS.indexOf(text[i]!) === -1 &&
        DIGIT_CHARS.indexOf(text[i]!) === -1 &&
        run.length < 31
      ) {
        run.push(text.charCodeAt(i) & 0xff);
        i++;
      }
      pushBits(bits, 31, 5);
      pushBits(bits, run.length, 5);
      for (const b of run) pushBits(bits, b, 8);
    } else {
      // mode === "digit"
      if (digitIdx !== -1) {
        pushBits(bits, digitIdx + 1, 4);
        i++;
        continue;
      }
      // Latch back to Upper (code 14 = 1110)
      pushBits(bits, 14, 4);
      mode = "upper";
    }
  }
  return bits;
}

/** Decodes an ISO/IEC 24778 unstuffed bitstream back to ISO-8859-1 text (inverse of above). */
function decodeAztecDataBits(bits: readonly number[]): string {
  let pos = 0;
  let mode: "upper" | "digit" = "upper";
  let out = "";

  const read = (count: number): number | null => {
    if (pos + count > bits.length) return null;
    let v = 0;
    for (let i = 0; i < count; i++) v = (v << 1) | bits[pos++]!;
    return v;
  };

  while (pos < bits.length) {
    if (mode === "upper") {
      const code = read(5);
      if (code === null) break;
      if (code === 0) break; // P/S unused in our stream
      if (code >= 1 && code <= 27) {
        out += UPPER_CHARS[code - 1]!;
      } else if (code === 30) {
        mode = "digit";
      } else if (code === 31) {
        const len = read(5);
        if (len === null || len === 0) break;
        for (let k = 0; k < len; k++) {
          const byte = read(8);
          if (byte === null) break;
          out += String.fromCharCode(byte);
        }
      } else {
        break; // padding bits
      }
    } else {
      const code = read(4);
      if (code === null) break;
      if (code >= 1 && code <= 13) {
        out += DIGIT_CHARS[code - 1]!;
      } else if (code === 14) {
        mode = "upper";
      } else {
        break; // padding bits
      }
    }
  }
  return out;
}

function stuffBits(rawBits: readonly number[], wordSize: number): number[] {
  const out: number[] = [];
  const mask = (1 << wordSize) - 2; // top wordSize - 1 bits
  let i = 0;
  while (i < rawBits.length) {
    let word = 0;
    for (let j = 0; j < wordSize; j++) {
      const bit = i + j < rawBits.length ? rawBits[i + j]! : 1;
      word = (word << 1) | bit;
    }
    if ((word & mask) === mask) {
      pushBits(out, word & mask, wordSize); // forces LSB = 0
      i += wordSize - 1;
    } else if ((word & mask) === 0) {
      pushBits(out, (word & mask) | 1, wordSize); // forces LSB = 1
      i += wordSize - 1;
    } else {
      pushBits(out, word, wordSize);
      i += wordSize;
    }
  }
  return out;
}

function unstuffCodewords(dataCodewords: readonly number[], wordSize: number): number[] {
  const bits: number[] = [];
  const mask = (1 << wordSize) - 2;
  for (const cw of dataCodewords) {
    const top = cw & mask;
    if (top === 0 || top === mask) {
      // Stuffed codeword: drop LSB
      for (let b = wordSize - 1; b >= 1; b--) {
        bits.push((cw >>> b) & 1);
      }
    } else {
      for (let b = wordSize - 1; b >= 0; b--) {
        bits.push((cw >>> b) & 1);
      }
    }
  }
  return bits;
}

function wordSizeForLayers(layers: number): { readonly wordSize: number; readonly primitive: number } {
  if (layers <= 2) return { wordSize: 6, primitive: 0x43 };
  if (layers <= 8) return { wordSize: 8, primitive: 0x12d };
  if (layers <= 22) return { wordSize: 10, primitive: 0x409 };
  return { wordSize: 12, primitive: 0x1069 };
}

function totalBitsInFullLayers(layers: number): number {
  return (112 + 16 * layers) * layers;
}

function buildAlignmentMap(layers: number): {
  readonly baseMatrixSize: number;
  readonly matrixSize: number;
  readonly map: Int16Array;
} {
  const baseMatrixSize = 14 + 4 * layers;
  const origCenter = baseMatrixSize / 2;
  const matrixSize = baseMatrixSize + 1 + 2 * Math.floor((origCenter - 1) / 15);
  const map = new Int16Array(baseMatrixSize);
  for (let i = 0; i < origCenter; i++) {
    const newOffset = i + Math.floor(i / 15);
    map[origCenter - i - 1] = Math.floor(matrixSize / 2) - newOffset - 1;
    map[origCenter + i] = Math.floor(matrixSize / 2) + newOffset + 1;
  }
  return { baseMatrixSize, matrixSize, map };
}

// ---------------------------------------------------------------------------
// Public Aztec Matrix Types, Encoder & Pixel-Level Verifier
// ---------------------------------------------------------------------------

export interface AztecSymbol {
  readonly size: number;
  readonly layers: number;
  readonly wordSize: number;
  readonly dataCodewords: number;
  readonly totalCodewords: number;
  readonly ecCodewords: number;
  readonly ecPercent: number;
  readonly matrix: readonly (readonly boolean[])[];
}

export interface AztecVerificationResult {
  readonly valid: boolean;
  readonly layers: number;
  readonly dataCodewords: number;
  readonly modeSyndromesZero: boolean;
  readonly dataSyndromesZero: boolean;
  readonly decodedText: string;
}

/**
 * Encodes an ASCII / ISO-8859-1 string into a genuine ISO/IEC 24778 Full-Range Aztec 2D
 * barcode matrix. With default `minEcPercent = 23`, a 233-char RSPS3001 Type 06 payload
 * encodes into a 7-layer (45×45) or 8-layer (49×49) symbol matching RSPS3001 §2.1–§2.3.
 */
export const encodeAztecMatrix = heraFn("Aztec.encodeMatrix")(function* (
  text: string,
  options?: { readonly minEcPercent?: number },
) {
  if (text.length === 0) {
    return yield* new Rsps3001Error({
      reasonCode: "aztec_empty_input",
      detail: "Aztec barcode content must not be empty",
    });
  }
  const minEcPercent = options?.minEcPercent ?? 23;
  const rawBits = encodeAztecDataBits(text);

  let chosenLayers = 0;
  let chosenWordSize = 8;
  let chosenPrimitive = 0x12d;
  let stuffedBits: number[] = [];
  let totalBits = 0;
  let totalCodewords = 0;
  let dataCodewords = 0;

  for (let layers = 1; layers <= 32; layers++) {
    const { wordSize, primitive } = wordSizeForLayers(layers);
    const candidateTotalBits = totalBitsInFullLayers(layers);
    const candidateTotalCw = Math.floor(candidateTotalBits / wordSize);
    const candidateStuffed = stuffBits(rawBits, wordSize);
    const neededDataCw = candidateStuffed.length / wordSize;
    // Reserve >= minEcPercent + 3 extra checkwords per ISO/IEC 24778 §7.3.1.1
    const minRequiredCw = Math.ceil((neededDataCw * 100) / (100 - minEcPercent)) + 3;
    if (candidateTotalCw >= minRequiredCw && neededDataCw <= 2048) {
      chosenLayers = layers;
      chosenWordSize = wordSize;
      chosenPrimitive = primitive;
      stuffedBits = candidateStuffed;
      totalBits = candidateTotalBits;
      totalCodewords = candidateTotalCw;
      dataCodewords = neededDataCw;
      break;
    }
  }

  if (chosenLayers === 0) {
    return yield* new Rsps3001Error({
      reasonCode: "aztec_payload_too_large",
      detail: `Payload of ${text.length} chars exceeds ISO/IEC 24778 Full Aztec capacity`,
    });
  }

  // Convert stuffed data bits to codewords & apply Reed-Solomon
  const dataWords: number[] = [];
  for (let i = 0; i < dataCodewords; i++) {
    let w = 0;
    for (let b = 0; b < chosenWordSize; b++) {
      w = (w << 1) | stuffedBits[i * chosenWordSize + b]!;
    }
    dataWords.push(w);
  }
  const ecCodewords = totalCodewords - dataCodewords;
  const fullCodewords = reedSolomonEncode(
    dataWords,
    ecCodewords,
    chosenPrimitive,
    1 << chosenWordSize,
  );

  // Build message bit vector (prefixed with leading unused alignment bits so data ends flush)
  const leadingZeroBits = totalBits % chosenWordSize;
  const messageBits = new Uint8Array(totalBits);
  let bitPos = leadingZeroBits;
  for (const cw of fullCodewords) {
    for (let b = chosenWordSize - 1; b >= 0; b--) {
      messageBits[bitPos++] = (cw >>> b) & 1;
    }
  }

  // Build 40-bit Full Aztec mode message: 5-bit (layers-1) || 11-bit (dataCodewords-1) -> 4 GF(16) + 6 RS
  const modeBits16 = ((chosenLayers - 1) << 11) | (dataCodewords - 1);
  const modeData4 = [
    (modeBits16 >>> 12) & 0xf,
    (modeBits16 >>> 8) & 0xf,
    (modeBits16 >>> 4) & 0xf,
    modeBits16 & 0xf,
  ];
  const modeCodewords10 = reedSolomonEncode(modeData4, 6, 0x13, 16);
  const modeBits40 = new Uint8Array(40);
  for (let i = 0; i < 10; i++) {
    const nib = modeCodewords10[i]!;
    modeBits40[i * 4] = (nib >>> 3) & 1;
    modeBits40[i * 4 + 1] = (nib >>> 2) & 1;
    modeBits40[i * 4 + 2] = (nib >>> 1) & 1;
    modeBits40[i * 4 + 3] = nib & 1;
  }

  // Allocate matrix & draw reference grid, bullseye, orientation marks, mode message, and data layers
  const { baseMatrixSize, matrixSize, map } = buildAlignmentMap(chosenLayers);
  const center = Math.floor(matrixSize / 2);
  const grid: boolean[][] = Array.from({ length: matrixSize }, () =>
    Array.from({ length: matrixSize }, () => false),
  );

  // 1. Reference grid lines every 16 modules from center
  for (let i = 0; i < matrixSize; i += 2) {
    for (let j = center % 16; j < matrixSize; j += 16) {
      grid[i]![j] = true;
      grid[j]![i] = true;
    }
  }

  // 2. Concentric Full Aztec bullseye (rings 0..6: dark at 0, 2, 4, 6; light at 1, 3, 5)
  for (let r = center - 6; r <= center + 6; r++) {
    for (let c = center - 6; c <= center + 6; c++) {
      const ring = Math.max(Math.abs(r - center), Math.abs(c - center));
      grid[r]![c] = ring % 2 === 0;
    }
  }

  // 3. Orientation marks at the 4 corners of Ring 7 (top-left 3, top-right 2, bottom-right 1, bottom-left 0)
  // Clear Ring 7 first
  for (let d = -7; d <= 7; d++) {
    grid[center - 7]![center + d] = false;
    grid[center + 7]![center + d] = false;
    grid[center + d]![center - 7] = false;
    grid[center + d]![center + 7] = false;
  }
  // Restore reference grid at Ring 7 center pixels (center, center±7) and (center±7, center) -> light because 7 is odd
  // Top-left corner (3 dark modules)
  grid[center - 7]![center - 7] = true;
  grid[center - 7]![center - 6] = true;
  grid[center - 6]![center - 7] = true;
  // Top-right corner (2 dark modules)
  grid[center - 7]![center + 7] = true;
  grid[center - 6]![center + 7] = true;
  // Bottom-right corner (1 dark module)
  grid[center + 6]![center + 7] = true;

  // 4. 40-bit Mode Message around Ring 7 (10 bits per side, skipping reference center pixel)
  for (let i = 0; i < 10; i++) {
    const offset = i < 5 ? i - 5 : i - 4; // -5..-1, +1..+5
    // Top side (left to right)
    grid[center - 7]![center + offset] = modeBits40[i] === 1;
    // Right side (top to bottom)
    grid[center + offset]![center + 7] = modeBits40[10 + i] === 1;
    // Bottom side (right to left)
    grid[center + 7]![center - offset] = modeBits40[20 + i] === 1;
    // Left side (bottom to top)
    grid[center - offset]![center - 7] = modeBits40[30 + i] === 1;
  }

  // 5. Spiral data layers (outermost to innermost, 2-module-wide strips, down the left side and on anticlockwise)
  let rowOffset = 0;
  for (let i = 0; i < chosenLayers; i++) {
    const rowSize = (chosenLayers - i) * 4 + 12;
    const low = i * 2;
    for (let j = 0; j < rowSize; j++) {
      const colOffset = j * 2;
      for (let k = 0; k < 2; k++) {
        // Left side, downwards
        if (messageBits[rowOffset + colOffset + k] === 1) {
          grid[map[low + j]!]![map[low + k]!] = true;
        }
        // Bottom side, rightwards
        if (messageBits[rowOffset + rowSize * 2 + colOffset + k] === 1) {
          grid[map[baseMatrixSize - 1 - low - k]!]![map[low + j]!] = true;
        }
        // Right side, upwards
        if (messageBits[rowOffset + rowSize * 4 + colOffset + k] === 1) {
          grid[map[baseMatrixSize - 1 - low - j]!]![map[baseMatrixSize - 1 - low - k]!] = true;
        }
        // Top side, leftwards
        if (messageBits[rowOffset + rowSize * 6 + colOffset + k] === 1) {
          grid[map[low + k]!]![map[baseMatrixSize - 1 - low - j]!] = true;
        }
      }
    }
    rowOffset += rowSize * 8;
  }

  return {
    size: matrixSize,
    layers: chosenLayers,
    wordSize: chosenWordSize,
    dataCodewords,
    totalCodewords,
    ecCodewords,
    ecPercent: Math.floor((ecCodewords * 100) / totalCodewords),
    matrix: grid,
  } satisfies AztecSymbol;
});

/**
 * Independently reads an `AztecSymbol` matrix at the pixel level, verifies both GF(16) mode
 * message and GF(2^w) data Reed-Solomon syndromes equal zero, and decodes the payload text.
 */
export function verifyAztecSymbolIntegrity(symbol: AztecSymbol): AztecVerificationResult {
  const { size, matrix } = symbol;
  const center = Math.floor(size / 2);

  // 1. Read 40-bit mode message directly from Ring 7 pixels
  const modeBits40 = new Uint8Array(40);
  for (let i = 0; i < 10; i++) {
    const offset = i < 5 ? i - 5 : i - 4;
    modeBits40[i] = matrix[center - 7]?.[center + offset] ? 1 : 0;
    modeBits40[10 + i] = matrix[center + offset]?.[center + 7] ? 1 : 0;
    modeBits40[20 + i] = matrix[center + 7]?.[center - offset] ? 1 : 0;
    modeBits40[30 + i] = matrix[center - offset]?.[center - 7] ? 1 : 0;
  }
  const modeCodewords: number[] = [];
  for (let i = 0; i < 10; i++) {
    modeCodewords.push(
      (modeBits40[i * 4]! << 3) |
        (modeBits40[i * 4 + 1]! << 2) |
        (modeBits40[i * 4 + 2]! << 1) |
        modeBits40[i * 4 + 3]!,
    );
  }
  const modeSyndromesZero = reedSolomonSyndromes(modeCodewords, 6, 0x13, 16).every((s) => s === 0);

  const modeVal16 =
    (modeCodewords[0]! << 12) |
    (modeCodewords[1]! << 8) |
    (modeCodewords[2]! << 4) |
    modeCodewords[3]!;
  const layers = ((modeVal16 >>> 11) & 0x1f) + 1;
  const dataCodewords = (modeVal16 & 0x7ff) + 1;

  // 2. Read spiral data layer pixels directly from the matrix
  const { baseMatrixSize, map } = buildAlignmentMap(layers);
  const totalBits = totalBitsInFullLayers(layers);
  const rawMessageBits = new Uint8Array(totalBits);
  let rowOffset = 0;
  for (let i = 0; i < layers; i++) {
    const rowSize = (layers - i) * 4 + 12;
    const low = i * 2;
    for (let j = 0; j < rowSize; j++) {
      const colOffset = j * 2;
      for (let k = 0; k < 2; k++) {
        rawMessageBits[rowOffset + colOffset + k] = matrix[map[low + j]!]?.[map[low + k]!] ? 1 : 0;
        rawMessageBits[rowOffset + rowSize * 2 + colOffset + k] =
          matrix[map[baseMatrixSize - 1 - low - k]!]?.[map[low + j]!] ? 1 : 0;
        rawMessageBits[rowOffset + rowSize * 4 + colOffset + k] =
          matrix[map[baseMatrixSize - 1 - low - j]!]?.[map[baseMatrixSize - 1 - low - k]!] ? 1 : 0;
        rawMessageBits[rowOffset + rowSize * 6 + colOffset + k] =
          matrix[map[low + k]!]?.[map[baseMatrixSize - 1 - low - j]!] ? 1 : 0;
      }
    }
    rowOffset += rowSize * 8;
  }

  // 3. Reconstruct codewords & check GF(2^w) Reed-Solomon syndromes
  const { wordSize, primitive } = wordSizeForLayers(layers);
  const totalCodewords = Math.floor(totalBits / wordSize);
  const ecCodewords = totalCodewords - dataCodewords;
  const leadingZeroBits = totalBits % wordSize;
  const codewords: number[] = [];
  for (let i = 0; i < totalCodewords; i++) {
    let cw = 0;
    for (let b = 0; b < wordSize; b++) {
      cw = (cw << 1) | rawMessageBits[leadingZeroBits + i * wordSize + b]!;
    }
    codewords.push(cw);
  }
  const dataSyndromesZero =
    ecCodewords > 0 &&
    reedSolomonSyndromes(codewords, ecCodewords, primitive, 1 << wordSize).every((s) => s === 0);

  const unstuffedBits = unstuffCodewords(codewords.slice(0, dataCodewords), wordSize);
  const decodedText = decodeAztecDataBits(unstuffedBits);

  return {
    valid: modeSyndromesZero && dataSyndromesZero,
    layers,
    dataCodewords,
    modeSyndromesZero,
    dataSyndromesZero,
    decodedText,
  };
}

// ---------------------------------------------------------------------------
// Watermarked RSPS3001 Aztec SVG Renderer
// ---------------------------------------------------------------------------

/** Each unbroken run of dark modules in a row, from its first column to the one after its last. */
export function aztecRuns(symbol: AztecSymbol): readonly { readonly row: number; readonly from: number; readonly to: number }[] {
  const runs: { row: number; from: number; to: number }[] = [];
  symbol.matrix.forEach((cells, row) => {
    for (let at = 0; at < cells.length; at++) {
      if (!cells[at]) continue;
      const from = at;
      while (cells[at]) at++;
      runs.push({ row, from, to: at });
    }
  });
  return runs;
}

/** The symbol alone on its background, for a page that draws its own ticket around it. */
export function renderAztecSymbolSvg(symbol: AztecSymbol, ink: string, background: string): string {
  const path = aztecRuns(symbol).map(({ row, from, to }) => `M${from} ${row}h${to - from}v1h-${to - from}z`).join("");
  const side = symbol.size + 4;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${side} ${side}" width="${side * 4}" height="${side * 4}" shape-rendering="crispEdges">` +
    `<rect x="-2" y="-2" width="${side}" height="${side}" fill="${background}"/><path d="${path}" fill="${ink}"/></svg>`
  );
}

export interface RenderAztecSvgInput {
  /** 233+ char RSPS3001 Type 06 barcode string. */
  readonly barcode: string;
  /** 11-char UTN (must start with `ZZ` when unaccredited). */
  readonly utn: string;
  /** 2-char IssuingSystemID (must be `ZZ` when unaccredited). */
  readonly issuingSystemId: string;
  /** Defaults to `false` (unaccredited reference mode). */
  readonly isAccredited?: boolean;
  /** SVG module pixel size (default `4`). */
  readonly modulePx?: number;
}

export interface RenderedAztecSvg {
  readonly svg: string;
  readonly symbol: AztecSymbol;
  readonly utn: string;
  readonly watermark: typeof TEST_UNACCREDITED_WATERMARK_BANNER | null;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Renders a crisp, single-path ISO/IEC 24778 Full Aztec SVG for an RSPS3001 Type 06 barcode.
 * Unaccredited test barcodes ALWAYS render with RSPS3030 Appendix B non-live pink/magenta
 * styling (`#FFC0CB` chrome, `#FC3AE5` modules on `#FFFFFF` white) and prominent
 * `TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL` top & bottom banners clear of the quiet zone.
 */
export const renderRsps3001AztecSvg = heraFn("Aztec.renderRsps3001Svg")(function* (
  input: RenderAztecSvgInput,
) {
  const isAccredited = input.isAccredited ?? false;
  const issuer = input.issuingSystemId.toUpperCase();
  const utn = input.utn.toUpperCase();

  if (input.barcode.length < RSPS3001_BARCODE_LENGTH || !input.barcode.startsWith("06")) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_barcode_length",
      detail: `Aztec SVG requires an RSPS3001 Type 06 barcode of at least ${RSPS3001_BARCODE_LENGTH} chars`,
    });
  }
  if (!isAccredited && (issuer !== TEST_ISSUING_SYSTEM_ID || !utn.startsWith(TEST_ISSUING_SYSTEM_ID))) {
    return yield* new Rsps3001Error({
      reasonCode: "unaccredited_issuer_forbidden",
      detail: `Unaccredited Aztec SVG refuses IssuingSystemID "${issuer}"; only "${TEST_ISSUING_SYSTEM_ID}" is permitted`,
    });
  }

  const symbol = yield* encodeAztecMatrix(input.barcode, { minEcPercent: 23 });
  const modulePx = Math.max(2, Math.trunc(input.modulePx ?? 4));
  const quietModules = 2;
  const qrBoxPx = (symbol.size + quietModules * 2) * modulePx;
  const padX = 24;
  const bannerHeight = isAccredited ? 0 : 28;
  const footerHeight = isAccredited ? 28 : 54;
  const width = Math.max(qrBoxPx + padX * 2, 340);
  const height = bannerHeight + qrBoxPx + footerHeight + 24;
  const qrX = Math.floor((width - qrBoxPx) / 2);
  const qrY = bannerHeight + 12;

  // Compact single SVG path for all dark modules
  const pathParts: string[] = [];
  const startX = qrX + quietModules * modulePx;
  const startY = qrY + quietModules * modulePx;
  for (let r = 0; r < symbol.size; r++) {
    const row = symbol.matrix[r]!;
    for (let c = 0; c < symbol.size; c++) {
      if (row[c]) {
        pathParts.push(`M${startX + c * modulePx} ${startY + r * modulePx}h${modulePx}v${modulePx}h-${modulePx}z`);
      }
    }
  }

  const bgFill = isAccredited ? "#FFF8F2" : "#FFC0CB"; // RSPS3030 Appendix B
  const moduleFill = isAccredited ? "#000000" : "#FC3AE5"; // RSPS3030 Appendix B footnote 6
  const borderStroke = "#8C8C8C";
  const watermark = isAccredited ? null : TEST_UNACCREDITED_WATERMARK_BANNER;

  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeXml(watermark ? `${watermark} — RSPS3001 Type 06 Aztec UTN ${utn}` : `RSPS3001 Type 06 Aztec UTN ${utn}`)}">`,
    `  <title>${escapeXml(watermark ? `${watermark} (${utn})` : `RSPS3001 Type 06 eTicket (${utn})`)}</title>`,
    `  <rect x="0" y="0" width="${width}" height="${height}" fill="${bgFill}" stroke="${borderStroke}" stroke-width="2" rx="8"/>`,
  ];

  if (watermark) {
    lines.push(
      `  <rect x="0" y="0" width="${width}" height="${bannerHeight}" fill="#9B004F"/>`,
      `  <text x="${width / 2}" y="18" text-anchor="middle" font-family="monospace, sans-serif" font-size="10" font-weight="700" fill="#FFFFFF">${escapeXml(watermark)}</text>`,
    );
  }

  lines.push(
    `  <rect x="${qrX}" y="${qrY}" width="${qrBoxPx}" height="${qrBoxPx}" fill="#FFFFFF" stroke="${borderStroke}" stroke-width="1"/>`,
    `  <path d="${pathParts.join("")}" fill="${moduleFill}"/>`,
    `  <text x="${width / 2}" y="${qrY + qrBoxPx + 20}" text-anchor="middle" font-family="monospace, sans-serif" font-size="13" font-weight="700" fill="#000000">${escapeXml(utn)}</text>`,
  );

  if (watermark) {
    lines.push(
      `  <text x="${width / 2}" y="${qrY + qrBoxPx + 38}" text-anchor="middle" font-family="monospace, sans-serif" font-size="9.5" font-weight="700" fill="#9B004F">SPECIMEN · ${escapeXml(watermark)}</text>`,
      `  <text x="${width / 2}" y="${qrY + qrBoxPx + 51}" text-anchor="middle" font-family="monospace, sans-serif" font-size="8.5" fill="#4A4A4A">RSPS3001 v03-00 Type 06 · ${symbol.layers}L ${symbol.size}x${symbol.size} · EC ${symbol.ecPercent}%</text>`,
    );
  }

  lines.push(`</svg>`);

  return {
    svg: lines.join("\n"),
    symbol,
    utn,
    watermark,
  } satisfies RenderedAztecSvg;
});

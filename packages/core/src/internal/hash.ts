/**
 * Pure, synchronous implementations of MD5, SHA-1, SHA-256, SHA-384 and
 * SHA-512 over UTF-8 strings, returning lower-case hex digests.
 *
 * @internal
 */

const encoder = new TextEncoder();
const utf8 = (text: string): Uint8Array => encoder.encode(text);

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (index) => index.toString(16).padStart(2, '0')).join('');

/** `0 … n - 1`. */
const range = (count: number): ReadonlyArray<number> =>
  Array.from({ length: count }, (_, index) => index);

/** The offsets of the `blockSize`-byte blocks of a padded message. */
const blocks = (bytes: Uint8Array, blockSize: number): ReadonlyArray<number> =>
  range(bytes.length / blockSize).map((bound) => bound * blockSize);

const pad = (msg: Uint8Array, blockSize: number, lengthBytes: number, littleEndian: boolean) => {
  const total = Math.ceil((msg.length + 1 + lengthBytes) / blockSize) * blockSize;
  const out = new Uint8Array(total);
  out.set(msg);
  out[msg.length] = 0x80;
  // The length in bits, as two 32-bit halves
  const view = new DataView(out.buffer);
  const high = Math.floor(msg.length / 2 ** 29);
  const low = msg.length * 8;
  const at = littleEndian ? total - lengthBytes : total - 8;
  view.setUint32(at, littleEndian ? low : high, littleEndian);
  view.setUint32(at + 4, littleEndian ? high : low, littleEndian);
  return out;
};

const rotl = (xValue: number, count: number) => (xValue << count) | (xValue >>> (32 - count));
const rotr = (xValue: number, count: number) => (xValue >>> count) | (xValue << (32 - count));

/** Each byte as two hex digits. */
const HEX_BYTES = range(256).map((byte) => byte.toString(16).padStart(2, '0'));

/** Big-endian 32-bit words of a digest, as hex. */
const hexWords = (words: ReadonlyArray<number>): string => {
  let out = '';
  for (const word of words) {
    out += HEX_BYTES[word >>> 24] ?? '';
    out += HEX_BYTES[(word >>> 16) & 0xff] ?? '';
    out += HEX_BYTES[(word >>> 8) & 0xff] ?? '';
    out += HEX_BYTES[word & 0xff] ?? '';
  }
  return out;
};

// --- MD5 ---------------------------------------------------------------------

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14,
  20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6,
  10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

/** One MD5 step: its index, constant, shift and message word. */
interface Md5Step {
  readonly i: number;
  readonly k: number;
  readonly s: number;
  readonly g: number;
}

const MD5_STEPS: ReadonlyArray<Md5Step> = MD5_S.map((start, index) => ({
  i: index,
  k: Math.floor(Math.abs(Math.sin(index + 1)) * 2 ** 32) | 0,
  s: start,
  g:
    index < 16
      ? index
      : index < 32
        ? (5 * index + 1) % 16
        : index < 48
          ? (3 * index + 5) % 16
          : (7 * index) % 16,
}));

export const md5 = (input: string): string => {
  const bytes = pad(utf8(input), 64, 8, true);
  let a0 = 0x67452301;
  let b0 = 0xefcdab89 | 0;
  let c0 = 0x98badcfe | 0;
  let d0 = 0x10325476;
  const view = new DataView(bytes.buffer);
  blocks(bytes, 64).forEach((off) => {
    let currentA0 = a0;
    let currentB0 = b0;
    let currentC0 = c0;
    let currentD0 = d0;
    MD5_STEPS.forEach(({ i: index, k: position, s: start, g: group }) => {
      const combined =
        index < 16
          ? (currentB0 & currentC0) | (~currentB0 & currentD0)
          : index < 32
            ? (currentD0 & currentB0) | (~currentD0 & currentC0)
            : index < 48
              ? currentB0 ^ currentC0 ^ currentD0
              : currentC0 ^ (currentB0 | ~currentD0);
      const tmp = currentD0;
      currentD0 = currentC0;
      currentC0 = currentB0;
      currentB0 =
        (currentB0 +
          rotl(
            (currentA0 + combined + position + (view.getUint32(off + group * 4, true) | 0)) | 0,
            start,
          )) |
        0;
      currentA0 = tmp;
    });
    a0 = (a0 + currentA0) | 0;
    b0 = (b0 + currentB0) | 0;
    c0 = (c0 + currentC0) | 0;
    d0 = (d0 + currentD0) | 0;
  });
  const out = new DataView(new ArrayBuffer(16));
  [a0, b0, c0, d0].forEach((xValue, index) => out.setUint32(index * 4, xValue >>> 0, true));
  return hex(new Uint8Array(out.buffer));
};

// --- SHA-1 -------------------------------------------------------------------

const ROUNDS_16 = range(16);
const SCHEDULE_80 = range(80).slice(16);
const SHA1_ROUNDS = range(80);

export const sha1 = (input: string): string => {
  const bytes = pad(utf8(input), 64, 8, false);
  let h0 = 0x67452301;
  let h1 = 0xefcdab89 | 0;
  let h2 = 0x98badcfe | 0;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0 | 0;
  const view = new DataView(bytes.buffer);
  // The message schedule, 80 words.
  const dataView = new DataView(new ArrayBuffer(80 * 4));
  const word = (index: number) => dataView.getInt32(index * 4);
  blocks(bytes, 64).forEach((off) => {
    ROUNDS_16.forEach((index) => dataView.setInt32(index * 4, view.getUint32(off + index * 4) | 0));
    SCHEDULE_80.forEach((index) =>
      dataView.setInt32(
        index * 4,
        rotl(word(index - 3) ^ word(index - 8) ^ word(index - 14) ^ word(index - 16), 1),
      ),
    );
    let currentH0 = h0;
    let currentH1 = h1;
    let currentH2 = h2;
    let currentH3 = h3;
    let currentH4 = h4;
    SHA1_ROUNDS.forEach((index) => {
      const firstCombined =
        index < 20
          ? (currentH1 & currentH2) | (~currentH1 & currentH3)
          : index < 40
            ? currentH1 ^ currentH2 ^ currentH3
            : index < 60
              ? (currentH1 & currentH2) | (currentH1 & currentH3) | (currentH2 & currentH3)
              : currentH1 ^ currentH2 ^ currentH3;
      const secondCombined =
        index < 20
          ? 0x5a827999
          : index < 40
            ? 0x6ed9eba1
            : index < 60
              ? 0x8f1bbcdc | 0
              : 0xca62c1d6 | 0;
      const thirdCombined =
        (rotl(currentH0, 5) + firstCombined + currentH4 + secondCombined + word(index)) | 0;
      currentH4 = currentH3;
      currentH3 = currentH2;
      currentH2 = rotl(currentH1, 30);
      currentH1 = currentH0;
      currentH0 = thirdCombined;
    });
    h0 = (h0 + currentH0) | 0;
    h1 = (h1 + currentH1) | 0;
    h2 = (h2 + currentH2) | 0;
    h3 = (h3 + currentH3) | 0;
    h4 = (h4 + currentH4) | 0;
  });
  return hexWords([h0, h1, h2, h3, h4]);
};

// --- SHA-256 -----------------------------------------------------------------

const K256 = Int32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const at = (words: Int32Array, index: number): number => words[index] ?? 0;

// The message schedule, 64 words, shared by every (synchronous) call.
const W256 = new Int32Array(64);

// Short messages are padded in place here, which spares an allocation for each step.
const SHORT = new Uint8Array(1024);
const SHORT_VIEW = new DataView(SHORT.buffer);

/** The padded message of a short string, in `SHORT`: its length in bytes. */
const padShort = (input: string): number => {
  const { written } = encoder.encodeInto(input, SHORT);
  const total = Math.ceil((written + 9) / 64) * 64;
  SHORT.fill(0, written, total);
  SHORT[written] = 0x80;
  SHORT_VIEW.setUint32(total - 4, written * 8);
  return total;
};

export const sha256 = (input: string): string => {
  // A UTF-16 code unit takes three bytes at most
  const isShort = input.length * 3 + 72 <= SHORT.length;
  const bytes = isShort ? SHORT : pad(utf8(input), 64, 8, false);
  const view = isShort ? SHORT_VIEW : new DataView(bytes.buffer);
  const end = isShort ? padShort(input) : bytes.length;
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85 | 0;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a | 0;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c | 0;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  for (let offset = 0; offset < end; offset += 64) {
    for (let index = 0; index < 16; index++) W256[index] = view.getInt32(offset + index * 4);
    for (let index = 16; index < 64; index++) {
      const xValue = at(W256, index - 15);
      const yValue = at(W256, index - 2);
      const s0 = rotr(xValue, 7) ^ rotr(xValue, 18) ^ (xValue >>> 3);
      const s1 = rotr(yValue, 17) ^ rotr(yValue, 19) ^ (yValue >>> 10);
      W256[index] = at(W256, index - 16) + s0 + at(W256, index - 7) + s1;
    }
    let currentH0 = h0;
    let currentH1 = h1;
    let currentH2 = h2;
    let currentH3 = h3;
    let currentH4 = h4;
    let currentH5 = h5;
    let currentH6 = h6;
    let hh = h7;
    for (let index = 0; index < 64; index++) {
      const S1 = rotr(currentH4, 6) ^ rotr(currentH4, 11) ^ rotr(currentH4, 25);
      const ch = (currentH4 & currentH5) ^ (~currentH4 & currentH6);
      const t1 = (hh + S1 + ch + at(K256, index) + at(W256, index)) | 0;
      const S0 = rotr(currentH0, 2) ^ rotr(currentH0, 13) ^ rotr(currentH0, 22);
      const maj = (currentH0 & currentH1) ^ (currentH0 & currentH2) ^ (currentH1 & currentH2);
      const t2 = (S0 + maj) | 0;
      hh = currentH6;
      currentH6 = currentH5;
      currentH5 = currentH4;
      currentH4 = (currentH3 + t1) | 0;
      currentH3 = currentH2;
      currentH2 = currentH1;
      currentH1 = currentH0;
      currentH0 = (t1 + t2) | 0;
    }
    h0 = (h0 + currentH0) | 0;
    h1 = (h1 + currentH1) | 0;
    h2 = (h2 + currentH2) | 0;
    h3 = (h3 + currentH3) | 0;
    h4 = (h4 + currentH4) | 0;
    h5 = (h5 + currentH5) | 0;
    h6 = (h6 + currentH6) | 0;
    h7 = (h7 + hh) | 0;
  }
  return hexWords([h0, h1, h2, h3, h4, h5, h6, h7]);
};

// --- SHA-512 / SHA-384 -------------------------------------------------------

/** 64-bit hex words as their high and low 32-bit halves, in turn. */
const halves = (...words: ReadonlyArray<string>): Int32Array =>
  Int32Array.from(
    words.flatMap((word) => [word.slice(0, 8), word.slice(8)]),
    (half) => Number.parseInt(half, 16),
  );

const K512 = halves(
  '428a2f98d728ae22',
  '7137449123ef65cd',
  'b5c0fbcfec4d3b2f',
  'e9b5dba58189dbbc',
  '3956c25bf348b538',
  '59f111f1b605d019',
  '923f82a4af194f9b',
  'ab1c5ed5da6d8118',
  'd807aa98a3030242',
  '12835b0145706fbe',
  '243185be4ee4b28c',
  '550c7dc3d5ffb4e2',
  '72be5d74f27b896f',
  '80deb1fe3b1696b1',
  '9bdc06a725c71235',
  'c19bf174cf692694',
  'e49b69c19ef14ad2',
  'efbe4786384f25e3',
  '0fc19dc68b8cd5b5',
  '240ca1cc77ac9c65',
  '2de92c6f592b0275',
  '4a7484aa6ea6e483',
  '5cb0a9dcbd41fbd4',
  '76f988da831153b5',
  '983e5152ee66dfab',
  'a831c66d2db43210',
  'b00327c898fb213f',
  'bf597fc7beef0ee4',
  'c6e00bf33da88fc2',
  'd5a79147930aa725',
  '06ca6351e003826f',
  '142929670a0e6e70',
  '27b70a8546d22ffc',
  '2e1b21385c26c926',
  '4d2c6dfc5ac42aed',
  '53380d139d95b3df',
  '650a73548baf63de',
  '766a0abb3c77b2a8',
  '81c2c92e47edaee6',
  '92722c851482353b',
  'a2bfe8a14cf10364',
  'a81a664bbc423001',
  'c24b8b70d0f89791',
  'c76c51a30654be30',
  'd192e819d6ef5218',
  'd69906245565a910',
  'f40e35855771202a',
  '106aa07032bbd1b8',
  '19a4c116b8d2d0c8',
  '1e376c085141ab53',
  '2748774cdf8eeb99',
  '34b0bcb5e19b48a8',
  '391c0cb3c5c95a63',
  '4ed8aa4ae3418acb',
  '5b9cca4f7763e373',
  '682e6ff3d6b2b8a3',
  '748f82ee5defb2fc',
  '78a5636f43172f60',
  '84c87814a1f0ab72',
  '8cc702081a6439ec',
  '90befffa23631e28',
  'a4506cebde82bde9',
  'bef9a3f7b2c67915',
  'c67178f2e372532b',
  'ca273eceea26619c',
  'd186b8c721c0c207',
  'eada7dd6cde0eb1e',
  'f57d4f7fee6ed178',
  '06f067aa72176fba',
  '0a637dc5a2c898a6',
  '113f9804bef90dae',
  '1b710b35131c471b',
  '28db77f523047d84',
  '32caab7b40c72493',
  '3c9ebe0a15c9bebc',
  '431d67c49c100d4c',
  '4cc5d4becb3e42b6',
  '597f299cfc657e2a',
  '5fcb6fab3ad6faec',
  '6c44198c4a475817',
);

/** The high half of a 64-bit word rotated right by `count` < 32 (swap the halves for the low half, or to add 32). */
const rotrHalf = (high: number, low: number, count: number): number =>
  (high >>> count) | (low << (32 - count));

/** Stores a 64-bit sum at `index`, given the sums of the signed high and unsigned low halves. */
const store = (words: Int32Array, index: number, high: number, low: number): void => {
  words[index] = high + Math.floor(low / 0x1_0000_0000);
  words[index + 1] = low;
};

// The message schedule and the working variables, shared by every (synchronous) call.
const W512 = new Int32Array(160);
const V512 = new Int32Array(16);

const schedule512 = (view: DataView, offset: number): void => {
  for (let index = 0; index < 32; index++) W512[index] = view.getInt32(offset + index * 4);
  for (let index = 32; index < 160; index += 2) {
    const xh = at(W512, index - 30);
    const xl = at(W512, index - 29);
    const yh = at(W512, index - 4);
    const yl = at(W512, index - 3);
    const s0h = rotrHalf(xh, xl, 1) ^ rotrHalf(xh, xl, 8) ^ (xh >>> 7);
    const s0l = rotrHalf(xl, xh, 1) ^ rotrHalf(xl, xh, 8) ^ rotrHalf(xl, xh, 7);
    const s1h = rotrHalf(yh, yl, 19) ^ rotrHalf(yl, yh, 29) ^ (yh >>> 6);
    const s1l = rotrHalf(yl, yh, 19) ^ rotrHalf(yh, yl, 29) ^ rotrHalf(yl, yh, 6);
    store(
      W512,
      index,
      at(W512, index - 32) + s0h + at(W512, index - 14) + s1h,
      (at(W512, index - 31) >>> 0) + (s0l >>> 0) + (at(W512, index - 13) >>> 0) + (s1l >>> 0),
    );
  }
};

/** One round over `V512`, which holds `a` to `h` as halves. */
const round512 = (index: number): void => {
  const ah = at(V512, 0);
  const al = at(V512, 1);
  const eh = at(V512, 8);
  const el = at(V512, 9);
  const S1h = rotrHalf(eh, el, 14) ^ rotrHalf(eh, el, 18) ^ rotrHalf(el, eh, 9);
  const S1l = rotrHalf(el, eh, 14) ^ rotrHalf(el, eh, 18) ^ rotrHalf(eh, el, 9);
  const chh = (eh & at(V512, 10)) ^ (~eh & at(V512, 12));
  const chl = (el & at(V512, 11)) ^ (~el & at(V512, 13));
  const t1h = at(V512, 14) + S1h + chh + at(K512, index) + at(W512, index);
  const t1l =
    (at(V512, 15) >>> 0) +
    (S1l >>> 0) +
    (chl >>> 0) +
    (at(K512, index + 1) >>> 0) +
    (at(W512, index + 1) >>> 0);
  const S0h = rotrHalf(ah, al, 28) ^ rotrHalf(al, ah, 2) ^ rotrHalf(al, ah, 7);
  const S0l = rotrHalf(al, ah, 28) ^ rotrHalf(ah, al, 2) ^ rotrHalf(ah, al, 7);
  const majh = (ah & at(V512, 2)) ^ (ah & at(V512, 4)) ^ (at(V512, 2) & at(V512, 4));
  const majl = (al & at(V512, 3)) ^ (al & at(V512, 5)) ^ (at(V512, 3) & at(V512, 5));
  V512.copyWithin(2, 0, 14);
  store(V512, 8, at(V512, 8) + t1h, (at(V512, 9) >>> 0) + t1l);
  store(V512, 0, t1h + S0h + majh, t1l + (S0l >>> 0) + (majl >>> 0));
};

const sha512core = (input: string, initial: Int32Array, outHalves: number): string => {
  const bytes = pad(utf8(input), 128, 16, false);
  const view = new DataView(bytes.buffer);
  const state = initial.slice();
  for (let offset = 0; offset < bytes.length; offset += 128) {
    schedule512(view, offset);
    V512.set(state);
    for (let index = 0; index < 160; index += 2) round512(index);
    for (let index = 0; index < 16; index += 2) {
      store(
        state,
        index,
        at(state, index) + at(V512, index),
        (at(state, index + 1) >>> 0) + (at(V512, index + 1) >>> 0),
      );
    }
  }
  return hexWords(Array.from(state.subarray(0, outHalves)));
};

const INITIAL_512 = halves(
  '6a09e667f3bcc908',
  'bb67ae8584caa73b',
  '3c6ef372fe94f82b',
  'a54ff53a5f1d36f1',
  '510e527fade682d1',
  '9b05688c2b3e6c1f',
  '1f83d9abfb41bd6b',
  '5be0cd19137e2179',
);

export const sha512 = (input: string): string => sha512core(input, INITIAL_512, 16);

const INITIAL_384 = halves(
  'cbbb9d5dc1059ed8',
  '629a292a367cd507',
  '9159015a3070dd17',
  '152fecd8f70e5939',
  '67332667ffc00b31',
  '8eb44a8768581511',
  'db0c2e0d64f98fa7',
  '47b5481dbefa4fa4',
);

export const sha384 = (input: string): string => sha512core(input, INITIAL_384, 12);

/**
 * Pure, synchronous implementations of MD5, SHA-1, SHA-256, SHA-384 and
 * SHA-512 over UTF-8 strings, returning lower-case hex digests.
 *
 * @internal
 */

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (index) => index.toString(16).padStart(2, '0')).join('');

/** `0 … n - 1`. */
const range = (count: number): ReadonlyArray<number> =>
  Array.from({ length: count }, (_, index) => index);

/** The offsets of the `blockSize`-byte blocks of a padded message. */
const blocks = (bytes: Uint8Array, blockSize: number): ReadonlyArray<number> =>
  range(bytes.length / blockSize).map((bound) => bound * blockSize);

const pad = (msg: Uint8Array, blockSize: number, lengthBytes: number, littleEndian: boolean) => {
  const bitLen = BigInt(msg.length) * 8n;
  const total = Math.ceil((msg.length + 1 + lengthBytes) / blockSize) * blockSize;
  const out = new Uint8Array(total);
  out.set(msg);
  out[msg.length] = 0x80;
  range(lengthBytes).forEach((index) => {
    const byte = Number((bitLen >> BigInt(8 * index)) & 0xffn);
    if (littleEndian) out[total - lengthBytes + index] = byte;
    else out[total - 1 - index] = byte;
  });
  return out;
};

const rotl = (xValue: number, count: number) => (xValue << count) | (xValue >>> (32 - count));
const rotr = (xValue: number, count: number) => (xValue >>> count) | (xValue << (32 - count));

/** Big-endian 32-bit words of a digest, as hex. */
const hexWords = (words: ReadonlyArray<number>): string =>
  words.map((word) => (word >>> 0).toString(16).padStart(8, '0')).join('');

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
const SCHEDULE_64 = range(64).slice(16);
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

const K256 = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
].map((xValue) => xValue | 0);

export const sha256 = (input: string): string => {
  const bytes = pad(utf8(input), 64, 8, false);
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85 | 0;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a | 0;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c | 0;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const view = new DataView(bytes.buffer);
  // The message schedule, 64 words.
  const dataView = new DataView(new ArrayBuffer(64 * 4));
  const word = (index: number) => dataView.getInt32(index * 4);
  blocks(bytes, 64).forEach((off) => {
    ROUNDS_16.forEach((index) => dataView.setInt32(index * 4, view.getUint32(off + index * 4) | 0));
    SCHEDULE_64.forEach((index) => {
      const xValue = word(index - 15);
      const yValue = word(index - 2);
      const s0 = rotr(xValue, 7) ^ rotr(xValue, 18) ^ (xValue >>> 3);
      const s1 = rotr(yValue, 17) ^ rotr(yValue, 19) ^ (yValue >>> 10);
      dataView.setInt32(index * 4, (word(index - 16) + s0 + word(index - 7) + s1) | 0);
    });
    let currentH0 = h0;
    let currentH1 = h1;
    let currentH2 = h2;
    let currentH3 = h3;
    let currentH4 = h4;
    let currentH5 = h5;
    let currentH6 = h6;
    let hh = h7;
    K256.forEach((position, index) => {
      const S1 = rotr(currentH4, 6) ^ rotr(currentH4, 11) ^ rotr(currentH4, 25);
      const ch = (currentH4 & currentH5) ^ (~currentH4 & currentH6);
      const t1 = (hh + S1 + ch + position + word(index)) | 0;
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
    });
    h0 = (h0 + currentH0) | 0;
    h1 = (h1 + currentH1) | 0;
    h2 = (h2 + currentH2) | 0;
    h3 = (h3 + currentH3) | 0;
    h4 = (h4 + currentH4) | 0;
    h5 = (h5 + currentH5) | 0;
    h6 = (h6 + currentH6) | 0;
    h7 = (h7 + hh) | 0;
  });
  return hexWords([h0, h1, h2, h3, h4, h5, h6, h7]);
};

// --- SHA-512 / SHA-384 (BigInt based) -------------------------------------------

const K512 = [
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
].map((h) => BigInt(`0x${h}`));

const MASK64 = (1n << 64n) - 1n;
const rotr64 = (xValue: bigint, count: bigint) =>
  ((xValue >> count) | (xValue << (64n - count))) & MASK64;

const SCHEDULE_512 = range(80).slice(16);

/** The eight 64-bit words of a SHA-512 state. */
type State512 = readonly [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint];

const sha512core = (input: string, init: State512, outWords: number): string => {
  const bytes = pad(utf8(input), 128, 16, false);
  let currentInit = init;
  const view = new DataView(bytes.buffer);
  // The message schedule, 80 words.
  const dataView = new DataView(new ArrayBuffer(80 * 8));
  const word = (index: number) => dataView.getBigUint64(index * 8);
  blocks(bytes, 128).forEach((off) => {
    ROUNDS_16.forEach((index) =>
      dataView.setBigUint64(index * 8, view.getBigUint64(off + index * 8)),
    );
    SCHEDULE_512.forEach((index) => {
      const xValue = word(index - 15);
      const yValue = word(index - 2);
      const s0 = rotr64(xValue, 1n) ^ rotr64(xValue, 8n) ^ (xValue >> 7n);
      const s1 = rotr64(yValue, 19n) ^ rotr64(yValue, 61n) ^ (yValue >> 6n);
      dataView.setBigUint64(index * 8, (word(index - 16) + s0 + word(index - 7) + s1) & MASK64);
    });
    let [first, second, third, delta, end, value, group, hh] = currentInit;
    K512.forEach((position, index) => {
      const S1 = rotr64(end, 14n) ^ rotr64(end, 18n) ^ rotr64(end, 41n);
      const ch = (end & value) ^ (~end & MASK64 & group);
      const t1 = (hh + S1 + ch + position + word(index)) & MASK64;
      const S0 = rotr64(first, 28n) ^ rotr64(first, 34n) ^ rotr64(first, 39n);
      const maj = (first & second) ^ (first & third) ^ (second & third);
      const t2 = (S0 + maj) & MASK64;
      hh = group;
      group = value;
      value = end;
      end = (delta + t1) & MASK64;
      delta = third;
      third = second;
      second = first;
      first = (t1 + t2) & MASK64;
    });
    const [h0, h1, h2, h3, h4, h5, h6, h7] = currentInit;
    currentInit = [
      (h0 + first) & MASK64,
      (h1 + second) & MASK64,
      (h2 + third) & MASK64,
      (h3 + delta) & MASK64,
      (h4 + end) & MASK64,
      (h5 + value) & MASK64,
      (h6 + group) & MASK64,
      (h7 + hh) & MASK64,
    ];
  });
  return currentInit
    .slice(0, outWords)
    .map((xValue) => xValue.toString(16).padStart(16, '0'))
    .join('');
};

const big = (text: string): bigint => BigInt(`0x${text}`);

/** A SHA-512 initial state, from its hex words. */
const state512 = (
  ...[left, right, character, digits, entry, field, text, h]: readonly [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ]
): State512 => [
  big(left),
  big(right),
  big(character),
  big(digits),
  big(entry),
  big(field),
  big(text),
  big(h),
];

export const sha512 = (input: string): string =>
  sha512core(
    input,
    state512(
      '6a09e667f3bcc908',
      'bb67ae8584caa73b',
      '3c6ef372fe94f82b',
      'a54ff53a5f1d36f1',
      '510e527fade682d1',
      '9b05688c2b3e6c1f',
      '1f83d9abfb41bd6b',
      '5be0cd19137e2179',
    ),
    8,
  );

export const sha384 = (input: string): string =>
  sha512core(
    input,
    state512(
      'cbbb9d5dc1059ed8',
      '629a292a367cd507',
      '9159015a3070dd17',
      '152fecd8f70e5939',
      '67332667ffc00b31',
      '8eb44a8768581511',
      'db0c2e0d64f98fa7',
      '47b5481dbefa4fa4',
    ),
    6,
  );

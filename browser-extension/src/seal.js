// Encrypts a value for GitHub Secrets (a libsodium "sealed box"): only GitHub,
// which holds the private key, can open it again - not even this extension can.
import "./vendor/tweetnacl-1.0.3.min.js";

const { nacl } = globalThis;

const IV = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];
const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4], [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5], [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];
const MIX = [[0, 4, 8, 12], [1, 5, 9, 13], [2, 6, 10, 14], [3, 7, 11, 15], [0, 5, 10, 15], [1, 6, 11, 12], [2, 7, 8, 13], [3, 4, 9, 14]];
const word = (value) => BigInt.asUintN(64, value);
const rotate = (value, bits) => word((value >> bits) | (value << (64n - bits)));

/**
 * BLAKE2b (RFC 7693) without a key, for one block of at most 128 bytes. The
 * sealed box derives its nonce from 64 bytes with it; nothing longer is needed.
 */
export function blake2b(input, size) {
  if (input.length > 128) throw new Error("blake2b: one block only");
  const block = new Uint8Array(128);
  block.set(input);
  const view = new DataView(block.buffer);
  const m = Array.from({ length: 16 }, (_, index) => view.getBigUint64(index * 8, true));
  const h = [...IV];
  h[0] ^= 0x01010000n ^ BigInt(size);
  const v = [...h, ...IV];
  v[12] ^= BigInt(input.length);
  v[14] = word(~v[14]);
  for (let round = 0; round < 12; round += 1) {
    const order = SIGMA[round % 10];
    MIX.forEach(([a, b, c, d], step) => {
      v[a] = word(v[a] + v[b] + m[order[2 * step]]);
      v[d] = rotate(v[d] ^ v[a], 32n);
      v[c] = word(v[c] + v[d]);
      v[b] = rotate(v[b] ^ v[c], 24n);
      v[a] = word(v[a] + v[b] + m[order[2 * step + 1]]);
      v[d] = rotate(v[d] ^ v[a], 16n);
      v[c] = word(v[c] + v[d]);
      v[b] = rotate(v[b] ^ v[c], 63n);
    });
  }
  const out = new DataView(new ArrayBuffer(64));
  h.forEach((value, index) => out.setBigUint64(index * 8, value ^ v[index] ^ v[index + 8], true));
  return new Uint8Array(out.buffer, 0, size);
}

const join = (a, b) => Uint8Array.from([...a, ...b]);

/** base64 of the sealed `text`, for the public key GitHub hands out (base64). */
export function seal(text, publicKey) {
  const recipient = Uint8Array.from(atob(publicKey), (char) => char.charCodeAt(0));
  if (recipient.length !== nacl.box.publicKeyLength) throw new Error("GitHub 返回的加密公钥不对");
  const once = nacl.box.keyPair();
  const nonce = blake2b(join(once.publicKey, recipient), nacl.box.nonceLength);
  const box = nacl.box(new TextEncoder().encode(text), nonce, recipient, once.secretKey);
  return btoa(String.fromCharCode(...join(once.publicKey, box)));
}

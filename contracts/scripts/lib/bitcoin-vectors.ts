// Bitcoin mainnet genesis block header (80 bytes) and its double-SHA256,
// in internal (little-endian) byte order as the hash comes out of sha256d.
export const GENESIS_HEADER =
  "0x0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c" as const;

export const GENESIS_HASH_LE =
  "0x6fe28c0ab6f1b372c1a6a246ae63f74f931e8365e15a089c68d6190000000000" as const;

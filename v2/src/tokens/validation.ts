const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_INDEX = new Map([...BASE58].map((char, index) => [char, index]));

export function decodeBase58(value: string): Uint8Array {
  if (!value || value.length > 128) throw new Error("Invalid base58 value");
  let number = 0n;
  for (const char of value) {
    const digit = BASE58_INDEX.get(char);
    if (digit === undefined) throw new Error("Invalid base58 character");
    number = number * 58n + BigInt(digit);
  }

  const bytes: number[] = [];
  while (number > 0n) {
    bytes.push(Number(number & 255n));
    number >>= 8n;
  }
  bytes.reverse();

  let leadingZeroes = 0;
  while (leadingZeroes < value.length && value[leadingZeroes] === "1") leadingZeroes++;
  return Uint8Array.from([...new Array<number>(leadingZeroes).fill(0), ...bytes]);
}

export function assertSolanaAddress(value: string): string {
  const address = value.trim();
  const decoded = decodeBase58(address);
  if (decoded.length !== 32) throw new Error("Expected a 32-byte Solana address");
  return address;
}

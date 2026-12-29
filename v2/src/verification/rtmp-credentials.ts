import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const AAD = Buffer.from("pumpstream:rtmp-credential:v1", "utf8");

export function validatePumpFunRtmpUrl(input: string): string {
  const value = input.trim();
  if (value.length < 12 || value.length > 4096) throw new Error("RTMP URL length is invalid");
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new Error("Send a valid RTMP URL"); }
  if (parsed.protocol !== "rtmp:" && parsed.protocol !== "rtmps:")
    throw new Error("RTMP URL must start with rtmps:// or rtmp://");
  if (!parsed.hostname || parsed.username || parsed.password)
    throw new Error("RTMP URL must include a host and must not embed user-info credentials");
  if (parsed.hash) throw new Error("RTMP URL must not contain a fragment");
  return value;
}

function encryptionKey(encoded = process.env.RTMP_ENCRYPTION_KEY): Buffer {
  if (!encoded) throw new Error("RTMP_ENCRYPTION_KEY is not configured");
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) throw new Error("RTMP_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  return key;
}

/** AES-256-GCM envelope. Store only this ciphertext; never log plaintext or ciphertext. */
export function encryptRtmpUrl(input: string, encodedKey?: string): string {
  const value = validatePumpFunRtmpUrl(input);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(encodedKey), iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, ciphertext].map(part => part.toString("base64url")).join(".");
}

export function decryptRtmpUrl(envelope: string, encodedKey?: string): string {
  const parts = envelope.split(".");
  if (parts.length !== 3) throw new Error("Invalid RTMP credential envelope");
  const [ivText, tagText, cipherText] = parts;
  const iv = Buffer.from(ivText!, "base64url");
  const tag = Buffer.from(tagText!, "base64url");
  const ciphertext = Buffer.from(cipherText!, "base64url");
  if (iv.length !== 12 || tag.length !== 16) throw new Error("Invalid RTMP credential envelope");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(encodedKey), iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(tag);
  return validatePumpFunRtmpUrl(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8"));
}

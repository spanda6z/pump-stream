import { describe, expect, it } from "vitest";
import {
  decryptRtmpUrl,
  encryptRtmpUrl,
  validatePumpFunRtmpUrl
} from "../src/verification/rtmp-credentials.js";

describe("RTMP handoff safety", () => {
  const key = Buffer.alloc(32, 19).toString("base64");

  it("accepts RTMP(S) URLs without embedded user-info", () => {
    expect(validatePumpFunRtmpUrl("rtmps://live.example/app/stream-key")).toBe(
      "rtmps://live.example/app/stream-key"
    );
    expect(() => validatePumpFunRtmpUrl("rtmps://user:pass@live.example/key")).toThrow(
      /must not embed user-info/
    );
    expect(() => validatePumpFunRtmpUrl("rtmps://live.example/key#fragment")).toThrow(
      /fragment/
    );
    expect(() => validatePumpFunRtmpUrl("https://live.example/key")).toThrow(/rtmps/);
  });

  it("uses authenticated encryption and rejects tampering", () => {
    const envelope = encryptRtmpUrl("rtmps://live.example/app/stream-key", key);
    expect(envelope).not.toContain("stream-key");
    expect(decryptRtmpUrl(envelope, key)).toBe("rtmps://live.example/app/stream-key");
    const parts = envelope.split(".");
    const ciphertext = Buffer.from(parts[2]!, "base64url");
    ciphertext[0] = ciphertext[0]! ^ 1;
    parts[2] = ciphertext.toString("base64url");
    expect(() => decryptRtmpUrl(parts.join("."), key)).toThrow();
  });
});

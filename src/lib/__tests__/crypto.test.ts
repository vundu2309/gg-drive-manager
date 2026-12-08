import { describe, expect, it } from "vitest";
import { decryptJson, encryptJson } from "@/lib/crypto";

describe("crypto AES-256-GCM helpers", () => {
  it("encrypts and decrypts JSON payloads cleanly", () => {
    const original = {
      provider: "gemini",
      geminiApiKey: "AIzaSy-secret-test-key",
      geminiModel: "gemini-3.5-flash-lite",
    };

    const cipher = encryptJson(original);
    expect(cipher).not.toContain("AIzaSy-secret-test-key");
    expect(cipher.split(".")).toHaveLength(3);

    const decoded = decryptJson<typeof original>(cipher);
    expect(decoded).toEqual(original);
  });

  it("returns null on tampered ciphertext", () => {
    const cipher = encryptJson({ hello: "world" });
    const parts = cipher.split(".");
    const tampered = `${parts[0]}.${parts[1]}.AAAA`;
    expect(decryptJson(tampered)).toBeNull();
  });
});

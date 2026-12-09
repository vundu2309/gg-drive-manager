// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  hashPassword,
  validatePassword,
  validateUsername,
  verifyPassword,
} from "@/lib/password";

describe("password utilities", () => {
  it("hashes and verifies passwords with unique random salts", () => {
    const h1 = hashPassword("Secret123!");
    const h2 = hashPassword("Secret123!");
    expect(h1).not.toBe(h2);
    expect(h1.startsWith("scrypt$")).toBe(true);
    expect(verifyPassword("Secret123!", h1)).toBe(true);
    expect(verifyPassword("WrongPass!", h1)).toBe(false);
    expect(verifyPassword("Secret123!", "invalid")).toBe(false);
  });

  it("validates usernames and passwords cleanly", () => {
    expect(validateUsername("minh_nguyen")).toBeNull();
    expect(validateUsername("ab")).not.toBeNull();
    expect(validateUsername("bad user!")).not.toBeNull();
    expect(validatePassword("123456")).toBeNull();
    expect(validatePassword("12345")).not.toBeNull();
  });
});

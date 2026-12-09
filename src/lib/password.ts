import { randomBytes, scryptSync, timingSafeEqual } from "crypto";

const KEY_LENGTH = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, KEY_LENGTH).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.startsWith("scrypt$")) return false;
  const parts = storedHash.split("$");
  if (parts.length !== 3) return false;
  const [, salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  try {
    const expected = Buffer.from(hexHash, "hex");
    const actual = scryptSync(password, salt, expected.length);
    if (actual.length !== expected.length) return false;
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function validateUsername(username: string): string | null {
  const clean = username.trim().toLowerCase();
  if (clean.length < 3 || clean.length > 32) {
    return "Tên đăng nhập phải từ 3 đến 32 ký tự.";
  }
  if (!/^[a-z0-9._-]+$/.test(clean)) {
    return "Tên đăng nhập chỉ gồm chữ thường, số và các ký tự . _ -";
  }
  return null;
}

export function validatePassword(password: string): string | null {
  if (password.length < 6) {
    return "Mật khẩu phải có ít nhất 6 ký tự.";
  }
  if (password.length > 128) {
    return "Mật khẩu quá dài (tối đa 128 ký tự).";
  }
  return null;
}

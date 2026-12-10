import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { google } from "googleapis";
import { getPublicAiConfig } from "@/lib/ai-config";
import {
  supabaseStore,
  type AppUserRecord,
  type StoredGoogleTokens,
} from "@/lib/supabase-store";
import type { DriveSessionInfo, UserProfile, UserRole } from "@/types/drive";

const SESSION_COOKIE_NAME = "gdrive_manager_session";

interface StoredSessionPayload {
  userId?: string;
  role?: UserRole;
  accessToken?: string;
  refreshToken?: string;
  expiryDate?: number;
  driveEmail?: string;
  user: UserProfile;
}

function getSecretKey(): Uint8Array {
  const secret =
    process.env.SESSION_SECRET ||
    "gg-drive-manager-local-dev-secret-change-in-production-32bytes";
  return new TextEncoder().encode(secret);
}

export function isGoogleOAuthConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
  );
}

export function getOAuth2Client(origin?: string) {
  const baseUrl =
    origin || process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  const redirectUri = `${baseUrl.replace(/\/$/, "")}/api/auth/callback`;

  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    redirectUri
  );
}

export function appUserToProfile(u: AppUserRecord): UserProfile {
  return {
    id: u.id,
    username: u.username || undefined,
    name: u.displayName,
    email: u.email || (u.username ? `${u.username}@driveflow.local` : ""),
    picture: u.avatarUrl || undefined,
    role: u.role,
  };
}

export function getUserHistoryKey(user: UserProfile): string {
  if (user.email && !user.email.endsWith("@driveflow.local")) {
    return user.email.trim().toLowerCase();
  }
  if (user.id) return `user:${user.id}`;
  if (user.username) return `username:${user.username.toLowerCase()}`;
  return user.email || "guest";
}

export async function setUserSession(
  user: UserProfile,
  tokens?: StoredGoogleTokens
) {
  const payload: StoredSessionPayload = {
    userId: user.id,
    role: user.role,
    ...(tokens?.accessToken
      ? {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          expiryDate: tokens.expiryDate,
          driveEmail: tokens.driveEmail,
        }
      : {}),
    user,
  };
  const token = await new SignJWT(payload as unknown as Record<string, unknown>)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(getSecretKey());

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
}

export async function setGoogleSession(payload: StoredSessionPayload) {
  await setUserSession(
    payload.user,
    payload.accessToken
      ? {
          accessToken: payload.accessToken,
          refreshToken: payload.refreshToken,
          expiryDate: payload.expiryDate,
          driveEmail: payload.driveEmail,
        }
      : undefined
  );
}

export async function clearGoogleSession() {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);
}

export type RequireUserResult =
  | { ok: true; user: UserProfile }
  | { ok: false; status: 401 | 403; error: string };

async function resolveSessionWithReason(): Promise<RequireUserResult> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!raw) {
    return { ok: false, status: 401, error: "Vui lòng đăng nhập." };
  }

  try {
    const { payload } = await jwtVerify(raw, getSecretKey());
    const userObj = payload.user as Partial<UserProfile> | undefined;
    if (!userObj || typeof userObj !== "object") {
      return { ok: false, status: 401, error: "Vui lòng đăng nhập." };
    }

    // 1. New multi-user session with userId
    if (typeof payload.userId === "string" && payload.userId) {
      if (supabaseStore.isConfigured()) {
        const dbUser = await supabaseStore.getUserById(payload.userId);
        if (!dbUser) {
          return { ok: false, status: 401, error: "Vui lòng đăng nhập." };
        }
        if (!dbUser.isActive) {
          return {
            ok: false,
            status: 403,
            error: "Tài khoản của bạn đã bị khóa.",
          };
        }
        return { ok: true, user: appUserToProfile(dbUser) };
      }
      return {
        ok: true,
        user: {
          id: payload.userId,
          username: userObj.username,
          name: userObj.name || "User",
          email: userObj.email || "",
          picture: userObj.picture,
          role: payload.role === "admin" ? "admin" : "member",
        },
      };
    }

    // 2. Backwards compatibility for legacy Google OAuth cookie
    if (typeof payload.accessToken === "string" && userObj.email) {
      if (supabaseStore.isConfigured()) {
        const dbUser = await supabaseStore.getUserByUsernameOrEmail(userObj.email);
        if (dbUser) {
          if (!dbUser.isActive) {
            return {
              ok: false,
              status: 403,
              error: "Tài khoản của bạn đã bị khóa.",
            };
          }
          return { ok: true, user: appUserToProfile(dbUser) };
        }
      }
      const ws = supabaseStore.isConfigured()
        ? await supabaseStore.getWorkspaceConfig()
        : null;
      const isOwner =
        Boolean(ws?.ownerEmail) &&
        ws!.ownerEmail.toLowerCase() === userObj.email.toLowerCase();
      return {
        ok: true,
        user: {
          name: userObj.name || "Google User",
          email: userObj.email,
          picture: userObj.picture,
          role: isOwner ? "admin" : "member",
        },
      };
    }

    return { ok: false, status: 401, error: "Vui lòng đăng nhập." };
  } catch {
    return { ok: false, status: 401, error: "Vui lòng đăng nhập." };
  }
}

export async function getSessionUser(): Promise<UserProfile | null> {
  const res = await resolveSessionWithReason();
  return res.ok ? res.user : null;
}

/**
 * Shared route guard for authenticated workspace users (admin or active member).
 * Returns 401 when unauthenticated and 403 when the account is disabled.
 */
export async function requireUser(): Promise<RequireUserResult> {
  return resolveSessionWithReason();
}

export async function requireAdmin(): Promise<UserProfile | null> {
  const user = await getSessionUser();
  if (!user || user.role !== "admin") return null;
  return user;
}

async function readSessionCookieTokens(): Promise<StoredGoogleTokens | null> {
  try {
    const cookieStore = await cookies();
    const raw = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    if (!raw) return null;
    const { payload } = await jwtVerify(raw, getSecretKey());
    if (typeof payload.accessToken !== "string" || !payload.accessToken) {
      return null;
    }
    return {
      accessToken: payload.accessToken,
      refreshToken:
        typeof payload.refreshToken === "string"
          ? payload.refreshToken
          : undefined,
      expiryDate:
        typeof payload.expiryDate === "number" ? payload.expiryDate : undefined,
      driveEmail:
        typeof payload.driveEmail === "string" ? payload.driveEmail : undefined,
    };
  } catch {
    return null;
  }
}

export async function getStoredGoogleSession(): Promise<StoredSessionPayload | null> {
  const user = await getSessionUser();
  if (!user) return null;
  const cookieTokens = await readSessionCookieTokens();
  return {
    userId: user.id,
    role: user.role,
    ...(cookieTokens ?? {}),
    user,
  };
}

/**
 * Loads a user's personal Google Drive OAuth tokens from `account_settings`.
 * Includes a seamless one-time fallback for the legacy workspace owner so their
 * existing Drive connection keeps working without exposing it to any other user.
 */
async function resolvePersonalDriveTokens(
  userKey: string
): Promise<StoredGoogleTokens | null> {
  if (!userKey) return null;
  const normalized = userKey.trim().toLowerCase();

  if (supabaseStore.isConfigured()) {
    const personal = await supabaseStore.getGoogleTokens(normalized);
    if (personal?.accessToken) return personal;

    // Seamless one-time fallback ONLY if this exact user was the legacy workspace owner
    const ws = await supabaseStore.getWorkspaceConfig();
    if (
      ws?.ownerEmail &&
      ws.ownerEmail.trim().toLowerCase() === normalized &&
      ws.googleTokens?.accessToken
    ) {
      const migrated: StoredGoogleTokens = {
        ...ws.googleTokens,
        driveEmail: ws.googleTokens.driveEmail || ws.ownerEmail,
      };
      await supabaseStore.saveGoogleTokens(normalized, migrated).catch(() => {});
      return migrated;
    }
    return null;
  }

  return readSessionCookieTokens();
}

/**
 * Per-user Google Drive OAuth2 client.
 * Loads AES-256-GCM encrypted tokens for `userKey`, refreshes automatically when expiring,
 * and persists refreshed tokens back to that user's own `account_settings` row.
 */
export async function getAuthenticatedOAuthClientForUser(userKey: string) {
  if (!isGoogleOAuthConfigured() || !userKey) {
    return null;
  }

  const normalized = userKey.trim().toLowerCase();
  const stored = await resolvePersonalDriveTokens(normalized);
  if (!stored?.accessToken) return null;

  const oauth2Client = getOAuth2Client();
  oauth2Client.setCredentials({
    access_token: stored.accessToken,
    refresh_token: stored.refreshToken,
    expiry_date: stored.expiryDate,
  });

  const isExpiringSoon =
    typeof stored.expiryDate === "number" &&
    stored.expiryDate < Date.now() + 90_000;

  if (isExpiringSoon && stored.refreshToken) {
    try {
      const { credentials } = await oauth2Client.refreshAccessToken();
      if (credentials.access_token) {
        const refreshed: StoredGoogleTokens = {
          accessToken: credentials.access_token,
          refreshToken: credentials.refresh_token || stored.refreshToken,
          expiryDate: credentials.expiry_date || undefined,
          driveEmail: stored.driveEmail,
        };
        if (supabaseStore.isConfigured()) {
          await supabaseStore.saveGoogleTokens(normalized, refreshed);
        }
        oauth2Client.setCredentials(credentials);
      }
    } catch (err) {
      console.error("[auth] Failed to refresh personal Google Drive token:", err);
      return null;
    }
  }

  return oauth2Client;
}

export async function getAuthenticatedOAuthClient() {
  const user = await getSessionUser();
  if (!user) return null;
  return getAuthenticatedOAuthClientForUser(getUserHistoryKey(user));
}

export async function getSessionInfo(): Promise<DriveSessionInfo> {
  const oauthConfigured = isGoogleOAuthConfigured();
  const user = await getSessionUser();

  if (user) {
    const userKey = getUserHistoryKey(user);
    const [tokens, ai] = await Promise.all([
      resolvePersonalDriveTokens(userKey),
      getPublicAiConfig(userKey),
    ]);
    const driveConnected = Boolean(tokens?.accessToken);
    const driveEmail =
      tokens?.driveEmail ||
      (driveConnected && !user.email.endsWith("@driveflow.local")
        ? user.email
        : undefined);

    return {
      mode: driveConnected ? "google" : "demo",
      authenticated: true,
      oauthConfigured,
      driveConnected,
      driveEmail,
      ai,
      user,
    };
  }

  const ai = await getPublicAiConfig();
  return {
    mode: "demo",
    authenticated: false,
    oauthConfigured,
    driveConnected: false,
    ai,
    user: {
      name: "Demo Workspace",
      email: "demo@driveflow.app",
      role: "member",
    },
  };
}

import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { google } from "googleapis";
import { getPublicAiConfig } from "@/lib/ai-config";
import { supabaseStore, type AppUserRecord } from "@/lib/supabase-store";
import type { DriveSessionInfo, UserProfile, UserRole } from "@/types/drive";

const SESSION_COOKIE_NAME = "gdrive_manager_session";

interface StoredSessionPayload {
  userId?: string;
  role?: UserRole;
  accessToken?: string;
  refreshToken?: string;
  expiryDate?: number;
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

export async function setUserSession(user: UserProfile) {
  const payload: StoredSessionPayload = {
    userId: user.id,
    role: user.role,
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
  await setUserSession(payload.user);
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

export async function getStoredGoogleSession(): Promise<StoredSessionPayload | null> {
  const user = await getSessionUser();
  if (!user) return null;
  return {
    userId: user.id,
    role: user.role,
    accessToken: "master-workspace",
    user,
  };
}

export async function getMasterDriveOwnerEmail(): Promise<string> {
  if (supabaseStore.isConfigured()) {
    const ws = await supabaseStore.getWorkspaceConfig();
    if (ws?.ownerEmail) return ws.ownerEmail.trim().toLowerCase();
  }
  return (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
}

/**
 * Shared Master Google Drive OAuth client for the entire workspace.
 * Loads AES-256-GCM encrypted tokens from workspace_config, refreshes automatically when expiring,
 * and persists refreshed tokens back to Supabase.
 */
export async function getMasterDriveOAuthClient() {
  if (!isGoogleOAuthConfigured() || !supabaseStore.isConfigured()) {
    return null;
  }

  const ws = await supabaseStore.getWorkspaceConfig();
  const ownerEmail = ws?.ownerEmail || (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const stored = ws?.googleTokens || (ownerEmail ? await supabaseStore.getGoogleTokens(ownerEmail) : null);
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
        await supabaseStore.saveWorkspaceDriveTokens(ownerEmail, {
          accessToken: credentials.access_token,
          refreshToken: credentials.refresh_token || stored.refreshToken,
          expiryDate: credentials.expiry_date || undefined,
        });
        oauth2Client.setCredentials(credentials);
      }
    } catch (err) {
      console.error("[auth] Failed to refresh Master Drive Google token:", err);
      return null;
    }
  }

  return oauth2Client;
}

export async function getAuthenticatedOAuthClient() {
  return getMasterDriveOAuthClient();
}

export async function getAuthenticatedOAuthClientForUser(_userEmail: string) {
  void _userEmail;
  return getMasterDriveOAuthClient();
}

export async function getSessionInfo(): Promise<DriveSessionInfo> {
  const oauthConfigured = isGoogleOAuthConfigured();
  const user = await getSessionUser();
  const ws = supabaseStore.isConfigured()
    ? await supabaseStore.getWorkspaceConfig()
    : null;
  const masterDriveConnected = Boolean(ws?.googleTokens?.accessToken);
  const masterDriveEmail = ws?.ownerEmail || undefined;
  const ai = await getPublicAiConfig(masterDriveEmail);

  if (user) {
    return {
      mode: masterDriveConnected ? "google" : "demo",
      authenticated: true,
      oauthConfigured,
      masterDriveConnected,
      masterDriveEmail,
      ai,
      user,
    };
  }

  return {
    mode: "demo",
    authenticated: false,
    oauthConfigured,
    masterDriveConnected,
    masterDriveEmail,
    ai,
    user: {
      name: "Demo Workspace",
      email: "demo@driveflow.app",
      role: "member",
    },
  };
}

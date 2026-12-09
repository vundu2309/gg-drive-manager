import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { google } from "googleapis";
import { getPublicAiConfig } from "@/lib/ai-config";
import { supabaseStore } from "@/lib/supabase-store";
import type { DriveSessionInfo, UserProfile } from "@/types/drive";

const SESSION_COOKIE_NAME = "gdrive_manager_session";

interface StoredSessionPayload {
  accessToken: string;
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

export async function setGoogleSession(payload: StoredSessionPayload) {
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

export async function clearGoogleSession() {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);
}

export async function getStoredGoogleSession(): Promise<StoredSessionPayload | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!raw) return null;

  try {
    const { payload } = await jwtVerify(raw, getSecretKey());
    if (
      typeof payload.accessToken === "string" &&
      payload.user &&
      typeof payload.user === "object"
    ) {
      return payload as unknown as StoredSessionPayload;
    }
    return null;
  } catch {
    return null;
  }
}

export async function getAuthenticatedOAuthClient() {
  const session = await getStoredGoogleSession();
  if (!session || !isGoogleOAuthConfigured()) return null;

  const oauth2Client = getOAuth2Client();
  oauth2Client.setCredentials({
    access_token: session.accessToken,
    refresh_token: session.refreshToken,
    expiry_date: session.expiryDate,
  });

  const isExpiringSoon =
    typeof session.expiryDate === "number" &&
    session.expiryDate < Date.now() + 60_000;

  if (isExpiringSoon && session.refreshToken) {
    try {
      const { credentials } = await oauth2Client.refreshAccessToken();
      if (credentials.access_token) {
        await setGoogleSession({
          accessToken: credentials.access_token,
          refreshToken: credentials.refresh_token || session.refreshToken,
          expiryDate: credentials.expiry_date || undefined,
          user: session.user,
        });
        oauth2Client.setCredentials(credentials);
      }
    } catch {
      return null;
    }
  }

  return oauth2Client;
}

/**
 * Cookie-free OAuth client for background Vercel Workflows:
 * loads AES-256-GCM encrypted Google tokens from Supabase, refreshes automatically when expiring,
 * and persists refreshed tokens back to Supabase.
 */
export async function getAuthenticatedOAuthClientForUser(userEmail: string) {
  if (!userEmail || !isGoogleOAuthConfigured() || !supabaseStore.isConfigured()) {
    return null;
  }

  const stored = await supabaseStore.getGoogleTokens(userEmail);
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
        await supabaseStore.saveGoogleTokens(userEmail, {
          accessToken: credentials.access_token,
          refreshToken: credentials.refresh_token || stored.refreshToken,
          expiryDate: credentials.expiry_date || undefined,
        });
        oauth2Client.setCredentials(credentials);
      }
    } catch (err) {
      console.error("[auth] Failed to refresh background Google token:", err);
      return null;
    }
  }

  return oauth2Client;
}

export async function getSessionInfo(): Promise<DriveSessionInfo> {
  const oauthConfigured = isGoogleOAuthConfigured();
  const stored = oauthConfigured ? await getStoredGoogleSession() : null;
  const ai = await getPublicAiConfig(stored?.user?.email);

  if (stored) {
    return {
      mode: "google",
      authenticated: true,
      oauthConfigured,
      ai,
      user: stored.user,
    };
  }

  return {
    mode: "demo",
    authenticated: false,
    oauthConfigured,
    ai,
    user: {
      name: "Demo Workspace",
      email: "demo@driveflow.app",
    },
  };
}

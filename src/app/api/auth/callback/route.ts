import { NextRequest, NextResponse } from "next/server";
import { google } from "googleapis";
import {
  appUserToProfile,
  getMasterDriveOwnerEmail,
  getOAuth2Client,
  requireAdmin,
  setUserSession,
} from "@/lib/auth";
import { supabaseStore } from "@/lib/supabase-store";

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const error = request.nextUrl.searchParams.get("error");
  const state = request.nextUrl.searchParams.get("state") || "login";
  const origin = request.nextUrl.origin;

  if (error || !code) {
    return NextResponse.redirect(
      `${origin}/login?authError=${encodeURIComponent(error || "missing_code")}`
    );
  }

  try {
    const oauth2Client = getOAuth2Client(origin);
    const { tokens } = await oauth2Client.getToken(code);

    if (!tokens.access_token) {
      return NextResponse.redirect(`${origin}/login?authError=no_access_token`);
    }

    oauth2Client.setCredentials(tokens);
    const oauth2 = google.oauth2({ version: "v2", auth: oauth2Client });
    const profileRes = await oauth2.userinfo.get();

    const email = (profileRes.data.email || "").trim().toLowerCase();
    const googleSub = profileRes.data.id || email;
    const displayName = profileRes.data.name || email.split("@")[0] || "Google User";
    const picture = profileRes.data.picture || undefined;

    if (!email) {
      return NextResponse.redirect(`${origin}/login?authError=no_email`);
    }

    // Flow A: Admin connecting or reconnecting the shared Master Google Drive
    if (state === "connect-drive") {
      const admin = await requireAdmin();
      if (!admin) {
        return NextResponse.redirect(`${origin}/?authError=admin_required`);
      }

      if (supabaseStore.isConfigured()) {
        await supabaseStore.saveWorkspaceDriveTokens(email, {
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token || undefined,
          expiryDate: tokens.expiry_date || undefined,
        });
      }

      return NextResponse.redirect(`${origin}/?driveConnected=1`);
    }

    // Flow B: Normal User (or Admin) logging in with Google Account (identity only)
    const ownerEmail = await getMasterDriveOwnerEmail();
    const adminEnv = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
    const shouldBeAdmin =
      (Boolean(ownerEmail) && email === ownerEmail) ||
      (Boolean(adminEnv) && email === adminEnv);

    if (supabaseStore.isConfigured()) {
      const user = await supabaseStore.upsertGoogleUser({
        googleSub,
        email,
        displayName,
        avatarUrl: picture,
        forceAdmin: shouldBeAdmin,
      });

      if (!user) {
        return NextResponse.redirect(`${origin}/login?authError=user_create_failed`);
      }

      if (!user.isActive) {
        return NextResponse.redirect(`${origin}/login?authError=account_disabled`);
      }

      await setUserSession(appUserToProfile(user));
    } else {
      await setUserSession({
        id: googleSub,
        name: displayName,
        email,
        picture,
        role: shouldBeAdmin ? "admin" : "member",
      });
    }

    return NextResponse.redirect(`${origin}/?connected=1`);
  } catch (err) {
    console.error("Google OAuth callback error:", err);
    return NextResponse.redirect(`${origin}/login?authError=oauth_failed`);
  }
}

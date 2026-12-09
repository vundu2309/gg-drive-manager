import { NextRequest, NextResponse } from "next/server";
import { google } from "googleapis";
import { getOAuth2Client, setGoogleSession } from "@/lib/auth";
import { supabaseStore } from "@/lib/supabase-store";

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const error = request.nextUrl.searchParams.get("error");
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

    const email = profileRes.data.email || "";
    await setGoogleSession({
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || undefined,
      expiryDate: tokens.expiry_date || undefined,
      user: {
        name: profileRes.data.name || "Google User",
        email,
        picture: profileRes.data.picture || undefined,
      },
    });

    if (email && supabaseStore.isConfigured()) {
      await supabaseStore
        .saveGoogleTokens(email, {
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token || undefined,
          expiryDate: tokens.expiry_date || undefined,
        })
        .catch(() => {});
    }

    return NextResponse.redirect(`${origin}/?connected=1`);
  } catch (err) {
    console.error("Google OAuth callback error:", err);
    return NextResponse.redirect(`${origin}/login?authError=oauth_failed`);
  }
}

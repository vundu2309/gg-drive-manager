import { NextRequest, NextResponse } from "next/server";
import {
  getOAuth2Client,
  isGoogleOAuthConfigured,
  requireUser,
} from "@/lib/auth";

export async function GET(request: NextRequest) {
  if (!isGoogleOAuthConfigured()) {
    return NextResponse.json(
      {
        error:
          "Chưa cấu hình GOOGLE_CLIENT_ID và GOOGLE_CLIENT_SECRET trong .env.local",
      },
      { status: 400 }
    );
  }

  const intent =
    request.nextUrl.searchParams.get("intent") === "connect-drive"
      ? "connect-drive"
      : "login";

  // Any authenticated active user can connect or reconnect their own personal Google Drive
  if (intent === "connect-drive") {
    const auth = await requireUser();
    if (!auth.ok) {
      return NextResponse.redirect(
        new URL("/login?authError=login_required", request.nextUrl.origin)
      );
    }
  }

  const origin = request.nextUrl.origin;
  const oauth2Client = getOAuth2Client(origin);

  // Both Google Login and Connect Drive request personal Drive + Photos scopes
  // so Google users are connected to their own Drive right upon sign-in.
  const scopes = [
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/photospicker.mediaitems.readonly",
    "https://www.googleapis.com/auth/userinfo.profile",
    "https://www.googleapis.com/auth/userinfo.email",
  ];

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "select_account consent",
    state: intent,
    scope: scopes,
  });

  return NextResponse.redirect(authUrl);
}

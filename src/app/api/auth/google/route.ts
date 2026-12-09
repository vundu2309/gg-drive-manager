import { NextRequest, NextResponse } from "next/server";
import {
  getOAuth2Client,
  isGoogleOAuthConfigured,
  requireAdmin,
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

  // Only Admin can connect/reconnect the shared Master Google Drive
  if (intent === "connect-drive") {
    const admin = await requireAdmin();
    if (!admin) {
      return NextResponse.redirect(
        new URL("/?authError=admin_required", request.nextUrl.origin)
      );
    }
  }

  const origin = request.nextUrl.origin;
  const oauth2Client = getOAuth2Client(origin);

  const scopes =
    intent === "connect-drive"
      ? [
          "https://www.googleapis.com/auth/drive",
          "https://www.googleapis.com/auth/photospicker.mediaitems.readonly",
          "https://www.googleapis.com/auth/userinfo.profile",
          "https://www.googleapis.com/auth/userinfo.email",
        ]
      : [
          "openid",
          "https://www.googleapis.com/auth/userinfo.profile",
          "https://www.googleapis.com/auth/userinfo.email",
        ];

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: intent === "connect-drive" ? "offline" : "online",
    prompt: intent === "connect-drive" ? "consent" : "select_account",
    state: intent,
    scope: scopes,
  });

  return NextResponse.redirect(authUrl);
}

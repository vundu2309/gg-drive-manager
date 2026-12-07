import { NextRequest, NextResponse } from "next/server";
import { getOAuth2Client, isGoogleOAuthConfigured } from "@/lib/auth";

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

  const origin = request.nextUrl.origin;
  const oauth2Client = getOAuth2Client(origin);
  const authUrl = oauth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: [
      "https://www.googleapis.com/auth/drive",
      "https://www.googleapis.com/auth/photospicker.mediaitems.readonly",
      "https://www.googleapis.com/auth/userinfo.profile",
      "https://www.googleapis.com/auth/userinfo.email",
    ],
  });

  return NextResponse.redirect(authUrl);
}

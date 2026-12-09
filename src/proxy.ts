import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";

const SESSION_COOKIE_NAME = "gdrive_manager_session";

function getSecretKey(): Uint8Array {
  const secret =
    process.env.SESSION_SECRET ||
    "gg-drive-manager-local-dev-secret-change-in-production-32bytes";
  return new TextEncoder().encode(secret);
}

async function hasValidSession(request: NextRequest): Promise<boolean> {
  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, getSecretKey());
    const hasUser = Boolean(payload.user && typeof payload.user === "object");
    if (!hasUser) return false;
    // Support both new multi-user session ({ userId }) and legacy Google session ({ accessToken })
    return (
      (typeof payload.userId === "string" && payload.userId.length > 0) ||
      (typeof payload.accessToken === "string" && payload.accessToken.length > 0)
    );
  } catch {
    return false;
  }
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Allow Next.js internals, Workflow SDK internal callbacks, static files, and all auth endpoints
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/.well-known/workflow") ||
    pathname.startsWith("/api/auth") ||
    pathname === "/favicon.ico" ||
    /\.(svg|png|jpg|jpeg|gif|webp|ico|css|js|map)$/.test(pathname)
  ) {
    return NextResponse.next();
  }

  const authenticated = await hasValidSession(request);

  // Authenticated user visiting /login -> send straight to workspace
  if (pathname === "/login") {
    if (authenticated) {
      return NextResponse.redirect(new URL("/", request.url));
    }
    return NextResponse.next();
  }

  // Unauthenticated user -> block API routes with 401 and redirect pages to /login
  if (!authenticated) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        { error: "Vui lòng đăng nhập bằng Google để sử dụng ứng dụng." },
        { status: 401 }
      );
    }
    return NextResponse.redirect(new URL("/login", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.well-known/workflow/).*)"],
};

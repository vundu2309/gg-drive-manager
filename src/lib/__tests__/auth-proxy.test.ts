// @vitest-environment node
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { SignJWT } from "jose";
import { proxy } from "@/proxy";

async function makeSignedSessionCookie(): Promise<string> {
  const secret = new TextEncoder().encode(
    process.env.SESSION_SECRET ||
      "gg-drive-manager-local-dev-secret-change-in-production-32bytes"
  );
  return new SignJWT({
    accessToken: "mock-access-token",
    user: { name: "Test User", email: "test@example.com" },
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(secret);
}

describe("Next.js auth proxy", () => {
  it("redirects unauthenticated user from / to /login", async () => {
    const req = new NextRequest("http://localhost:3005/");
    const res = await proxy(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost:3005/login");
  });

  it("blocks unauthenticated API calls with 401", async () => {
    const req = new NextRequest("http://localhost:3005/api/drive/files");
    const res = await proxy(req);
    expect(res.status).toBe(401);
  });

  it("allows unauthenticated access to /login and /api/auth/google", async () => {
    const loginRes = await proxy(new NextRequest("http://localhost:3005/login"));
    expect(loginRes.status).toBe(200);

    const oauthRes = await proxy(
      new NextRequest("http://localhost:3005/api/auth/google")
    );
    expect(oauthRes.status).toBe(200);
  });

  it("allows authenticated user on / and redirects authenticated user away from /login", async () => {
    const token = await makeSignedSessionCookie();

    const homeReq = new NextRequest("http://localhost:3005/", {
      headers: { cookie: `gdrive_manager_session=${token}` },
    });
    const homeRes = await proxy(homeReq);
    expect(homeRes.status).toBe(200);

    const loginReq = new NextRequest("http://localhost:3005/login", {
      headers: { cookie: `gdrive_manager_session=${token}` },
    });
    const loginRes = await proxy(loginReq);
    expect(loginRes.status).toBe(307);
    expect(loginRes.headers.get("location")).toBe("http://localhost:3005/");
  });
});

import { NextRequest, NextResponse } from "next/server";

export function middleware(req: NextRequest) {
  const host = req.headers.get("host") || "";
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) {
    return new NextResponse("Desktop API requires a local host", { status: 403 });
  }
  const callback = req.method === "GET" &&
    ["/api/spotify/callback", "/api/composio/callback"].includes(req.nextUrl.pathname);
  const origin = req.headers.get("origin");
  if (!callback && (req.headers.get("sec-fetch-site") === "cross-site" ||
      (origin && origin !== `http://${host}` && origin !== `https://${host}`))) {
    return new NextResponse("Desktop API requires a local request", { status: 403 });
  }
  return NextResponse.next();
}

export const config = { matcher: "/api/:path*" };

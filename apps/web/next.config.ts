import path from "node:path";
import type { NextConfig } from "next";

// NOTE: rewrites are resolved at BUILD time in standalone output, so Docker passes this as a build arg.
const apiUrl = process.env.API_INTERNAL_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  output: "standalone",
  // Monorepo: trace files from the repo root so packages/shared is included in the standalone build.
  outputFileTracingRoot: path.resolve(process.cwd(), "../.."),
  poweredByHeader: false,
  // Streaming answers (SSE) must not be buffered by response compression.
  compress: false,
  transpilePackages: ["@citewise/shared"],
  // The browser only ever talks to this origin. /api/* is proxied to Express, so the session
  // cookie is first-party and there is no CORS surface at all.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;

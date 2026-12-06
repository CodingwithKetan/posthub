import path from "node:path";
import type { NextConfig } from "next";

const repoRoot = path.resolve(process.cwd(), "../..");

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
  poweredByHeader: false,
  // Workspace packages ship TypeScript source.
  transpilePackages: ["@posthub/ai", "@posthub/core", "@posthub/db", "@posthub/crypto", "@posthub/env", "@posthub/log", "@posthub/media", "@posthub/publishing"],
  serverExternalPackages: ["mongoose", "pino", "ioredis", "sharp", "bullmq", "teleproto"],
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default config;

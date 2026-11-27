import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactCompiler: true,
  // Server-only SDK: load it with Node's require instead of bundling it.
  serverExternalPackages: ["@google/genai", "mammoth"],
  // Hide the "X-Powered-By" header; this app only runs locally.
  poweredByHeader: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

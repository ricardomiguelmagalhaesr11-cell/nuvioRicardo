import type { NextConfig } from "next";
const nextConfig: NextConfig = {
  serverExternalPackages: ["playwright-core"],
  allowedDevOrigins: ["sniker.tail47c99a.ts.net"],
  devIndicators: false,
};
export default nextConfig;

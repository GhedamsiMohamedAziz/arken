import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep the dev-only route indicator away from the sidebar user avatar
  devIndicators: {
    position: "bottom-right",
  },
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: "http://localhost:3001/api/:path*",
      },
    ];
  },
};

export default nextConfig;

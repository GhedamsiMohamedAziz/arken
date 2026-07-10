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
  async redirects() {
    return [
      // Legacy route: the Integrations page lived at /dashboard/mcp (old OAuth
      // callbacks and bookmarks still point there). Query params pass through.
      {
        source: "/dashboard/mcp",
        destination: "/dashboard/integrations",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;

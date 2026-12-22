import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  devIndicators: false, // Keep the first keyframe accessible on small screens.
  rewrites: async () => [{ source: "/motions", destination: "/motion-lab/index.html" }],
  headers: async () => {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Resource-Policy", value: "same-site" },
        ],
      },
    ];
  },
  images: { unoptimized: true },
};

export default nextConfig;

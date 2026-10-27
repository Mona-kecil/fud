import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: { root: process.cwd() },
  logging: { incomingRequests: { ignore: [/\/(?:api\/fud\/gmail\/callback|callback)(?:\?|$)/] } },
  async headers() {
    return [{ source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }] }];
  },
};
export default nextConfig;

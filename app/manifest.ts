import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "fud",
    short_name: "fud",
    start_url: "/",
    display: "standalone",
    background_color: "#fff9eb",
    theme_color: "#fff9eb",
    icons: [{ src: "/apple-icon.png", sizes: "1254x1254", type: "image/png" }],
  };
}

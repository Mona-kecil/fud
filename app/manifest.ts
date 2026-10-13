import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "fud",
    short_name: "fud",
    start_url: "/",
    display: "standalone",
    background_color: "#e6e1d5",
    theme_color: "#e6e1d5",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}

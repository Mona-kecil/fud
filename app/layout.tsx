import type { Metadata, Viewport } from "next";
import { sans } from "./nota/fonts";
import "./globals.css";
import { ServiceWorker } from "./service-worker";

export const metadata: Metadata = {
  title: "fud",
  description: "Catatan pengeluaran dari email bank milikmu.",
  appleWebApp: { capable: true, title: "fud", statusBarStyle: "default" },
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fff9eb" },
    { media: "(prefers-color-scheme: dark)", color: "#fff9eb" },
  ],
  colorScheme: "light",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id" className={sans.variable}>
      <body>
        <ServiceWorker />
        {children}
      </body>
    </html>
  );
}

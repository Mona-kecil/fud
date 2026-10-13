import { Martian_Mono, Schibsted_Grotesk } from "next/font/google";

// Martian Mono's width axis lets the figures run condensed, like a thermal printer's.
export const mono = Martian_Mono({
  subsets: ["latin"],
  axes: ["wdth"],
  variable: "--nota-mono",
  display: "swap",
});

export const sans = Schibsted_Grotesk({
  subsets: ["latin"],
  variable: "--nota-sans",
  display: "swap",
});

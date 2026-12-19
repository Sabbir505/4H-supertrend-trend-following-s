import type { Metadata } from "next";
import { IBM_Plex_Sans, IBM_Plex_Mono, Instrument_Serif } from "next/font/google";
import { ThemeProvider } from "@/components/theme-provider";
import { SidebarStateProvider } from "@/components/sidebar-state";
import "./globals.css";

const plexSans = IBM_Plex_Sans({
  variable: "--font-sans",
  weight: ["400", "500", "600", "700"],
  subsets: ["latin"],
});

const plexMono = IBM_Plex_Mono({
  variable: "--font-geist-mono",
  weight: ["400", "500", "600"],
  subsets: ["latin"],
});

const instrumentSerif = Instrument_Serif({
  variable: "--font-display",
  weight: "400",
  style: ["normal", "italic"],
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "TradeEdge — Trading Desk",
  description: "Account KPIs, live positions, research-grade backtests and the full closed-position ledger for the 4H Supertrend trend-ride system",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${plexSans.variable} ${plexMono.variable} ${instrumentSerif.variable}`}
      suppressHydrationWarning
    >
      <body className="min-h-screen antialiased">
        {/* Still brass embers behind the page */}
        <div className="ember-bg" aria-hidden="true" />
        <ThemeProvider>
          <SidebarStateProvider>{children}</SidebarStateProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}

import "./globals.css";
export const metadata = {
  title: "Mintbook | Digital wallet",
  description: "Demo wallet and transaction ledger",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    // Browser extensions can inject attributes on the document root before hydration.
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}

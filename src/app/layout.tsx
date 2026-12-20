import "@fontsource-variable/inter/index.css";
import "./globals.css";
export const metadata = {
  title: "Nuvio Connect · Painel do addon",
  description: "Configura e testa as tuas fontes para o Nuvio.",
  icons: { icon: "/logo.svg" },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-PT">
      <body>{children}</body>
    </html>
  );
}

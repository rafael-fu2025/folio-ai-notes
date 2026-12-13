import type { Metadata } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-mono' });

export const metadata: Metadata = {
  title: 'Folio — AI Note Taker Workspace',
  description: 'Local-first editorial AI note taker with customizable and local AI endpoints.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable} h-full`}>
      <body className="h-full overflow-hidden bg-paper-50 text-ink-900 dark:bg-ink-950 dark:text-paper-100 font-sans antialiased">
        {children}
      </body>
    </html>
  );
}

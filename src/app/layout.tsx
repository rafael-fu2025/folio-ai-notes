import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { Inter, JetBrains_Mono } from 'next/font/google';
import { VisitTracker } from '@/components/analytics/VisitTracker';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-mono' });

export const metadata: Metadata = {
  title: 'Folio — AI Note Taker Workspace',
  description: 'Local-first editorial AI note taker with customizable and local AI endpoints.',
  icons: {
    icon: [
      { url: '/icon.png?v=2', type: 'image/png', sizes: '48x48' },
      { url: '/favicon.ico?v=2', sizes: 'any' },
    ],
    shortcut: '/icon.png?v=2',
    apple: '/apple-touch-icon.png',
  },
};

const THEME_INIT_SCRIPT = `try{if(localStorage.getItem('folio-theme')==='dark'){document.documentElement.classList.add('dark')}}catch(e){}`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable} h-full`} suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="h-full overflow-hidden bg-paper-50 text-ink-900 dark:bg-ink-950 dark:text-paper-100 font-sans antialiased">
        <VisitTracker />
        {children}
      </body>
    </html>
  );
}

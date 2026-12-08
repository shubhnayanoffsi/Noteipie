import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'MediaPipeline',
  description: 'Multimodal YouTube note-taking pipeline with printable PDF library.',
  openGraph: {
    title: 'MediaPipeline',
    description: 'Multimodal YouTube note-taking pipeline with printable PDF library.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'MediaPipeline',
    description: 'Multimodal YouTube note-taking pipeline with printable PDF library.',
  },
};

const GOOGLE_FONTS_STYLESHEET =
  'https://fonts.googleapis.com/css2?family=Caveat:wght@400..700&family=JetBrains+Mono:wght@400;500&family=Kalam:wght@300;400;700&family=Lora:wght@400..700&family=Patrick+Hand&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Source+Serif+4:wght@500;600;700&family=Work+Sans:wght@400;500;600;700&display=swap';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href={GOOGLE_FONTS_STYLESHEET} />
        <script
          dangerouslySetInnerHTML={{
            __html: `try{if(localStorage.getItem('mediapipeline_ui_theme_v2')==='dark'){document.documentElement.dataset.theme='dark';}}catch(e){}`,
          }}
        />
      </head>
      <body className="font-sans antialiased" suppressHydrationWarning>
        {children}
      </body>
    </html>
  );
}
import './globals.css';

export const metadata = { title: 'Theo dõi sản phẩm mới', robots: { index: false } };
export const viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
}

import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Your offer · Acme Homes',
  // One seller's offer; not a page to index.
  robots: { index: false, follow: false },
};

export default function OfferLayout({ children }: { children: React.ReactNode }) {
  return children;
}

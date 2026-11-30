import type { Metadata, Viewport } from 'next';
import HandoffApp from '@/components/HandoffApp';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: '驗票報到', robots: { index: false, follow: false } };
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function HandoffPage({ params }: { params: { code: string } }) {
  return <HandoffApp code={params.code} />;
}

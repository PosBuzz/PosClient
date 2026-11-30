import { jsonLdText } from '@/lib/seo';

/** Structured data. A data block, not a script: it runs nothing. */
export function JsonLd({ data }: { data: unknown }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdText(data) }} />;
}

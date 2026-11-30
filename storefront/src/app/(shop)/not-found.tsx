import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="wrap py-20 text-center">
      <h1 className="text-2xl font-bold">Page not found</h1>
      <p className="mt-2 text-neutral-600">It may have been removed, or the link is wrong.</p>
      <Link href="/products" className="btn btn-primary mt-6">
        Browse products
      </Link>
    </div>
  );
}

import Link from 'next/link';
import type { ProductCard as Product } from '@/lib/contract';
import { priceRange } from '@/lib/money';
import { productPath } from '@/lib/slug';
import { ShopImage } from './ShopImage';
import { StockLabel } from './StockLabel';

export function ProductCard({ product, eager }: { product: Product; eager?: boolean }) {
  return (
    <Link href={productPath(product.slug)} className="group block">
      <div className="card relative overflow-hidden">
        <ShopImage image={product.image} alt={product.name} sizes="(min-width: 1024px) 270px, (min-width: 640px) 33vw, 50vw" eager={eager} className="aspect-[4/5] w-full" />
      </div>
      <h3 className="mt-2 line-clamp-2 text-sm font-medium group-hover:underline">{product.name}</h3>
      <p className="mt-1 text-sm font-semibold">{priceRange(product.price_from, product.price_to)}</p>
      <StockLabel stock={product.stock} quiet />
    </Link>
  );
}

export function ProductGrid({ products, eager = 0 }: { products: Product[]; eager?: number }) {
  return (
    <ul className="mt-4 grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 lg:grid-cols-4">
      {products.map((product, index) => (
        <li key={product.id} className="min-w-0">
          <ProductCard product={product} eager={index < eager} />
        </li>
      ))}
    </ul>
  );
}

'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ProductDetail } from '@/lib/contract';
import { imageAt } from '@/lib/images';
import { formatMoney } from '@/lib/money';
import { consent, subscribeConsent, trackEvent } from '@/lib/tracking';
import { useCart } from './CartProvider';
import { QtyStepper } from './QtyStepper';
import { ZoomPicture } from './ZoomPicture';
import { StockLabel } from './StockLabel';

/** Pictures, option, price, stock and "Add to cart" */
export function ProductView({ product, askLinks }: { product: ProductDetail; askLinks: Array<{ label: string; href: string }> }) {
  const { add, openCart } = useCart();
  const [variantId, setVariantId] = useState(
    (product.variants.find((variant) => variant.stock.status !== 'OUT_OF_STOCK') ?? product.variants[0]).id,
  );
  const [imageId, setImageId] = useState<number | null>(null);
  const [qty, setQty] = useState(1);
  const [notice, setNotice] = useState('');

  // The product was looked at (also when the visitor accepts tracking while on this page)
  const answer = useSyncExternalStore(subscribeConsent, consent, () => null);
  useEffect(() => {
    const first = product.variants[0];
    trackEvent('ViewContent', { value: Number(first.price), items: [{ id: first.id, name: product.name, quantity: 1, price: Number(first.price) }] });
  }, [product, answer]);

  const variant = product.variants.find((item) => item.id === variantId)!;
  const max = variant.stock.max_per_order;
  const step = variant.qty_step ?? 1;
  const soldOut = max < (step < 1 ? step : 1);
  const shown = product.images.find((image) => image.id === imageId) ?? variant.image ?? product.images[0] ?? null;

  function choose(id: number) {
    setVariantId(id);
    setImageId(null);
    setQty(1);
    setNotice('');
  }

  function addToCart() {
    const result = add(
      { variant_id: variant.id, qty, slug: product.slug, name: product.name, variant: product.has_variants ? variant.name : '', ...(step < 1 ? { step } : {}) },
      max,
    );
    if (result.added) {
      trackEvent('AddToCart', { value: Number(variant.price) * qty, items: [{ id: variant.id, name: product.name, quantity: qty, price: Number(variant.price) }] });
      setNotice(result.reason ? 'Added as many as can be ordered.' : 'Added to your cart.');
      openCart();
    } else {
      setNotice(result.reason === 'full' ? 'Your cart is full. Remove something first.' : 'Your cart already has as many as can be ordered.');
    }
  }

  return (
    <div className="mt-4 grid gap-6 md:grid-cols-2">
      <div className="min-w-0">
        <div className="card overflow-hidden">
          <ZoomPicture images={product.images} shown={shown} alt={product.name} onSelect={setImageId} />
        </div>
        {product.images.length > 1 && (
          <ul className="mt-2 flex gap-2 overflow-x-auto" aria-label="Pictures">
            {product.images.map((image, index) => (
              <li key={image.id} className="shrink-0">
                <button
                  type="button"
                  className={`card block cursor-pointer overflow-hidden border-2 ${shown?.id === image.id ? 'border-brand' : 'border-transparent'}`}
                  aria-label={`Picture ${index + 1}`}
                  aria-pressed={shown?.id === image.id}
                  onClick={() => setImageId(image.id)}
                >
                  <img src={imageAt(image, 160)} alt="" width={64} height={80} className="h-20 w-16 bg-neutral-100 object-cover" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="min-w-0">
        <h1 className="text-2xl font-bold">{product.name}</h1>
        <p className="mt-2 text-2xl font-semibold">{formatMoney(variant.price)}</p>
        <StockLabel stock={variant.stock} />

        {product.has_variants && (
          <fieldset className="mt-5">
            <legend className="text-sm font-semibold">Options</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {product.variants.map((option) => {
                const out = option.stock.status === 'OUT_OF_STOCK';
                return (
                  <label
                    key={option.id}
                    className={`card flex min-h-11 cursor-pointer items-center border px-4 text-sm has-[:focus-visible]:ring-2 ${
                      option.id === variantId ? 'border-brand bg-brand text-on-brand' : 'border-neutral-300 bg-white'
                    } ${out ? 'line-through opacity-60' : ''}`}
                  >
                    <input type="radio" name="variant" className="sr-only" checked={option.id === variantId} onChange={() => choose(option.id)} />
                    {option.name}
                    {out && <span className="sr-only"> (out of stock)</span>}
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        <div className="mt-5 flex flex-wrap items-center gap-3">
          {!soldOut && <QtyStepper label={product.name} value={qty} max={max} step={step} onChange={setQty} />}
          <button type="button" className="btn btn-primary min-w-40 flex-1" onClick={addToCart} disabled={soldOut}>
            {soldOut ? 'Out of stock' : 'Add to cart'}
          </button>
        </div>
        <p className="mt-2 text-sm text-neutral-700" role="status">
          {notice}
        </p>

        {(product.size_chart || askLinks.length > 0) && (
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {product.size_chart && (
              <a href="#size-guide" className="link text-sm">
                Size guide
              </a>
            )}
            {askLinks.map((link) => (
              <a key={link.label} href={link.href} rel="noopener" className="btn btn-outline">
                {link.label}
              </a>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

import Link from 'next/link';
import { getCategories, getProducts } from '@/lib/api';
import type { Shop } from '@/lib/request';
import type { Section } from '@/lib/site';
import { categoryPath, tagPath } from '@/lib/slug';
import { localBusinessJsonLd } from '@/lib/seo';
import { JsonLd } from './JsonLd';
import { ProductGrid } from './ProductCard';
import { ShopImage } from './ShopImage';

function ButtonLink({ href, label }: { href: string; label: string }) {
  return href.startsWith('/') ? (
    <Link href={href} className="btn btn-primary">
      {label}
    </Link>
  ) : (
    <a href={href} className="btn btn-primary" rel="noopener">
      {label}
    </a>
  );
}

function Hero({ section, first, fallbackTitle }: { section: Section; first: boolean; fallbackTitle: string }) {
  const Title = first ? 'h1' : 'h2';
  return (
    <section className={section.image ? 'relative' : 'bg-neutral-100'}>
      {section.image && <ShopImage image={section.image} alt="" sizes="100vw" eager={first} className="h-[26rem] w-full sm:h-[30rem]" />}
      <div className={section.image ? 'absolute inset-0 flex items-end bg-gradient-to-t from-black/70 to-transparent' : ''}>
        <div className={`wrap py-10 ${section.image ? 'text-white' : ''}`}>
          <Title className="max-w-xl text-3xl font-bold sm:text-5xl">{section.title || fallbackTitle}</Title>
          {section.subtitle && <p className="mt-3 max-w-xl">{section.subtitle}</p>}
          <div className="mt-5">
            <ButtonLink href={section.href ?? '/products'} label={section.buttonLabel || 'Shop now'} />
          </div>
        </div>
      </div>
    </section>
  );
}

async function Products({ shop, section }: { shop: Shop; section: Section }) {
  const { items } = await getProducts(shop.host, { category: section.category || undefined, tag: section.tag || undefined, limit: section.limit });
  if (!items.length) return null;
  const all = section.category ? categoryPath(section.category) : section.tag ? tagPath(section.tag) : '/products';
  return (
    <section className="wrap py-8">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-xl font-bold">{section.title || 'New arrivals'}</h2>
        <Link href={all} className="link shrink-0 text-sm">
          View all
        </Link>
      </div>
      <ProductGrid products={items} />
    </section>
  );
}

async function Categories({ shop, section }: { shop: Shop; section: Section }) {
  const categories = await getCategories(shop.host);
  if (!categories.length) return null;
  return (
    <section className="wrap py-8">
      <h2 className="text-xl font-bold">{section.title || 'Shop by category'}</h2>
      <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {categories.map((category) => (
          <li key={category.id} className="min-w-0">
            <Link href={categoryPath(category.slug)} className="group block">
              <div className="card overflow-hidden">
                <ShopImage image={category.cover} alt={category.name} sizes="(min-width: 640px) 25vw, 50vw" className="aspect-square w-full" />
              </div>
              <p className="mt-2 text-sm font-medium group-hover:underline">{category.name}</p>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Banner({ section }: { section: Section }) {
  if (!section.image && !section.title) return null;
  const content = (
    <div className="card relative overflow-hidden">
      {section.image && <ShopImage image={section.image} alt={section.title} sizes="(min-width: 1152px) 1120px, 100vw" className="h-40 w-full sm:h-64" />}
      {section.title && (
        <p className={section.image ? 'absolute inset-0 flex items-center justify-center bg-black/35 px-4 text-center text-2xl font-bold text-white' : 'bg-brand px-4 py-8 text-center text-xl font-bold text-on-brand'}>
          {section.title}
        </p>
      )}
    </div>
  );
  return (
    <section className="wrap py-4">
      {section.href?.startsWith('/') ? (
        <Link href={section.href} className="block">
          {content}
        </Link>
      ) : section.href ? (
        <a href={section.href} className="block" rel="noopener">
          {content}
        </a>
      ) : (
        content
      )}
    </section>
  );
}

function Text({ section }: { section: Section }) {
  const picture = section.type === 'image_text' ? section.image : null;
  if (!section.title && !section.body && !picture) return null;
  return (
    <section className={`wrap py-8 ${picture ? 'grid items-center gap-6 md:grid-cols-2' : 'text-center'}`}>
      {picture && <ShopImage image={picture} alt={section.title} sizes="(min-width: 768px) 50vw, 100vw" className="card aspect-[4/3] w-full" />}
      <div className={picture ? '' : 'mx-auto max-w-2xl'}>
        {section.title && <h2 className="text-xl font-bold">{section.title}</h2>}
        {section.body && <p className="mt-2 whitespace-pre-line leading-relaxed text-neutral-700">{section.body}</p>}
        {section.href && section.buttonLabel && (
          <div className="mt-4">
            <ButtonLink href={section.href} label={section.buttonLabel} />
          </div>
        )}
      </div>
    </section>
  );
}

const blank = (type: Section['type']): Section => ({
  id: type, type, title: '', subtitle: '', body: '', image: null, href: null, buttonLabel: '', category: '', tag: '', limit: 12,
});

/** The published home page; a shop with no sections yet gets its name, categories and newest products */
export function HomeSections({ shop }: { shop: Shop }) {
  const sections = shop.site.sections.length
    ? shop.site.sections
    : [{ ...blank('hero'), subtitle: shop.site.tagline }, blank('categories'), blank('products')];
  const hasTitle = sections[0].type === 'hero';
  const business = localBusinessJsonLd(shop);
  return (
    <>
      {business && <JsonLd data={business} />}
      {!hasTitle && <h1 className="sr-only">{shop.site.name}</h1>}
      {sections.map((section, index) => {
        const key = `${section.id}-${index}`;
        // A preview of a shop that is not live yet: the catalogue answers only after publishing
        if (!shop.catalogOpen && (section.type === 'products' || section.type === 'categories')) {
          return (
            <p key={key} className="wrap py-8 text-neutral-600">
              {section.type === 'products' ? 'Products' : 'Categories'} show here after the shop is published.
            </p>
          );
        }
        switch (section.type) {
          case 'hero':
            return <Hero key={key} section={section} first={index === 0} fallbackTitle={shop.site.name} />;
          case 'products':
            return <Products key={key} shop={shop} section={section} />;
          case 'categories':
            return <Categories key={key} shop={shop} section={section} />;
          case 'banner':
            return <Banner key={key} section={section} />;
          default:
            return <Text key={key} section={section} />;
        }
      })}
    </>
  );
}

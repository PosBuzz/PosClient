import { Prisma, PrismaClient, SlugEntity } from '@prisma/client';
import { STORE_LOCK_NAMESPACE } from './store-provisioning';
import { firstFreeSlug, slugify } from './store-slug';

/**
 * Plain helpers shared by the publishing screens and the POS screens that change the same data (categories, products).
 * Everything that writes takes the caller's transaction, which must hold the shop's store lock.
 */
type Tx = Prisma.TransactionClient;

/** Serialises changes to one shop's website data: publishing, slugs, and deleting what a published product needs */
export async function lockStore(tx: Tx, consumerId: number): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${STORE_LOCK_NAMESPACE}::int, ${consumerId}::int)`;
}

/** The address now has an owner, so an old link with the same address must stop redirecting */
export async function claimSlug(
  tx: Tx,
  consumerId: number,
  entity: SlugEntity,
  slug: string,
): Promise<void> {
  await tx.slugRedirect.deleteMany({
    where: { consumer_id: consumerId, entity, from_slug: slug },
  });
}

/**
 * Keeps old links working after a rename. The chain stays collapsed: every earlier address points straight at the new
 * one, so a visitor is never redirected twice and no loop can form.
 */
export async function recordSlugChange(
  tx: Tx,
  consumerId: number,
  entity: SlugEntity,
  from: string,
  to: string,
): Promise<void> {
  if (from === to) return;
  await claimSlug(tx, consumerId, entity, to);
  await tx.slugRedirect.updateMany({
    where: { consumer_id: consumerId, entity, to_slug: from },
    data: { to_slug: to },
  });
  await tx.slugRedirect.upsert({
    where: {
      consumer_id_entity_from_slug: {
        consumer_id: consumerId,
        entity,
        from_slug: from,
      },
    },
    create: {
      consumer_id: consumerId,
      entity,
      from_slug: from,
      to_slug: to,
    },
    update: { to_slug: to },
  });
}

/**
 * Gives every named category and tag of the shop its website row (slug, visibility, position) when it has none.
 * Categories start visible, because a published product is listed under its category. Tags start hidden: shops use them
 * for internal notes too, so a tag reaches the website only when someone shows it (Online Store, Collections).
 */
export async function ensureCollectionRows(
  tx: Tx,
  consumerId: number,
  ids: { categoryIds: number[]; tagIds: number[] },
): Promise<void> {
  if (ids.categoryIds.length) {
    const missing = await tx.category.findMany({
      where: {
        consumer_id: consumerId,
        id: { in: ids.categoryIds },
        web: { is: null },
      },
      orderBy: { id: 'asc' },
      select: { id: true, name: true },
    });
    if (missing.length) {
      const taken = new Set(
        (
          await tx.categoryWeb.findMany({
            where: { consumer_id: consumerId },
            select: { slug: true },
          })
        ).map((row) => row.slug),
      );
      for (const category of missing) {
        const slug = firstFreeSlug(slugify(category.name), taken);
        taken.add(slug);
        await claimSlug(tx, consumerId, 'CATEGORY', slug);
        await tx.categoryWeb.create({
          data: { consumer_id: consumerId, category_id: category.id, slug },
        });
      }
    }
  }
  if (ids.tagIds.length) {
    const missing = await tx.tag.findMany({
      where: {
        consumer_id: consumerId,
        id: { in: ids.tagIds },
        web: { is: null },
      },
      orderBy: { id: 'asc' },
      select: { id: true, name: true },
    });
    if (missing.length) {
      const taken = new Set(
        (
          await tx.tagWeb.findMany({
            where: { consumer_id: consumerId },
            select: { slug: true },
          })
        ).map((row) => row.slug),
      );
      for (const tag of missing) {
        const slug = firstFreeSlug(slugify(tag.name), taken);
        taken.add(slug);
        await claimSlug(tx, consumerId, 'TAG', slug);
        await tx.tagWeb.create({
          data: {
            consumer_id: consumerId,
            tag_id: tag.id,
            slug,
            is_visible: false,
          },
        });
      }
    }
  }
}

/** The category and tags of these products get their website rows (used after a published product changes in the POS) */
export async function ensureProductCollections(
  tx: Tx,
  consumerId: number,
  productIds: number[],
): Promise<void> {
  const products = await tx.product.findMany({
    where: { consumer_id: consumerId, id: { in: productIds } },
    select: { category_id: true, tags: { select: { tag_id: true } } },
  });
  await ensureCollectionRows(tx, consumerId, {
    categoryIds: products.flatMap((p) =>
      p.category_id ? [p.category_id] : [],
    ),
    tagIds: products.flatMap((p) => p.tags.map((t) => t.tag_id)),
  });
}

/** How many published products would lose their category if it were removed */
export function publishedInCategory(
  db: Tx | PrismaClient,
  consumerId: number,
  categoryId: number,
): Promise<number> {
  return db.product.count({
    where: {
      consumer_id: consumerId,
      category_id: categoryId,
      web: { is: { is_published: true } },
    },
  });
}

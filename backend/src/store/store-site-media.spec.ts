import { imageUrlTemplate, toStoreImage } from './store-image';
import { SITE_MEDIA_MAX, siteMediaIds } from './store-site-media';

describe('storefront pictures', () => {
  it('[BE-SIMG-001] every media id named anywhere in a site version is found once', () => {
    expect(
      siteMediaIds({
        site: { logo_media_id: 3 },
        seo: { og_media_id: 4 },
        home: {
          sections: [
            { settings: { media_id: 5, items: [{ media_id: 3 }] } },
            { settings: { media_ids: [6, 'x', 7], mobile_media_ids: [8] } },
          ],
        },
      }),
    ).toEqual([3, 4, 5, 6, 7, 8]);
  });

  it('[BE-SIMG-002] other numbers and impossible ids are not media ids', () => {
    expect(
      siteMediaIds({
        id: 1,
        social_media: 2,
        a: { media_id: -1 },
        b: { media_id: 1.5 },
        c: { media_id: '9' },
        d: { media_id: 2147483648 },
        e: { media_id: null },
        f: { media_ids: 12 },
      }),
    ).toEqual([]);
    expect(siteMediaIds(null)).toEqual([]);
    expect(siteMediaIds('text')).toEqual([]);
    const many = {
      media_ids: Array.from({ length: SITE_MEDIA_MAX + 5 }, (_, i) => i + 1),
    };
    expect(siteMediaIds(many)).toHaveLength(SITE_MEDIA_MAX);
  });

  it('[BE-SIMG-003] a picture is a ready URL and a width template; the public id is escaped inside it', () => {
    const image = toStoreImage(
      {
        id: 1,
        cloudinary_public_id: 'stores/7/a b?x',
        alt: 'Tee',
        width: 800,
        height: 600,
      },
      'shopcloud',
    );
    const base =
      'https://res.cloudinary.com/shopcloud/image/upload/f_auto,q_auto,c_limit';
    expect(image).toEqual({
      id: 1,
      alt: 'Tee',
      width: 800,
      height: 600,
      url: `${base},w_1200/stores/7/a%20b%3Fx`,
      url_template: `${base},w_{w}/stores/7/a%20b%3Fx`,
    });
    expect(
      toStoreImage({ ...image, cloudinary_public_id: 'p' }, undefined).url,
    ).toContain('res.cloudinary.com/demo/');
    expect(imageUrlTemplate('c', 'x')).toContain('/c/');
  });
});

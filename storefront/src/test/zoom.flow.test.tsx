// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CartProvider } from '@/components/CartProvider';
import { ProductView } from '@/components/ProductView';
import { product } from './fixtures';

vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push: () => {} }) }));

const picture = (id: number) => ({
  id,
  alt: `Picture ${id}`,
  width: 1600,
  height: 2000,
  url: `https://img.test/w_1200/p${id}`,
  url_template: `https://img.test/w_{w}/p${id}`,
  position: id,
  variant_id: null,
});
const gallery = { ...product, images: [picture(1), picture(2), picture(3)], variants: [product.variants[0]], has_variants: false };

const show = (view = gallery) =>
  render(
    <CartProvider>
      <ProductView product={view} askLinks={[]} />
    </CartProvider>,
  );
const widths = () => [...document.querySelectorAll('img')].map((img) => img.getAttribute('src') ?? '').filter((src) => src.includes('w_2000'));
const open = async () => userEvent.click(screen.getByRole('button', { name: /Enlarge the picture/ }));
const frame = () => document.querySelector('[style*="touch-action"]') as HTMLElement;

describe('product picture zoom', () => {
  it('[SF-ZOOM-010] the larger 2000 px picture is not asked for until the visitor hovers or opens the picture', async () => {
    show();
    expect(widths()).toEqual([]);
    const trigger = screen.getByRole('button', { name: /Enlarge the picture/ });
    fireEvent.pointerEnter(trigger, { pointerType: 'mouse', clientX: 10, clientY: 10 });
    expect(widths()).toEqual(['https://img.test/w_2000/p1']);
  });

  it('[SF-ZOOM-011] a finger or a pen touching the picture does not count as hovering: nothing larger is fetched until it is opened', async () => {
    show();
    fireEvent.pointerEnter(screen.getByRole('button', { name: /Enlarge the picture/ }), { pointerType: 'touch' });
    expect(widths()).toEqual([]);
    await open();
    expect(screen.getByRole('dialog', { name: 'Pictures of Cotton Panjabi' })).toBeTruthy();
    expect(widths()).toContain('https://img.test/w_2000/p1');
  });

  it('[SF-ZOOM-012] hover shows a closer look that follows the pointer once the larger picture has loaded, and goes away when the pointer leaves', () => {
    show();
    const trigger = screen.getByRole('button', { name: /Enlarge the picture/ });
    fireEvent.pointerMove(trigger, { pointerType: 'mouse', clientX: 0, clientY: 0 });
    const zoom = screen.getByTestId('hover-zoom') as HTMLImageElement;
    expect(zoom.style.opacity).toBe('0');
    fireEvent.load(zoom);
    expect(zoom.style.opacity).toBe('1');
    expect(zoom.style.transform).toBe('scale(2)');
    fireEvent.pointerLeave(trigger);
    expect(zoom.style.opacity).toBe('0');
  });

  it('[SF-ZOOM-013] a click, a tap or the Enter key opens the picture full screen; Escape and Close bring the focus back to the picture', async () => {
    show();
    const trigger = screen.getByRole('button', { name: /Enlarge the picture/ });
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    const dialog = screen.getByRole('dialog', { name: 'Pictures of Cotton Panjabi' });
    expect(within(dialog).getByText('Picture 1 of 3')).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Close' }));
    expect(document.body.style.overflow).toBe('hidden');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(document.body.style.overflow).not.toBe('hidden');
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('[SF-ZOOM-014] the buttons and the keys zoom in and out within the limits, and the arrow keys and buttons move between pictures', async () => {
    show();
    await open();
    const image = screen.getByTestId('lightbox-image');
    const scaleOf = () => /scale\(([\d.]+)\)/.exec(image.style.transform)?.[1];
    expect(scaleOf()).toBe('1');
    expect(screen.getByRole('button', { name: 'Zoom out' }).getAttribute('aria-disabled')).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(scaleOf()).toBe('1.5');
    await userEvent.keyboard('+');
    expect(scaleOf()).toBe('2.25');
    await userEvent.keyboard('-');
    expect(scaleOf()).toBe('1.5');
    for (let i = 0; i < 10; i += 1) await userEvent.keyboard('+');
    expect(scaleOf()).toBe('5');
    expect(screen.getByRole('button', { name: 'Zoom in' }).getAttribute('aria-disabled')).toBe('true');

    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByText('Picture 2 of 3')).toBeTruthy();
    // a new picture starts unzoomed
    expect(scaleOf()).toBe('1');
    await userEvent.click(screen.getByRole('button', { name: 'Next picture' }));
    expect(screen.getByText('Picture 3 of 3')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Next picture' }));
    expect(screen.getByText('Picture 1 of 3')).toBeTruthy();
    await userEvent.keyboard('{ArrowLeft}');
    expect(screen.getByText('Picture 3 of 3')).toBeTruthy();
    // the picture behind (the product page's thumbnails) follows
    expect(screen.getAllByRole('button', { name: /Picture 3/ }).some((b) => b.getAttribute('aria-pressed') === 'true')).toBe(true);
  });

  it('[SF-ZOOM-015] a sideways swipe moves to the next picture, a short one does not, and a pinch zooms', async () => {
    show();
    await open();
    const stage = frame();
    const drag = (from: number, to: number, id = 1) => {
      fireEvent.pointerDown(stage, { pointerId: id, clientX: from, clientY: 100 });
      fireEvent.pointerMove(stage, { pointerId: id, clientX: to, clientY: 100 });
      fireEvent.pointerUp(stage, { pointerId: id, clientX: to, clientY: 100 });
    };
    drag(200, 180);
    expect(screen.getByText('Picture 1 of 3')).toBeTruthy();
    drag(300, 100);
    expect(screen.getByText('Picture 2 of 3')).toBeTruthy();
    drag(100, 300);
    expect(screen.getByText('Picture 1 of 3')).toBeTruthy();

    const image = screen.getByTestId('lightbox-image');
    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerDown(stage, { pointerId: 2, clientX: 200, clientY: 100 });
    fireEvent.pointerMove(stage, { pointerId: 2, clientX: 300, clientY: 100 });
    expect(image.style.transform).toContain('scale(2)');
    fireEvent.pointerUp(stage, { pointerId: 2, clientX: 300, clientY: 100 });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 100, clientY: 100 });
    // lifting the fingers after a pinch is neither a swipe nor a tap: the picture stays, zoomed
    expect(screen.getByText('Picture 1 of 3')).toBeTruthy();
    expect(image.style.transform).toContain('scale(2)');
    // zoomed in, the same drag moves the picture instead of changing it
    drag(200, 100, 3);
    expect(screen.getByText('Picture 1 of 3')).toBeTruthy();
  });

  it('[SF-ZOOM-016] a product with one picture shows no previous or next buttons, and the keyboard cannot leave the dialog', async () => {
    show({ ...gallery, images: [picture(1)] });
    await open();
    expect(screen.queryByRole('button', { name: 'Next picture' })).toBeNull();
    const dialog = screen.getByRole('dialog');
    const last = within(dialog).getByRole('button', { name: 'Close' });
    last.focus();
    await userEvent.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await userEvent.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('[SF-ZOOM-017] a product without a picture still shows the "No picture" place holder and nothing to zoom', () => {
    show({ ...gallery, images: [], image: null });
    expect(screen.getByRole('img', { name: 'Cotton Panjabi' }).textContent).toBe('No picture');
    expect(screen.queryByRole('button', { name: /Enlarge the picture/ })).toBeNull();
  });
});

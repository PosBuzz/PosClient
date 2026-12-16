import { notFound } from 'next/navigation';

/** Any other address on a shop is its own "not found" page, with the shop's header */
export default function Unknown() {
  notFound();
}

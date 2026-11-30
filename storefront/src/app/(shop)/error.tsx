'use client';

/** Never the framework's own words: a visitor gets a plain message and a way to try again */
export default function ShopError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="wrap py-20 text-center" role="alert">
      <h1 className="text-2xl font-bold">Something went wrong</h1>
      <p className="mt-2 text-neutral-600">We could not load this page. Please try again.</p>
      <button type="button" className="btn btn-primary mt-6" onClick={reset}>
        Try again
      </button>
    </div>
  );
}

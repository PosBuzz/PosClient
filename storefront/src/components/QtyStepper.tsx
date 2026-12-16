'use client';

export function QtyStepper({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (value: number) => void }) {
  const button = 'h-10 w-10 cursor-pointer text-lg disabled:cursor-not-allowed disabled:opacity-35';
  return (
    <div className="card inline-flex items-center border border-neutral-300 bg-white" role="group" aria-label={`Quantity of ${label}`}>
      <button type="button" className={button} onClick={() => onChange(Math.min(value - 1, max))} disabled={value <= 1} aria-label="Decrease quantity">
        −
      </button>
      <output className="min-w-8 text-center text-sm font-semibold">{value}</output>
      <button type="button" className={button} onClick={() => onChange(value + 1)} disabled={value >= max} aria-label="Increase quantity">
        +
      </button>
    </div>
  );
}

'use client';

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** Quantity box with - and + buttons: steps of 1, or of 0.5 for something sold by weight or volume (1.5 kg) */
export function QtyStepper({ label, value, max, step = 1, onChange }: { label: string; value: number; max: number; step?: number; onChange: (value: number) => void }) {
  const button = 'h-10 w-10 cursor-pointer text-lg disabled:cursor-not-allowed disabled:opacity-35';
  const least = step < 1 ? step : 1;
  return (
    <div className="card inline-flex items-center border border-neutral-300 bg-white" role="group" aria-label={`Quantity of ${label}`}>
      <button type="button" className={button} onClick={() => onChange(Math.min(round3(value - step), max))} disabled={round3(value - step) < least} aria-label="Decrease quantity">
        −
      </button>
      <output className="min-w-8 text-center text-sm font-semibold">{value}</output>
      <button type="button" className={button} onClick={() => onChange(Math.min(round3(value + step), max))} disabled={value >= max} aria-label="Increase quantity">
        +
      </button>
    </div>
  );
}

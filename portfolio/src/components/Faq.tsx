import { Faq as FaqItem } from "@/lib/constants";

export function Faq({ items }: { items: FaqItem[] }) {
  return (
    <div className="divide-y divide-line rounded-xl border border-line bg-white">
      {items.map((item) => (
        <details key={item.question} className="group p-5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-lg font-semibold">
            {item.question}
            <span aria-hidden="true" className="text-2xl text-brand transition group-open:rotate-45">+</span>
          </summary>
          <p className="mt-3 text-base text-muted">{item.answer}</p>
        </details>
      ))}
    </div>
  );
}

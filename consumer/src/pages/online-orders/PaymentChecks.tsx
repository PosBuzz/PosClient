import dayjs from "dayjs";
import { PaymentCheckEntry } from "../../types/store.types";

const SOURCE: Record<PaymentCheckEntry["source"], string> = {
  RETURN: "Customer came back",
  IPN: "Gateway notice",
  RECHECK: "Automatic recheck",
  STAFF: "Checked by staff",
};
const SAID: Record<string, string> = {
  PAID: "paid",
  PENDING: "not paid yet",
  FAILED: "failed",
  CANCELLED: "cancelled",
  ERROR: "could not be asked",
};
const RESULT: Record<string, string> = {
  CREATED: "still open",
  REDIRECTED: "still open",
};

/** Every time the gateway was asked about one payment: when, why, what was said and where it left the payment */
export default function PaymentChecks({ checks }: { checks: PaymentCheckEntry[] }) {
  return (
    <details style={{ marginTop: 6 }}>
      <summary style={{ cursor: "pointer" }}>History of checks ({checks.length})</summary>
      <ol style={{ paddingLeft: 18, margin: "6px 0 0", overflowWrap: "anywhere" }}>
        {checks.map((c) => (
          <li key={c.id} style={{ marginBottom: 6 }}>
            <div>
              <strong>{SOURCE[c.source]}</strong>, {dayjs(c.at).format("MMM DD, YYYY HH:mm")}
            </div>
            <div>
              {c.hint && c.hint !== "PENDING"
                ? `${c.source === "IPN" ? "The notice" : "The browser"} said ${SAID[c.hint] ?? c.hint.toLowerCase()}. `
                : ""}
              Gateway: {SAID[c.gateway_status] ?? c.gateway_status.toLowerCase()}. Payment{" "}
              {RESULT[c.result_status] ?? c.result_status.replace("_", " ").toLowerCase()}.
            </div>
            {c.note ? <div>{c.note.replace(/_/g, " ")}</div> : null}
            {c.answer && Object.keys(c.answer).length ? (
              <details>
                <summary style={{ cursor: "pointer" }}>Gateway answer</summary>
                <pre style={{ whiteSpace: "pre-wrap", fontSize: 12, maxHeight: 200, overflow: "auto" }}>
                  {JSON.stringify(c.answer, null, 2)}
                </pre>
              </details>
            ) : null}
          </li>
        ))}
      </ol>
    </details>
  );
}

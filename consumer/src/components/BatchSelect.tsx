import { Select } from "antd";
import { useQuery } from "@tanstack/react-query";
import dayjs from "dayjs";
import { inventoryApi } from "../api/inventory-api";
import { queryKeys } from "../constants/queryKeys";

interface BatchSelectProps {
  variantId: number;
  branchId: number | undefined;
  /** The batch chosen for the line; empty means the system picks (oldest first) */
  value?: number;
  onChange: (batch: { id: number; batch_number: string } | null) => void;
}

/** True when a batch's expiry date is before today (the server refuses to sell it) */
export const isExpired = (expiry?: string | null, now = dayjs()) =>
  !!expiry && dayjs(expiry).endOf("day").isBefore(now);

/**
 * Lets the cashier sell from a particular batch of a variant instead of the oldest one. Batches that are used up or expired
 * can be seen but not chosen.
 */
export function BatchSelect({
  variantId,
  branchId,
  value,
  onChange,
}: BatchSelectProps) {
  const batches = useQuery({
    queryKey: [queryKeys.batches, "for-sale", variantId, branchId],
    queryFn: () =>
      inventoryApi.getBatches({
        variant_id: variantId,
        branch_id: branchId,
        limit: 100,
      }),
    enabled: !!branchId,
  });
  const options = (batches.data?.data ?? []).map((batch) => {
    const free = batch.quantity - (batch.reserved_quantity ?? 0);
    const expired = isExpired(batch.expiry_date);
    const expiry = batch.expiry_date
      ? ` · exp ${dayjs(batch.expiry_date).format("DD/MM/YYYY")}`
      : "";
    return {
      value: batch.id,
      label: `${batch.batch_number} · ${free} left${expiry}${expired ? " (expired)" : ""}`,
      disabled: expired || free <= 0,
      batch_number: batch.batch_number,
    };
  });
  if (options.length < 2 && value === undefined) return null;
  return (
    <Select
      size="small"
      allowClear
      style={{ minWidth: 150 }}
      placeholder="Batch: oldest first"
      aria-label="Batch to sell from"
      loading={batches.isLoading}
      value={value}
      options={options}
      onChange={(id) => {
        const option = options.find((item) => item.value === id);
        onChange(
          option
            ? { id: option.value, batch_number: option.batch_number }
            : null,
        );
      }}
      onClear={() => onChange(null)}
    />
  );
}

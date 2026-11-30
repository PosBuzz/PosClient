import { useQuery } from "@tanstack/react-query";
import { Select } from "antd";
import { endpoints } from "../../api/endpoints";
import { get } from "../../api/http";
import type { ShopOption } from "./types";

/** Pick one shop; the lists are the consumers the admin already manages */
export default function ShopSelect({
  value,
  onChange,
}: {
  value: number | undefined;
  onChange: (id: number | undefined) => void;
}) {
  const shops = useQuery<ShopOption[]>({
    queryKey: ["messaging-shop-options"],
    queryFn: () => get(endpoints.consumer),
    staleTime: 60_000,
  });
  return (
    <Select
      showSearch
      allowClear
      aria-label="Shop"
      placeholder="Choose a shop"
      style={{ minWidth: 260 }}
      loading={shops.isLoading}
      value={value}
      onChange={onChange}
      optionFilterProp="label"
      options={(shops.data ?? []).map((s) => ({
        value: s.id,
        label: `${s.company_name} (#${s.id})`,
      }))}
    />
  );
}

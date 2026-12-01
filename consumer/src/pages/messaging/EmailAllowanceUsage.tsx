import { useQuery } from "@tanstack/react-query";
import { Alert, Progress } from "antd";
import { campaignsApi } from "../../api/campaigns-api";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import type { EmailAllowance } from "../../types/campaigns.types";

export const countText = (n: number) => n.toLocaleString("en-US");

/** The sentence under the bar, e.g. "1,240 of 5,000 emails this month. Resets on 1 January." */
export const usageText = (a: EmailAllowance) =>
  `${countText(a.used)} of ${countText(a.limit ?? 0)} emails this month. Resets on ${a.resets_text}.`;

/**
 * How much of the plan's monthly campaign email allowance is used (D-120). Renders nothing when the plan has no limit, so a shop
 * without an allowance sees no change. Top-up packs are a later addition: the used-up state says when the allowance resets.
 */
export default function EmailAllowanceUsage({
  className,
}: {
  className?: string;
}) {
  const allowance = useQuery({
    queryKey: [queryKeys.campaignEmailAllowance],
    queryFn: campaignsApi.emailAllowance,
    staleTime: queryStaleTimeMap[queryKeys.campaignEmailAllowance],
  });
  const data = allowance.data;
  if (!data || data.limit === null) return null;
  const percent = data.limit === 0 ? 100 : Math.min(100, (data.used / data.limit) * 100);
  const usedUp = (data.remaining ?? 0) <= 0;
  return (
    <div className={className} data-testid="email-allowance">
      <div style={{ fontWeight: 500 }}>Email allowance</div>
      <Progress
        percent={Math.round(percent)}
        showInfo={false}
        status={usedUp ? "exception" : percent >= 80 ? "normal" : "active"}
        strokeColor={usedUp ? undefined : percent >= 80 ? "#d48806" : undefined}
        aria-label="Email allowance used this month"
      />
      <div>{usageText(data)}</div>
      {usedUp ? (
        <Alert
          className="mt-2"
          type="warning"
          showIcon
          message="The allowance is used up. Campaign emails cannot be sent until it resets, and running campaigns pause."
        />
      ) : null}
    </div>
  );
}

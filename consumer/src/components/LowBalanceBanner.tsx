import { useQuery } from "@tanstack/react-query";
import { Alert } from "antd";
import { smsApi } from "../api/sms-api";
import { queryKeys, queryStaleTimeMap } from "../constants/queryKeys";
import { formatPoisha } from "../utils/sms-money";

/**
 * The in-app low-balance alert (PLAN 22.2, Q6). At zero nothing is sent at all (no overdraft), so that case is an error
 * saying so; below the shop's own threshold it is a warning. Hidden while the balance is fine or still loading.
 */
export default function LowBalanceBanner() {
  const { data } = useQuery({
    queryKey: [queryKeys.smsBalance],
    queryFn: smsApi.balance,
    staleTime: queryStaleTimeMap[queryKeys.smsBalance],
  });
  if (!data?.low) return null;
  const empty = data.balancePoisha <= 0;
  return (
    <Alert
      className="mb-4!"
      showIcon
      type={empty ? "error" : "warning"}
      message={
        empty
          ? "Your SMS credit is finished. No message is sent until you top up."
          : `Your SMS credit is low: ${formatPoisha(data.balancePoisha)} left.`
      }
      description={`The alert starts below ${formatPoisha(data.lowBalanceThresholdPoisha)}. Ask PosBuzz support to add credit.`}
    />
  );
}

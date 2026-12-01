import { Tabs } from "antd";
import { useSearchParams } from "react-router-dom";
import PageTitle from "../../components/PageTitle";
import { setPageTitle } from "../../utils/setPageTitle";
import CampaignReportTab from "./campaign-report";
import TrackingConnectTab from "./tracking-connect";

/** Online Store → Tracking & Attribution (PLAN 27.6) */
export default function OnlineStoreTracking() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "connect" ? "connect" : "report";
  return (
    <>
      {setPageTitle("Online Store Tracking & Attribution")}
      <PageTitle
        title="Tracking & Attribution"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Online Store" },
          { title: "Tracking & Attribution" },
        ]}
      />
      <Tabs
        activeKey={tab}
        onChange={(next) => setParams({ tab: next })}
        destroyOnHidden
        items={[
          {
            key: "report",
            label: "Sales by campaign",
            children: <CampaignReportTab />,
          },
          {
            key: "connect",
            label: "Connect Pixel & GA4",
            children: <TrackingConnectTab />,
          },
        ]}
      />
    </>
  );
}

import { Tabs } from "antd";
import PageTitle from "../../components/PageTitle";
import { setPageTitle } from "../../utils/setPageTitle";
import ControlsTab from "./ControlsTab";
import CreditTab from "./CreditTab";
import PreviewTab from "./PreviewTab";
import PricesTab from "./PricesTab";
import ReviewTab from "./ReviewTab";
import SendersTab from "./SendersTab";

/** Super-admin SMS: prices, shop credit, sender IDs and masking requests, content review, kill switches (PLAN 22.5) */
export default function Messaging() {
  return (
    <>
      {setPageTitle("Messaging")}
      <PageTitle
        title="Messaging (SMS)"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Messaging" },
        ]}
      />
      <Tabs
        items={[
          { key: "credit", label: "Credit", children: <CreditTab /> },
          { key: "prices", label: "Prices", children: <PricesTab /> },
          { key: "senders", label: "Sender IDs", children: <SendersTab /> },
          { key: "review", label: "Content review", children: <ReviewTab /> },
          { key: "controls", label: "Controls", children: <ControlsTab /> },
          {
            key: "preview",
            label: "Message preview",
            children: <PreviewTab />,
          },
        ]}
      />
    </>
  );
}

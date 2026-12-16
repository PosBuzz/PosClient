import { CloudUploadOutlined } from "@ant-design/icons";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button, Tabs, Tooltip } from "antd";
import { endpoints } from "../../api/endpoints";
import { get, post } from "../../api/http";
import PageTitle from "../../components/PageTitle";
import { useMessageStore } from "../../stores/messageStore";
import { setPageTitle } from "../../utils/setPageTitle";
import Leads from "./_Leads";
import SettingsForm from "./_SettingsForm";
import { getErrorMessage } from "../../utils/api-error";

const title = "Portfolio Site";

const PublishButton = () => {
  const { messageApi } = useMessageStore();

  const { data: publishStatus } = useQuery({
    queryKey: ["portfolio-publish-status"],
    queryFn: () => get(endpoints.portfolioPublishStatus),
  });

  const publish = useMutation({
    mutationFn: () => post(endpoints.portfolioRevalidate, {}),
    onSuccess: (result: { revalidated: boolean; reason?: string }) =>
      result?.revalidated
        ? messageApi?.success("Site refreshed — edits are live now")
        : messageApi?.warning(
            "Could not reach the site; it will pick up the changes on its next refresh",
          ),
    onError: (error) =>
      messageApi?.error(getErrorMessage(error, "Publish failed")),
  });

  const configured = publishStatus?.configured;

  return (
    <Tooltip
      title={
        configured
          ? "Content edits publish automatically. Use this to force an immediate refresh."
          : "Publish hook is not configured; the site refreshes on its own schedule."
      }
    >
      <Button
        icon={<CloudUploadOutlined />}
        loading={publish.isPending}
        disabled={!configured}
        onClick={() => publish.mutate()}
      >
        Publish now
      </Button>
    </Tooltip>
  );
};

const Portfolio = () => (
  <>
    {setPageTitle(title)}
    <PageTitle
      title={title}
      breadcrumbs={[{ title: "Dashboard", href: "/" }, { title }]}
      rightSection={<PublishButton />}
    />

    <Tabs
      destroyInactiveTabPane
      items={[
        {
          key: "leads",
          label: "Leads",
          children: <Leads />,
        },
        {
          key: "settings",
          label: "Site Settings",
          children: <SettingsForm />,
        },
      ]}
    />
  </>
);

export default Portfolio;

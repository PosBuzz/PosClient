import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Radio,
  Select,
  Space,
  Switch,
  Tabs,
  Tag,
} from "antd";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { storeApi } from "../../api/store-api";
import PageTitle from "../../components/PageTitle";
import { PlanFeatures } from "../../constants/planFeatures";
import { Permissions } from "../../constants/permissions";
import { usePlanFeatures } from "../../hooks/usePlanFeatures";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import type { StoreSettings } from "../../types/store.types";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";
import DomainTab from "./domain-tab";
import OrderMessagesCard from "./OrderMessagesCard";

const STATUS: Record<string, { color: string; text: string }> = {
  LIVE: { color: "green", text: "Live" },
  DRAFT: { color: "default", text: "Not published" },
  SUSPENDED: { color: "red", text: "Closed" },
};

interface SettingsForm {
  inside: number | null;
  outside: number | null;
  freeOver: number | null;
  freeScope: "ALL" | "INSIDE_DHAKA";
  fewLeft: number | null;
  holdHours: number | null;
  cod: boolean;
  codText: string;
  branchName: string;
}
const toForm = (s: StoreSettings): SettingsForm => ({
  inside: s.delivery?.inside_dhaka ?? 0,
  outside: s.delivery?.outside_dhaka ?? 0,
  freeOver: s.delivery?.free_over ?? null,
  freeScope: s.delivery?.free_over_scope ?? "ALL",
  fewLeft: s.delivery?.few_left_threshold ?? 5,
  holdHours: s.delivery?.hold_expiry_hours ?? 48,
  cod: s.payment_methods.find((m) => m.method === "COD")?.enabled ?? true,
  codText:
    s.payment_methods.find((m) => m.method === "COD")?.instructions ?? "",
  branchName: s.online_branch?.name ?? "",
});

/**
 * Online Store → Settings: the site's status, delivery fees, cash on delivery, hold time and the Online branch, and on
 * the Domain tab the website's addresses. The chosen tab is in the URL.
 */
export default function OnlineStoreSettings() {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  // Own web addresses are not offered at launch (D-136): without the plan feature the Domain tab is not shown at all
  const { hasFeature } = usePlanFeatures();
  const domainsOn = hasFeature(PlanFeatures.onlineStoreCustomDomains);
  const tab = params.get("tab") === "domain" && domainsOn ? "domain" : "store";
  const { messageApi } = useMessageStore();
  const permissions = useAuthStore((s) => s.user?.permissions ?? []);
  const canSettings = permissions.includes(Permissions.online_store_settings);
  const canPublish = permissions.includes(Permissions.online_store_publish);
  const query = useQuery({
    queryKey: [queryKeys.storeSettings],
    queryFn: storeApi.settings,
    staleTime: queryStaleTimeMap[queryKeys.storeSettings],
  });
  const [form, setForm] = useState<SettingsForm | null>(null);
  const [branchId, setBranchId] = useState<number | undefined>();
  useEffect(() => {
    if (query.data) setForm(toForm(query.data));
  }, [query.data]);

  const settled = (data: StoreSettings, text: string) => {
    queryClient.setQueryData([queryKeys.storeSettings], data);
    messageApi?.success(text);
  };
  const fail = (error: unknown) =>
    messageApi?.error(getErrorMessage(error, "The change could not be saved."));
  const save = useMutation({
    mutationFn: storeApi.updateSettings,
    onSuccess: (data) => settled(data, "Settings saved."),
    onError: fail,
  });
  const publish = useMutation({
    mutationFn: storeApi.publishSite,
    onSuccess: (data) => settled(data, "The website is live."),
    onError: fail,
  });
  const unpublish = useMutation({
    mutationFn: storeApi.unpublishSite,
    onSuccess: (data) => settled(data, "The website is offline."),
    onError: fail,
  });
  const branch = useMutation({
    mutationFn: storeApi.chooseOnlineBranch,
    onSuccess: (data) => settled(data, "The Online branch was changed."),
    onError: fail,
  });

  const data = query.data;
  const set = (change: Partial<SettingsForm>) =>
    setForm((f) => (f ? { ...f, ...change } : f));
  const submit = () => {
    if (!form || form.inside === null || form.outside === null) {
      messageApi?.error("Enter both delivery fees.");
      return;
    }
    save.mutate({
      inside_dhaka: form.inside,
      outside_dhaka: form.outside,
      free_over: form.freeOver,
      free_over_scope: form.freeScope,
      few_left_threshold: form.fewLeft ?? 5,
      hold_expiry_hours: form.holdHours ?? 48,
      cod_enabled: form.cod,
      cod_instructions: form.codText.trim() || null,
      online_branch_name: form.branchName.trim() || undefined,
    });
  };

  return (
    <>
      {setPageTitle("Online Store settings")}
      <PageTitle
        title="Online Store settings"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Online Store" },
          { title: "Settings" },
        ]}
      />
      <Tabs
        activeKey={tab}
        onChange={(key) => setParams({ tab: key }, { replace: true })}
        items={[
          { key: "store", label: "Store" },
          ...(domainsOn ? [{ key: "domain", label: "Domain" }] : []),
        ]}
      />
      {tab === "domain" ? <DomainTab canEdit={canSettings} /> : null}
      {query.isError ? (
        <Alert
          type="error"
          className="mb-4!"
          message={getErrorMessage(
            query.error,
            "The settings could not be loaded.",
          )}
        />
      ) : null}
      {data && tab === "store" ? (
        <Space direction="vertical" size="middle" style={{ width: "100%" }}>
          <Card title="Website status">
            <Space wrap>
              <Tag color={STATUS[data.store.status].color}>
                {STATUS[data.store.status].text}
              </Tag>
              {data.domains[0] ? <span>{data.domains[0].hostname}</span> : null}
              {data.store.status === "SUSPENDED" ? (
                <span>Your plan no longer includes the Online Store.</span>
              ) : null}
              {canPublish && data.store.status === "DRAFT" ? (
                <Button
                  type="primary"
                  loading={publish.isPending}
                  onClick={() => publish.mutate()}
                >
                  Publish website
                </Button>
              ) : null}
              {canPublish && data.store.status === "LIVE" ? (
                <Popconfirm
                  title="Take the website offline?"
                  okText="Take offline"
                  onConfirm={() => unpublish.mutate()}
                >
                  <Button danger loading={unpublish.isPending}>
                    Take website offline
                  </Button>
                </Popconfirm>
              ) : null}
            </Space>
          </Card>
          {form ? (
            <Card title="Delivery, payment and stock">
              <Form layout="vertical" disabled={!canSettings}>
                <Space wrap size="large" align="start">
                  <Form.Item label="Delivery inside Dhaka (৳)">
                    <InputNumber
                      aria-label="Delivery inside Dhaka"
                      min={0}
                      max={100000}
                      precision={2}
                      value={form.inside}
                      onChange={(v) => set({ inside: v })}
                    />
                  </Form.Item>
                  <Form.Item label="Delivery outside Dhaka (৳)">
                    <InputNumber
                      aria-label="Delivery outside Dhaka"
                      min={0}
                      max={100000}
                      precision={2}
                      value={form.outside}
                      onChange={(v) => set({ outside: v })}
                    />
                  </Form.Item>
                  <Form.Item label="Free delivery over (৳, empty for never)">
                    <InputNumber
                      aria-label="Free delivery over"
                      min={0}
                      max={10000000}
                      precision={2}
                      value={form.freeOver}
                      onChange={(v) => set({ freeOver: v })}
                    />
                  </Form.Item>
                </Space>
                <Form.Item label="Free delivery applies to">
                  <Radio.Group
                    value={form.freeScope}
                    onChange={(e) => set({ freeScope: e.target.value })}
                    options={[
                      { value: "ALL", label: "All orders" },
                      { value: "INSIDE_DHAKA", label: "Inside Dhaka only" },
                    ]}
                  />
                </Form.Item>
                <Space wrap size="large" align="start">
                  <Form.Item label='Show "Only N left" at or below'>
                    <InputNumber
                      aria-label="Show only N left at or below"
                      min={0}
                      max={1000}
                      precision={0}
                      value={form.fewLeft}
                      onChange={(v) => set({ fewLeft: v })}
                    />
                  </Form.Item>
                  <Form.Item
                    label="Release held stock of unconfirmed web orders after (hours)"
                    extra="1 to 720. The default is 48."
                  >
                    <InputNumber
                      aria-label="Hold expiry in hours"
                      min={1}
                      max={720}
                      precision={0}
                      value={form.holdHours}
                      onChange={(v) => set({ holdHours: v })}
                    />
                  </Form.Item>
                </Space>
                <Form.Item>
                  <Switch
                    aria-label="Cash on delivery"
                    checked={form.cod}
                    onChange={(cod) => set({ cod })}
                    style={{ marginRight: 8 }}
                  />
                  Cash on delivery
                </Form.Item>
                <Form.Item label="Text shown with cash on delivery">
                  <Input.TextArea
                    aria-label="Cash on delivery text"
                    rows={2}
                    maxLength={500}
                    value={form.codText}
                    onChange={(e) => set({ codText: e.target.value })}
                  />
                </Form.Item>
                <Form.Item label="Name of the Online branch">
                  <Input
                    aria-label="Name of the Online branch"
                    maxLength={80}
                    value={form.branchName}
                    onChange={(e) => set({ branchName: e.target.value })}
                  />
                </Form.Item>
                {canSettings ? (
                  <Button
                    type="primary"
                    loading={save.isPending}
                    onClick={submit}
                  >
                    Save settings
                  </Button>
                ) : null}
              </Form>
            </Card>
          ) : null}
          <OrderMessagesCard />
          {canSettings ? (
            <Card title="Sell from another branch">
              <p>
                The website sells the stock of the Online branch (
                {data.online_branch?.name}). Pick a different branch if your
                stock is kept elsewhere.
              </p>
              <Space wrap>
                <Select
                  aria-label="Branch to sell from"
                  style={{ minWidth: 220 }}
                  placeholder="Choose a branch"
                  value={branchId}
                  onChange={setBranchId}
                  options={data.branches
                    .filter((b) => !b.is_main && !b.is_online)
                    .map((b) => ({ value: b.id, label: b.name }))}
                />
                <Popconfirm
                  title="Change the Online branch?"
                  description="Orders from the website will use this branch's stock."
                  disabled={branchId === undefined}
                  onConfirm={() =>
                    branchId !== undefined && branch.mutate(branchId)
                  }
                >
                  <Button
                    disabled={branchId === undefined}
                    loading={branch.isPending}
                  >
                    Use this branch
                  </Button>
                </Popconfirm>
              </Space>
            </Card>
          ) : null}
        </Space>
      ) : null}
    </>
  );
}

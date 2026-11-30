import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
} from "antd";
import { useState } from "react";
import { campaignsApi } from "../../api/campaigns-api";
import { promotionApi } from "../../api/promotion-api";
import PageTitle from "../../components/PageTitle";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useCan } from "../../hooks/useCan";
import { useMessageStore } from "../../stores/messageStore";
import type { PromoCode } from "../../types/campaigns.types";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";

/** Messaging → Promo codes: a code a customer gives at the counter or online, tied to a promotion. */
export default function PromoCodes() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const canEdit = useCan(Permissions.campaigns_create);
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [promotionId, setPromotionId] = useState<number | undefined>();
  const [max, setMax] = useState<number | null>(null);
  const [expires, setExpires] = useState("");
  const [error, setError] = useState<string | null>(null);
  const list = useQuery({
    queryKey: [queryKeys.promoCodes],
    queryFn: campaignsApi.promoCodes,
    staleTime: queryStaleTimeMap[queryKeys.promoCodes],
  });
  const promotions = useQuery({
    queryKey: ["promotions-for-campaigns"],
    queryFn: promotionApi.getPromotions,
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: [queryKeys.promoCodes] });
  const create = useMutation({
    mutationFn: () =>
      campaignsApi.createPromoCode({
        code,
        promotion_id: promotionId as number,
        max_redemptions: max,
        expires_at: expires
          ? new Date(`${expires}T23:59:59+06:00`).toISOString()
          : null,
      }),
    onSuccess: () => {
      setOpen(false);
      refresh();
      messageApi?.success("Code saved");
    },
    onError: (e) => setError(getErrorMessage(e, "Could not save the code.")),
  });
  const toggle = useMutation({
    mutationFn: ({ id, active }: { id: number; active: boolean }) =>
      campaignsApi.updatePromoCode(id, { active }),
    onSuccess: refresh,
    onError: (e) =>
      messageApi?.error(getErrorMessage(e, "Could not change the code.")),
  });
  const remove = useMutation({
    mutationFn: (id: number) => campaignsApi.removePromoCode(id),
    onSuccess: () => {
      refresh();
      messageApi?.success("Code deleted");
    },
    onError: (e) =>
      messageApi?.error(getErrorMessage(e, "Could not delete the code.")),
  });

  return (
    <>
      {setPageTitle("Promo codes")}
      <PageTitle
        title="Promo codes"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Promo codes" },
        ]}
        rightSection={
          canEdit ? (
            <Button
              type="primary"
              onClick={() => {
                setCode("");
                setPromotionId(undefined);
                setMax(null);
                setExpires("");
                setError(null);
                setOpen(true);
              }}
            >
              New code
            </Button>
          ) : undefined
        }
      />
      <Card>
        {list.isError ? (
          <p role="alert">
            {getErrorMessage(list.error, "Could not load the codes.")}
          </p>
        ) : (
          <Table<PromoCode>
            size="small"
            rowKey="id"
            loading={list.isLoading}
            pagination={false}
            scroll={{ x: true }}
            dataSource={list.data?.items ?? []}
            locale={{ emptyText: "No codes yet" }}
            columns={[
              { title: "Code", dataIndex: "code" },
              {
                title: "Kind",
                dataIndex: "kind",
                render: (k: PromoCode["kind"]) => (
                  <Tag>{k === "SHARED" ? "Shared" : "Single-use"}</Tag>
                ),
              },
              {
                title: "Offer",
                dataIndex: "promotion",
                render: (p: PromoCode["promotion"]) => p.name,
              },
              {
                title: "Used",
                key: "used",
                align: "right",
                render: (_: unknown, c) =>
                  `${c.redeemed_count}${c.max_redemptions ? ` of ${c.max_redemptions}` : ""}`,
              },
              {
                title: "Expires",
                dataIndex: "expires_at",
                render: (v: string | null) =>
                  v ? new Date(v).toLocaleDateString() : "Never",
              },
              {
                title: "On",
                dataIndex: "active",
                render: (active: boolean, c) => (
                  <Switch
                    aria-label={`Code ${c.code} on`}
                    checked={active}
                    disabled={!canEdit}
                    onChange={(on) => toggle.mutate({ id: c.id, active: on })}
                  />
                ),
              },
              {
                title: "",
                key: "actions",
                render: (_: unknown, c) =>
                  canEdit && c.redeemed_count === 0 ? (
                    <Popconfirm
                      title="Delete this code?"
                      onConfirm={() => remove.mutate(c.id)}
                    >
                      <Button type="link" danger>
                        Delete
                      </Button>
                    </Popconfirm>
                  ) : null,
              },
            ]}
          />
        )}
      </Card>
      <Modal
        open={open}
        title="New promo code"
        onCancel={() => setOpen(false)}
        onOk={() => create.mutate()}
        okText="Save"
        confirmLoading={create.isPending}
        okButtonProps={{ disabled: !code.trim() || !promotionId }}
      >
        <Form layout="vertical">
          <Form.Item label="Code (letters and digits, for example EID20)">
            <Input
              aria-label="Code"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              maxLength={32}
            />
          </Form.Item>
          <Form.Item label="Offer">
            <Select
              aria-label="Offer"
              value={promotionId}
              onChange={setPromotionId}
              options={(promotions.data ?? []).map((p) => ({
                value: p.id,
                label: p.name,
              }))}
            />
          </Form.Item>
          <Space wrap>
            <label className="flex flex-col gap-1">
              <span>Most uses (empty = no limit)</span>
              <InputNumber
                aria-label="Most uses"
                min={1}
                value={max}
                onChange={setMax}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>Last day (optional)</span>
              <Input
                type="date"
                aria-label="Last day"
                value={expires}
                onChange={(e) => setExpires(e.target.value)}
              />
            </label>
          </Space>
        </Form>
        {error ? <p role="alert">{error}</p> : null}
      </Modal>
    </>
  );
}

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Card,
  Checkbox,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Space,
  Switch,
  Table,
} from "antd";
import { useEffect, useState } from "react";
import { campaignsApi } from "../../api/campaigns-api";
import PageTitle from "../../components/PageTitle";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useCan } from "../../hooks/useCan";
import { useMessageStore } from "../../stores/messageStore";
import type { Audience, SegmentFilter } from "../../types/campaigns.types";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";

type NumberKey =
  | "min_spent"
  | "max_spent"
  | "min_orders"
  | "max_orders"
  | "last_purchase_days_min"
  | "last_purchase_days_max"
  | "min_points"
  | "max_points";

const NUMBER_FIELDS: { key: NumberKey; label: string }[] = [
  { key: "min_spent", label: "Spent at least (taka)" },
  { key: "max_spent", label: "Spent at most (taka)" },
  { key: "min_orders", label: "At least this many orders" },
  { key: "max_orders", label: "At most this many orders" },
  { key: "last_purchase_days_min", label: "Has not bought for (days)" },
  { key: "last_purchase_days_max", label: "Bought within (days)" },
  { key: "min_points", label: "Reward points at least" },
  { key: "max_points", label: "Reward points at most" },
];

/** What the filter says in words, for the table */
export function describeFilter(filter: SegmentFilter): string {
  if (filter.mode === "LIST") {
    return `${filter.phones?.length ?? 0} listed numbers`;
  }
  const parts: string[] = [];
  for (const { key, label } of NUMBER_FIELDS) {
    if (filter[key] !== undefined) parts.push(`${label}: ${filter[key]}`);
  }
  if (filter.never_purchased) parts.push("Never bought");
  if (filter.has_due) parts.push("Owes money");
  if (filter.ordered_online) parts.push("Ordered online");
  if (filter.has_email) parts.push("Has an email");
  if (filter.birthday_month)
    {parts.push(`Birthday month ${filter.birthday_month}`);}
  if (filter.customer_types?.length) {
    parts.push(`Type: ${filter.customer_types.join(", ")}`);
  }
  return parts.length ? parts.join("; ") : "Every customer";
}

const toList = (text: string) =>
  text
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

/** Messaging → Audiences: saved groups of customers, with a live count while the rules are built. */
export default function Audiences() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const canEdit = useCan(Permissions.campaigns_create);
  const [editing, setEditing] = useState<Audience | "new" | null>(null);
  const [name, setName] = useState("");
  const [filter, setFilter] = useState<SegmentFilter>({ mode: "FILTER" });
  const [phonesText, setPhonesText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const list = useQuery({
    queryKey: [queryKeys.audiences],
    queryFn: campaignsApi.audiences,
    staleTime: queryStaleTimeMap[queryKeys.audiences],
  });

  const effective: SegmentFilter =
    filter.mode === "LIST" ? { ...filter, phones: toList(phonesText) } : filter;
  const [count, setCount] = useState<string>("");
  useEffect(() => {
    if (editing === null) return;
    let live = true;
    const timer = setTimeout(() => {
      campaignsApi
        .previewAudience(effective)
        .then((c) => {
          if (live) {
            setCount(
              `${c.reachable} ${c.reachable === 1 ? "person" : "people"} can get a message` +
                (c.opted_out ? ` (${c.opted_out} opted out)` : ""),
            );
          }
        })
        .catch((e) => {
          if (live)
            {setCount(getErrorMessage(e, "Could not count the audience."));}
        });
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
     
  }, [editing, JSON.stringify(effective)]);

  const save = useMutation({
    mutationFn: () =>
      editing && editing !== "new"
        ? campaignsApi.updateAudience(editing.id, { name, filter: effective })
        : campaignsApi.createAudience({ name, filter: effective }),
    onSuccess: () => {
      setEditing(null);
      queryClient.invalidateQueries({ queryKey: [queryKeys.audiences] });
      messageApi?.success("Audience saved");
    },
    onError: (e) =>
      setError(getErrorMessage(e, "Could not save the audience.")),
  });
  const remove = useMutation({
    mutationFn: (id: number) => campaignsApi.removeAudience(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [queryKeys.audiences] });
      messageApi?.success("Audience deleted");
    },
    onError: (e) =>
      messageApi?.error(getErrorMessage(e, "Could not delete the audience.")),
  });
  const open = (row: Audience | "new") => {
    setError(null);
    setCount("");
    setName(row === "new" ? "" : row.name);
    const f = row === "new" ? { mode: "FILTER" as const } : row.filter;
    setFilter(f);
    setPhonesText(f.phones?.join("\n") ?? "");
    setEditing(row);
  };
  const set = (change: Partial<SegmentFilter>) =>
    setFilter((f) => {
      const next = { ...f, ...change };
      for (const key of Object.keys(next) as (keyof SegmentFilter)[]) {
        if (next[key] === undefined || next[key] === null) delete next[key];
      }
      return next;
    });

  return (
    <>
      {setPageTitle("Audiences")}
      <PageTitle
        title="Audiences"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Audiences" },
        ]}
        rightSection={
          canEdit ? (
            <Button type="primary" onClick={() => open("new")}>
              New audience
            </Button>
          ) : undefined
        }
      />
      <Card>
        {list.isError ? (
          <p role="alert">
            {getErrorMessage(list.error, "Could not load the audiences.")}
          </p>
        ) : (
          <Table<Audience>
            size="small"
            rowKey="id"
            loading={list.isLoading}
            pagination={false}
            scroll={{ x: true }}
            dataSource={list.data ?? []}
            locale={{ emptyText: "No audiences yet" }}
            columns={[
              { title: "Name", dataIndex: "name" },
              {
                title: "Who",
                dataIndex: "filter",
                render: (f: SegmentFilter) => describeFilter(f),
              },
              {
                title: "",
                key: "actions",
                render: (_: unknown, row) =>
                  canEdit ? (
                    <>
                      <Button type="link" onClick={() => open(row)}>
                        Edit
                      </Button>
                      <Popconfirm
                        title="Delete this audience?"
                        onConfirm={() => remove.mutate(row.id)}
                      >
                        <Button type="link" danger>
                          Delete
                        </Button>
                      </Popconfirm>
                    </>
                  ) : null,
              },
            ]}
          />
        )}
      </Card>
      <Modal
        open={editing !== null}
        title={editing === "new" ? "New audience" : "Edit audience"}
        onCancel={() => setEditing(null)}
        onOk={() => save.mutate()}
        okText="Save"
        confirmLoading={save.isPending}
        okButtonProps={{ disabled: !name.trim() }}
        width={640}
      >
        <Form layout="vertical">
          <Form.Item label="Name">
            <Input
              aria-label="Audience name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={100}
            />
          </Form.Item>
          <Form.Item>
            <Radio.Group
              value={filter.mode}
              onChange={(e) =>
                setFilter(
                  e.target.value === "LIST"
                    ? { mode: "LIST", consent: false }
                    : { mode: "FILTER" },
                )
              }
              options={[
                { value: "FILTER", label: "By rules" },
                { value: "LIST", label: "A list of numbers" },
              ]}
            />
          </Form.Item>
          {filter.mode === "LIST" ? (
            <>
              <Form.Item label="Mobile numbers (one per line, or separated by commas)">
                <Input.TextArea
                  aria-label="Mobile numbers"
                  rows={5}
                  value={phonesText}
                  onChange={(e) => setPhonesText(e.target.value)}
                />
              </Form.Item>
              <Checkbox
                checked={filter.consent === true}
                onChange={(e) => set({ consent: e.target.checked })}
              >
                The people on this list agreed to receive my messages
              </Checkbox>
            </>
          ) : (
            <Space direction="vertical" style={{ width: "100%" }}>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {NUMBER_FIELDS.map(({ key, label }) => (
                  <label key={key} className="flex flex-col gap-1">
                    <span>{label}</span>
                    <InputNumber
                      aria-label={label}
                      min={0}
                      style={{ width: "100%" }}
                      value={filter[key] ?? null}
                      onChange={(v) => set({ [key]: v ?? undefined })}
                    />
                  </label>
                ))}
                <label className="flex flex-col gap-1">
                  <span>Birthday month</span>
                  <Select
                    allowClear
                    aria-label="Birthday month"
                    value={filter.birthday_month}
                    onChange={(v) => set({ birthday_month: v })}
                    options={Array.from({ length: 12 }, (_, i) => ({
                      value: i + 1,
                      label: new Date(2000, i, 1).toLocaleString("en", {
                        month: "long",
                      }),
                    }))}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span>Customer type</span>
                  <Select
                    mode="tags"
                    aria-label="Customer type"
                    value={filter.customer_types ?? []}
                    onChange={(v) =>
                      set({ customer_types: v.length ? v : undefined })
                    }
                    tokenSeparators={[","]}
                  />
                </label>
              </div>
              <Space wrap>
                {(
                  [
                    ["never_purchased", "Never bought"],
                    ["has_due", "Owes money"],
                    ["ordered_online", "Ordered online"],
                    ["has_email", "Has an email"],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2">
                    <Switch
                      aria-label={label}
                      checked={filter[key] === true}
                      onChange={(on) => set({ [key]: on ? true : undefined })}
                    />
                    {label}
                  </label>
                ))}
              </Space>
            </Space>
          )}
          <p className="mt-3 font-medium" role="status" aria-live="polite">
            {count || "Counting..."}
          </p>
        </Form>
        {error ? <p role="alert">{error}</p> : null}
      </Modal>
    </>
  );
}

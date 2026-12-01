import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Modal, Select, Space, Table, Tag } from "antd";
import { useState } from "react";
import { endpoints } from "../../api/endpoints";
import { get, post } from "../../api/http";
import PageTitle from "../../components/PageTitle";
import { AdminPermission } from "../../constants/adminPermissions";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";

type Status = "WAITING_DNS" | "CHECKING" | "LIVE" | "NEEDS_ATTENTION";

export interface AdminDomain {
  id: number;
  hostname: string;
  status: Status;
  status_text: string;
  is_primary: boolean;
  failure_reason: string | null;
  last_checked_at: string | null;
  suspended: boolean;
  suspended_note: string | null;
  shop: { id: number; name: string | null; subdomain: string };
}

interface AdminDomains {
  total: number;
  page: number;
  limit: number;
  counts: Partial<Record<Status | "SUSPENDED", number>>;
  items: AdminDomain[];
}

const STATUSES: Array<{ value: Status | "SUSPENDED"; label: string }> = [
  { value: "WAITING_DNS", label: "Waiting for DNS" },
  { value: "CHECKING", label: "Checking" },
  { value: "LIVE", label: "Live" },
  { value: "NEEDS_ATTENTION", label: "Needs attention" },
  { value: "SUSPENDED", label: "Switched off" },
];
const COLORS: Record<Status, string> = {
  WAITING_DNS: "gold",
  CHECKING: "blue",
  LIVE: "green",
  NEEDS_ATTENTION: "red",
};
const KEY = "admin-store-domains";
const PAGE_SIZE = 20;

/** Super-admin: every shop's own website address, and the switch that turns one off (PLAN 4.3) */
export default function Domains() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const canModify = useAuthStore((s) =>
    s.user?.permissions?.includes(AdminPermission.modify_consumers),
  );
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  const [off, setOff] = useState<AdminDomain | null>(null);
  const [note, setNote] = useState("");

  const query = useQuery<AdminDomains>({
    queryKey: [KEY, search, status, page],
    queryFn: () => {
      const params = new URLSearchParams({
        page: String(page),
        limit: String(PAGE_SIZE),
      });
      if (search) params.set("search", search);
      if (status) params.set("status", status);
      return get(`${endpoints.storeDomains}?${params}`);
    },
  });
  const finished = (text: string) => {
    messageApi?.success(text);
    queryClient.invalidateQueries({ queryKey: [KEY] });
  };
  const fail = (error: unknown) =>
    messageApi?.error(getErrorMessage(error, "The change could not be saved."));
  const suspend = useMutation({
    mutationFn: (v: { id: number; note: string }) =>
      post(endpoints.storeDomainSuspend(v.id), {
        note: v.note.trim() || undefined,
      }),
    onSuccess: () => {
      setOff(null);
      setNote("");
      finished("The address is switched off.");
    },
    onError: fail,
  });
  const resume = useMutation({
    mutationFn: (id: number) => post(endpoints.storeDomainResume(id), {}),
    onSuccess: () => finished("The address is switched on again."),
    onError: fail,
  });

  const counts = query.data?.counts ?? {};
  return (
    <>
      {setPageTitle("Shop domains")}
      <PageTitle
        title="Shop domains"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Shop domains" },
        ]}
      />
      {query.isError ? (
        <Alert
          type="error"
          className="mb-4!"
          message={getErrorMessage(
            query.error,
            "The domains could not be loaded.",
          )}
        />
      ) : null}
      <Space wrap className="mb-3!">
        <Input.Search
          aria-label="Search domains"
          placeholder="Address or shop"
          allowClear
          maxLength={100}
          onSearch={(value) => {
            setSearch(value.trim());
            setPage(1);
          }}
        />
        <Select
          aria-label="State"
          allowClear
          placeholder="All states"
          style={{ minWidth: 210 }}
          value={status}
          onChange={(value) => {
            setStatus(value);
            setPage(1);
          }}
          options={STATUSES.map((s) => ({
            value: s.value,
            label: `${s.label} (${counts[s.value] ?? 0})`,
          }))}
        />
      </Space>
      <Table<AdminDomain>
        size="small"
        rowKey="id"
        loading={query.isLoading}
        dataSource={query.data?.items ?? []}
        scroll={{ x: true }}
        locale={{ emptyText: "No shop has connected an address" }}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total: query.data?.total ?? 0,
          showSizeChanger: false,
          onChange: setPage,
        }}
        columns={[
          {
            title: "Address",
            render: (_: unknown, d) => (
              <>
                <div>{d.hostname}</div>
                {d.is_primary ? <Tag>Main address</Tag> : null}
              </>
            ),
          },
          {
            title: "Shop",
            render: (_: unknown, d) =>
              `${d.shop.name ?? d.shop.subdomain} (#${d.shop.id})`,
          },
          {
            title: "State",
            render: (_: unknown, d) =>
              d.suspended ? (
                <Tag color="volcano">Switched off</Tag>
              ) : (
                <Tag color={COLORS[d.status]}>{d.status_text}</Tag>
              ),
          },
          {
            title: "Why",
            width: 260,
            render: (_: unknown, d) =>
              (d.suspended ? d.suspended_note : d.failure_reason) ?? "-",
          },
          {
            title: "Last checked",
            render: (_: unknown, d) =>
              d.last_checked_at
                ? new Date(d.last_checked_at).toLocaleString()
                : "-",
          },
          {
            title: "",
            render: (_: unknown, d) =>
              !canModify ? null : d.suspended ? (
                <Button
                  size="small"
                  aria-label={`Switch on ${d.hostname}`}
                  loading={resume.isPending && resume.variables === d.id}
                  onClick={() => resume.mutate(d.id)}
                >
                  Switch on
                </Button>
              ) : (
                <Button
                  size="small"
                  danger
                  aria-label={`Switch off ${d.hostname}`}
                  onClick={() => setOff(d)}
                >
                  Switch off
                </Button>
              ),
          },
        ]}
      />
      <Modal
        title={`Switch off ${off?.hostname ?? ""}?`}
        open={off !== null}
        okText="Switch off"
        okButtonProps={{ danger: true }}
        confirmLoading={suspend.isPending}
        onCancel={() => {
          setOff(null);
          setNote("");
        }}
        onOk={() => off && suspend.mutate({ id: off.id, note })}
      >
        <p>
          The website stops answering at this address and visitors use the
          shop&apos;s free address. The shop is told to contact support.
        </p>
        <Input.TextArea
          aria-label="Note for PosBuzz staff"
          placeholder="Why (only PosBuzz staff see this)"
          maxLength={300}
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Modal>
    </>
  );
}

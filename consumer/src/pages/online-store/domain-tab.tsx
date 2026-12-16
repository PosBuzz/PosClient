import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Input,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import { useState } from "react";
import { storeApi } from "../../api/store-api";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useMessageStore } from "../../stores/messageStore";
import type {
  DomainStatus,
  StoreDomain,
  StoreDomains,
} from "../../types/store.types";
import { getErrorMessage } from "../../utils/api-error";
import { storefrontOrigin } from "../../utils/storefront-url";

const COLORS: Record<DomainStatus, string> = {
  WAITING_DNS: "gold",
  CHECKING: "blue",
  LIVE: "green",
  NEEDS_ATTENTION: "red",
};

/** What each state means, in the shop's words */
const MEANING: Record<DomainStatus, string> = {
  WAITING_DNS:
    "We cannot see your DNS records yet. Add the records below at the place you bought the domain.",
  CHECKING:
    "Your address is connected. Add any record below you have not added yet, including the certificate record. The site goes live a few minutes after we find them all.",
  LIVE: "This address works.",
  NEEDS_ATTENTION: "This address is not working.",
};

const isUnfinished = (d: StoreDomain) =>
  d.status === "WAITING_DNS" || d.status === "CHECKING";

/** One DNS record to type at the registrar, readable on a phone */
function Record({
  record,
}: {
  record: NonNullable<StoreDomain["instructions"]>["records"][number];
}) {
  return (
    <li className="rounded border border-gray-200 p-3">
      <div className="mb-1! text-gray-600">{record.purpose}</div>
      <dl className="m-0! grid grid-cols-[4.5rem_minmax(0,1fr)] gap-y-1">
        <dt className="text-gray-500">Type</dt>
        <dd className="m-0!">{record.type}</dd>
        <dt className="text-gray-500">Name</dt>
        <dd className="m-0! break-all">
          <Typography.Text copyable code>
            {record.name}
          </Typography.Text>
        </dd>
        <dt className="text-gray-500">Value</dt>
        <dd className="m-0! break-all">
          <Typography.Text copyable code>
            {record.value}
          </Typography.Text>
        </dd>
      </dl>
    </li>
  );
}

/** Online Store → Settings → Domain: the shop's own website address (PLAN 4.3). */
export default function DomainTab({ canEdit }: { canEdit: boolean }) {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const [hostname, setHostname] = useState("");
  const query = useQuery({
    queryKey: [queryKeys.storeDomains],
    queryFn: storeApi.domains,
    staleTime: queryStaleTimeMap[queryKeys.storeDomains],
    // The server checks by itself; look again while something is still on its way
    refetchInterval: (q) =>
      q.state.data?.domains.some(isUnfinished) ? 20_000 : false,
  });

  const done = (data: StoreDomains, text?: string) => {
    queryClient.setQueryData([queryKeys.storeDomains], data);
    queryClient.invalidateQueries({ queryKey: [queryKeys.storeSettings] });
    queryClient.invalidateQueries({ queryKey: [queryKeys.storeSeo] });
    if (text) messageApi?.success(text);
  };
  const fail = (error: unknown) =>
    messageApi?.error(getErrorMessage(error, "The change could not be saved."));
  const add = useMutation({
    mutationFn: storeApi.addDomain,
    onSuccess: (data) => {
      setHostname("");
      done(data, "Address added. Now add the DNS records shown below.");
    },
    onError: fail,
  });
  const check = useMutation({
    mutationFn: storeApi.checkDomain,
    onSuccess: (data, id) => {
      const checked = data.domains.find((d) => d.id === id);
      done(data, checked ? `Checked: ${checked.status_text}.` : "Checked.");
    },
    onError: fail,
  });
  const primary = useMutation({
    mutationFn: storeApi.makeDomainPrimary,
    onSuccess: (data) => done(data, "This is now your main address."),
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: storeApi.removeDomain,
    onSuccess: (data) => done(data, "Address removed."),
    onError: fail,
  });

  if (query.isError) {
    return (
      <Alert
        type="error"
        message={getErrorMessage(
          query.error,
          "The addresses could not be loaded.",
        )}
      />
    );
  }
  const data = query.data;
  if (!data) return <Spin aria-label="Loading addresses" />;
  const submit = () => {
    if (hostname.trim()) add.mutate(hostname.trim());
  };
  const hasCustom = data.domains.some((d) => d.kind === "CUSTOM");

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      {!data.plan_allows ? (
        <Alert
          type="info"
          showIcon
          message="Your plan doesn't include custom domains."
          description="Your free address keeps working. Ask to change your plan to connect your own address."
        />
      ) : !data.available ? (
        <Alert
          type="info"
          showIcon
          message="Custom domains are not available yet. Please contact PosBuzz support."
        />
      ) : null}

      {data.domains.map((domain) => (
        <Card
          key={domain.id}
          size="small"
          data-testid={`domain-${domain.hostname}`}
          title={<span className="break-all">{domain.hostname}</span>}
        >
          <Space direction="vertical" size="small" style={{ width: "100%" }}>
            <Space wrap>
              {domain.kind === "SUBDOMAIN" ? (
                <Tag>Free address</Tag>
              ) : (
                <Tag color={COLORS[domain.status]}>{domain.status_text}</Tag>
              )}
              {domain.is_primary ? <Tag color="green">Main address</Tag> : null}
              {domain.kind === "SUBDOMAIN" || domain.status === "LIVE" ? (
                <a
                  href={storefrontOrigin(domain.hostname)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open website
                </a>
              ) : null}
            </Space>
            {domain.kind === "CUSTOM" ? (
              <p className="m-0!">
                {domain.reason ?? MEANING[domain.status]}
                {domain.status === "LIVE" && domain.is_primary
                  ? " Your free address sends visitors here."
                  : ""}
              </p>
            ) : (
              <p className="m-0! text-gray-600">
                {domain.is_primary
                  ? "Visitors use this address. It always stays yours."
                  : "Visitors who use it are sent to your main address."}
              </p>
            )}
            {domain.instructions ? (
              <>
                {domain.instructions.note ? (
                  <Alert
                    type="warning"
                    showIcon
                    message={domain.instructions.note}
                  />
                ) : null}
                <ol className="m-0! list-decimal pl-5">
                  {domain.instructions.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                <ul
                  className="m-0! grid list-none gap-2 p-0!"
                  aria-label={`DNS records for ${domain.hostname}`}
                >
                  {domain.instructions.records.map((record) => (
                    <Record
                      key={`${record.type}-${record.name}-${record.value}`}
                      record={record}
                    />
                  ))}
                </ul>
              </>
            ) : null}
            {canEdit ? (
              <Space wrap>
                {domain.kind === "CUSTOM" && !domain.suspended ? (
                  <Button
                    loading={check.isPending && check.variables === domain.id}
                    onClick={() => check.mutate(domain.id)}
                  >
                    Check now
                  </Button>
                ) : null}
                {!domain.is_primary &&
                !domain.suspended &&
                (domain.kind === "SUBDOMAIN" || domain.status === "LIVE") ? (
                  <Button
                    loading={primary.isPending}
                    onClick={() => primary.mutate(domain.id)}
                  >
                    Make main address
                  </Button>
                ) : null}
                {domain.kind === "CUSTOM" ? (
                  <Popconfirm
                    title={`Remove ${domain.hostname}?`}
                    description="Visitors will not reach your shop at this address any more."
                    okText="Remove"
                    onConfirm={() => remove.mutate(domain.id)}
                  >
                    <Button
                      danger
                      loading={
                        remove.isPending && remove.variables === domain.id
                      }
                    >
                      Remove
                    </Button>
                  </Popconfirm>
                ) : null}
              </Space>
            ) : null}
          </Space>
        </Card>
      ))}

      {canEdit && data.plan_allows && data.available ? (
        <Card title="Connect your own address">
          <p className="mt-0!">
            You need a domain you have already bought. We suggest using it with
            www (for example www.myshop.com) and forwarding myshop.com to it
            where you bought it, because most registrars cannot point a bare
            domain to us.
          </p>
          {data.can_add ? (
            <Space.Compact style={{ width: "100%", maxWidth: 480 }}>
              <Input
                aria-label="Your website address"
                placeholder="www.myshop.com"
                maxLength={253}
                value={hostname}
                onChange={(e) => setHostname(e.target.value)}
                onPressEnter={submit}
              />
              <Button
                type="primary"
                loading={add.isPending}
                disabled={!hostname.trim()}
                onClick={submit}
              >
                Connect
              </Button>
            </Space.Compact>
          ) : (
            <Alert
              type="info"
              message={
                hasCustom
                  ? `Your plan allows ${data.limit} custom domain${data.limit === 1 ? "" : "s"}. Remove one to add another.`
                  : "You cannot add an address right now."
              }
            />
          )}
        </Card>
      ) : null}
    </Space>
  );
}

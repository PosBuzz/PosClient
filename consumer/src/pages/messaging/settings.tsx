import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Switch,
  Table,
} from "antd";
import { useState } from "react";
import { Link } from "react-router-dom";
import { smsApi } from "../../api/sms-api";
import LowBalanceBanner from "../../components/LowBalanceBanner";
import PageTitle from "../../components/PageTitle";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useMessageStore } from "../../stores/messageStore";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";
import { poishaToTakaInput, takaToPoisha } from "../../utils/sms-money";
import type { OptOutEntry } from "../../types/sms.types";

/** Messaging → Settings: low-balance alert, weekly promotional limit, opt-out link and the opt-out list. */
export default function MessagingSettings() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const balance = useQuery({
    queryKey: [queryKeys.smsBalance],
    queryFn: smsApi.balance,
    staleTime: queryStaleTimeMap[queryKeys.smsBalance],
  });
  const settings = useQuery({
    queryKey: [queryKeys.smsComplianceSettings],
    queryFn: smsApi.complianceSettings,
    staleTime: queryStaleTimeMap[queryKeys.smsComplianceSettings],
  });
  const optOuts = useQuery({
    queryKey: [queryKeys.smsOptOuts],
    queryFn: () => smsApi.optOuts(),
    staleTime: queryStaleTimeMap[queryKeys.smsOptOuts],
  });
  const [thresholdForm] = Form.useForm();
  const [capForm] = Form.useForm();
  const [optForm] = Form.useForm();
  const [extra, setExtra] = useState<OptOutEntry[]>([]);
  const [cursor, setCursor] = useState<number | null | undefined>(undefined);
  const next = cursor === undefined ? optOuts.data?.nextBefore : cursor;

  const refreshBalance = () =>
    queryClient.invalidateQueries({ queryKey: [queryKeys.smsBalance] });
  const refreshCompliance = () =>
    queryClient.invalidateQueries({
      queryKey: [queryKeys.smsComplianceSettings],
    });
  const refreshOptOuts = () => {
    setExtra([]);
    setCursor(undefined);
    return queryClient.invalidateQueries({ queryKey: [queryKeys.smsOptOuts] });
  };
  const fail = (error: unknown) =>
    messageApi?.error(getErrorMessage(error, "The change could not be saved."));

  const saveThreshold = useMutation({
    mutationFn: smsApi.setLowBalance,
    onSuccess: () => {
      messageApi?.success("Low-balance alert saved.");
      refreshBalance();
    },
    onError: fail,
  });
  const saveCompliance = useMutation({
    mutationFn: smsApi.updateComplianceSettings,
    onSuccess: () => {
      messageApi?.success("Settings saved.");
      refreshCompliance();
    },
    onError: fail,
  });
  const addOptOut = useMutation({
    mutationFn: smsApi.addOptOut,
    onSuccess: () => {
      messageApi?.success("Number added to the opt-out list.");
      optForm.resetFields();
      refreshOptOuts();
    },
    onError: fail,
  });
  const removeOptOut = useMutation({
    mutationFn: smsApi.removeOptOut,
    onSuccess: () => {
      messageApi?.success("Number removed from the opt-out list.");
      refreshOptOuts();
    },
    onError: fail,
  });

  return (
    <>
      {setPageTitle("Messaging settings")}
      <PageTitle
        title="Messaging settings"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Messaging settings" },
        ]}
      />
      <LowBalanceBanner />
      <Card title="Digital invoice" className="mb-4!">
        <p>
          Send each customer their invoice by SMS or email right after a sale.
        </p>
        <Link to="/messaging/invoice">Digital invoice settings</Link>
      </Card>
      <Card title="Low-balance alert" className="mb-4!">
        {balance.data ? (
          <Form
            form={thresholdForm}
            layout="inline"
            initialValues={{
              threshold: poishaToTakaInput(
                balance.data.lowBalanceThresholdPoisha,
              ),
            }}
            onFinish={({ threshold }) => {
              const poisha = takaToPoisha(threshold);
              if (poisha === null) {
                thresholdForm.setFields([
                  {
                    name: "threshold",
                    errors: ["Enter an amount like 100 or 99.50"],
                  },
                ]);
                return;
              }
              saveThreshold.mutate(poisha);
            }}
          >
            <Form.Item label="Alert me below (৳)" name="threshold">
              <Input aria-label="Alert me below (৳)" inputMode="decimal" />
            </Form.Item>
            <Button htmlType="submit" loading={saveThreshold.isPending}>
              Save alert
            </Button>
          </Form>
        ) : null}
      </Card>
      <Card title="Promotional limit and opt-out link" className="mb-4!">
        {settings.isError ? (
          <Alert
            type="error"
            message={getErrorMessage(
              settings.error,
              "Could not load the settings.",
            )}
          />
        ) : settings.data ? (
          <>
            <Form
              form={capForm}
              layout="inline"
              initialValues={{ cap: settings.data.promoCapPerWeek }}
              onFinish={({ cap }) =>
                saveCompliance.mutate({ promo_cap_per_week: cap })
              }
            >
              <Form.Item
                label="Promotional messages per customer per week"
                name="cap"
              >
                <InputNumber
                  aria-label="Promotional messages per customer per week"
                  min={0}
                  max={50}
                />
              </Form.Item>
              <Button htmlType="submit" loading={saveCompliance.isPending}>
                Save limit
              </Button>
            </Form>
            <div className="mt-4">
              <Switch
                aria-label="Add an opt-out link to promotional SMS"
                checked={settings.data.optOutFooter}
                onChange={(value) =>
                  saveCompliance.mutate({ opt_out_footer: value })
                }
              />{" "}
              Add an opt-out link to promotional SMS
            </div>
          </>
        ) : null}
      </Card>
      <Card title="Opt-out list">
        <p>Customers on this list never get promotional SMS from your shop.</p>
        <Form
          form={optForm}
          layout="inline"
          className="mb-4"
          onFinish={({ phone }) => addOptOut.mutate(phone.trim())}
        >
          <Form.Item
            name="phone"
            rules={[{ required: true, message: "Enter the phone number" }]}
          >
            <Input
              aria-label="Phone number to opt out"
              placeholder="01XXXXXXXXX"
            />
          </Form.Item>
          <Button htmlType="submit" loading={addOptOut.isPending}>
            Add
          </Button>
        </Form>
        <Table<OptOutEntry>
          size="small"
          rowKey="id"
          loading={optOuts.isLoading}
          pagination={false}
          dataSource={[...(optOuts.data?.entries ?? []), ...extra]}
          locale={{ emptyText: "Nobody has opted out" }}
          columns={[
            { title: "Phone", dataIndex: "phone" },
            { title: "Source", dataIndex: "source" },
            {
              title: "Since",
              dataIndex: "createdAt",
              render: (v: string) => new Date(v).toLocaleDateString(),
            },
            {
              title: "",
              render: (_: unknown, row) => (
                <Button
                  size="small"
                  danger
                  aria-label={`Remove ${row.phone}`}
                  onClick={() => removeOptOut.mutate(row.phone)}
                >
                  Remove
                </Button>
              ),
            },
          ]}
        />
        {next ? (
          <Button
            className="mt-3"
            onClick={async () => {
              try {
                const page = await smsApi.optOuts(next);
                setExtra((rows) => [...rows, ...page.entries]);
                setCursor(page.nextBefore);
              } catch (error) {
                fail(error);
              }
            }}
          >
            Load more
          </Button>
        ) : null}
      </Card>
    </>
  );
}

import { Money, takaPrefix } from "../../components/Currency";
import { AuditOutlined, FilePdfOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Row,
  Select,
  Segmented,
  Spin,
  Statistic,
  Table,
  Tag,
  Typography,
} from "antd";
import dayjs from "dayjs";
import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { salesApi } from "../../api/sales-api";
import PageTitle from "../../components/PageTitle";
import PdfPreviewModal, {
  usePdfPreview,
} from "../../components/PdfPreviewModal";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import useDarkMode from "../../hooks/useDarkMode";
import { useAuthStore } from "../../stores/authStore";
import {
  DeliveryPartnerReportRow,
  PaymentMethodBreakdown,
  ProductSalesStats,
} from "../../types/sale.types";
import { setPageTitle } from "../../utils/setPageTitle";

const { Option } = Select;
const { Text, Title } = Typography;

const COLORS = [
  "#0088FE",
  "#00C49F",
  "#FFBB28",
  "#FF8042",
  "#8884D8",
  "#82CA9D",
  "#FFC658",
  "#FF7C7C",
];

const EODReport = () => {
  const isDarkMode = useDarkMode();
  const { user } = useAuthStore();
  const [selectedDate, setSelectedDate] = useState<string>(
    dayjs().format("YYYY-MM-DD"),
  );
  const [selectedBranch, setSelectedBranch] = useState<number | undefined>(
    undefined,
  );
  const [period, setPeriod] = useState<"day" | "month" | "all">("day");
  const { preview, previewProps } = usePdfPreview();

  // Get user's branches
  const userBranches = user?.branches || [];

  const { data: eodData, isLoading } = useQuery({
    queryKey: [queryKeys.eod, period, selectedDate, selectedBranch],
    queryFn: () =>
      salesApi.getEODReport({
        date: selectedDate,
        branch_id: selectedBranch,
        period,
      }),
    enabled: !!selectedDate,
    staleTime: queryStaleTimeMap[queryKeys.eod],
  });

  const getPaymentMethodDisplay = (method: string) => {
    const displays: { [key: string]: string } = {
      CASH: "Cash",
      CARD: "Card",
      BANK_TRANSFER: "Bank Transfer",
      CHEQUE: "Cheque",
      MOBILE_MONEY: "Mobile Money",
      MFS: "MFS (bKash/Nagad)",
      CREDIT: "Reward Points / Store Credit",
      EXCHANGE: "Product Exchange",
      DELIVERY_PARTNER: "Collected by Delivery Partner",
      ONLINE_GATEWAY: "Online payment (gateway)",
    };
    return displays[method] || method;
  };

  const getPaymentMethodColor = (method: string) => {
    const colors: { [key: string]: string } = {
      CASH: "green",
      CARD: "blue",
      BANK_TRANSFER: "purple",
      CHEQUE: "orange",
      MOBILE_MONEY: "cyan",
      MFS: "magenta",
      CREDIT: "gold",
      EXCHANGE: "geekblue",
      DELIVERY_PARTNER: "volcano",
      ONLINE_GATEWAY: "processing",
    };
    return colors[method] || "default";
  };

  // Payment status columns
  const paymentStatusColumns = [
    {
      title: "Payment Status",
      dataIndex: "status",
      key: "status",
      render: (status: string) => {
        const s = status?.toLowerCase();
        const color =
          s === "paid" ? "green" : s === "partial" ? "orange" : "red";
        const label =
          s === "paid"
            ? "Fully Paid"
            : s === "partial"
              ? "Partially Paid"
              : "Full Due / Unpaid";
        return <Tag color={color}>{label}</Tag>;
      },
    },
    {
      title: "Sales Count",
      dataIndex: "count",
      key: "count",
      sorter: (a: any, b: any) => a.count - b.count,
    },
    {
      title: "Invoiced Amount",
      dataIndex: "total_amount",
      key: "total_amount",
      render: (amount: number) => <Money value={amount} />,
      sorter: (a: any, b: any) => a.total_amount - b.total_amount,
    },
  ];

  // Prepare chart data
  const paymentMethodChartData =
    eodData?.payment_method_breakdown.map((item) => ({
      name: getPaymentMethodDisplay(item.payment_method),
      amount: item.total_amount,
      transactions: item.transaction_count,
    })) || [];

  const hourlyChartData =
    eodData?.hourly_sales
      .filter((item) => item.sales_count > 0)
      .map((item) => ({
        hour: `${item.hour}:00`,
        sales: item.sales_count,
        amount: item.total_amount,
      })) || [];

  // What delivery partners owe the shop right now; null when the report
  // is for one branch, because partner balances belong to no branch
  const partnerBalances = (eodData?.delivery_partners || []).map(
    (row) => row.balance,
  );
  const partnerOwesNow = partnerBalances.some((balance) => balance === null)
    ? null
    : partnerBalances.reduce<number>((sum, balance) => sum + (balance ?? 0), 0);

  const partnerColumns = [
    { title: "Partner", dataIndex: "partner_name", key: "partner_name" },
    {
      title: "Delivered / returned / on the way",
      key: "orders",
      render: (_: unknown, row: DeliveryPartnerReportRow) =>
        `${row.orders_delivered} / ${row.orders_returned} / ${row.orders_on_the_way}`,
    },
    {
      title: "Cash collected from customers",
      dataIndex: "cod_collected",
      key: "cod_collected",
      render: (amount: number) => <Money value={amount} />,
    },
    {
      title: "Partner charges",
      dataIndex: "charges",
      key: "charges",
      render: (amount: number) => <Money value={amount} />,
    },
    {
      title: "Paid you",
      dataIndex: "paid_over",
      key: "paid_over",
      render: (amount: number) => <Money value={amount} />,
    },
    {
      title: "You paid",
      dataIndex: "paid_by_shop",
      key: "paid_by_shop",
      render: (amount: number) => <Money value={amount} />,
    },
    {
      title: "Owed now",
      dataIndex: "balance",
      key: "balance",
      render: (balance: number | null) =>
        balance === null ? (
          "-"
        ) : (
          <Text strong type={balance > 0 ? "danger" : "success"}>
            <Money value={balance} />
          </Text>
        ),
    },
  ];

  // Table columns for payment methods
  const paymentMethodColumns = [
    {
      title: "Payment Method",
      dataIndex: "payment_method",
      key: "payment_method",
      render: (method: string) => (
        <Tag color={getPaymentMethodColor(method)}>
          {getPaymentMethodDisplay(method)}
        </Tag>
      ),
    },
    {
      title: "Total Amount",
      dataIndex: "total_amount",
      key: "total_amount",
      render: (amount: number) => <Money value={amount} />,
      sorter: (a: PaymentMethodBreakdown, b: PaymentMethodBreakdown) =>
        a.total_amount - b.total_amount,
    },
    {
      title: "Transactions",
      dataIndex: "transaction_count",
      key: "transaction_count",
      sorter: (a: PaymentMethodBreakdown, b: PaymentMethodBreakdown) =>
        a.transaction_count - b.transaction_count,
    },
  ];

  // Table columns for product sales
  const productSalesColumns = [
    {
      title: "Product",
      key: "product",
      render: (record: ProductSalesStats) => (
        <div>
          <Text strong>{record.product_name}</Text>
          <br />
          <Text type="secondary" style={{ fontSize: 12 }}>
            {record.variant_name}
          </Text>
          {record.sku && (
            <>
              <br />
              <Text type="secondary" style={{ fontSize: 11 }}>
                SKU: {record.sku}
              </Text>
            </>
          )}
        </div>
      ),
    },
    {
      title: "Qty Sold",
      dataIndex: "quantity_sold",
      key: "quantity_sold",
      sorter: (a: ProductSalesStats, b: ProductSalesStats) =>
        a.quantity_sold - b.quantity_sold,
    },
    {
      title: "Total Amount",
      dataIndex: "total_amount",
      key: "total_amount",
      render: (amount: number) => <Money value={amount} />,
      sorter: (a: ProductSalesStats, b: ProductSalesStats) =>
        a.total_amount - b.total_amount,
    },
    {
      title: "Qty Returned",
      dataIndex: "quantity_returned",
      key: "quantity_returned",
      render: (qty: number, row: ProductSalesStats) =>
        qty || row.quantity_cancelled ? (
          <Text type="danger">
            {[
              qty ? String(qty) : null,
              row.quantity_cancelled
                ? `${row.quantity_cancelled} cancelled`
                : null,
            ]
              .filter(Boolean)
              .join(" + ")}
          </Text>
        ) : (
          <Text type="secondary">—</Text>
        ),
      sorter: (a: ProductSalesStats, b: ProductSalesStats) =>
        a.quantity_returned - b.quantity_returned,
    },
    {
      title: "Net Amount",
      dataIndex: "net_amount",
      key: "net_amount",
      render: (amount: number) => <Money value={amount} />,
      sorter: (a: ProductSalesStats, b: ProductSalesStats) =>
        a.net_amount - b.net_amount,
    },
    {
      title: "Avg Unit Price",
      dataIndex: "average_unit_price",
      key: "average_unit_price",
      render: (price: number) => <Money value={price} />,
      sorter: (a: ProductSalesStats, b: ProductSalesStats) =>
        a.average_unit_price - b.average_unit_price,
    },
  ];

  return (
    <div>
      {setPageTitle("Business Report")}
      <PageTitle
        title="Business Report"
        breadcrumbs={[
          { title: "Home", href: "/" },
          { title: "Business Report" },
        ]}
        rightSection={
          <Button
            type="primary"
            icon={<FilePdfOutlined />}
            onClick={() =>
              preview(
                () =>
                  salesApi.getBusinessReportPdf({
                    date: selectedDate,
                    branch_id: selectedBranch,
                    period,
                  }),
                {
                  title: "Business Report",
                  fileName: `business-report-${selectedDate}.pdf`,
                },
              )
            }
          >
            Preview PDF
          </Button>
        }
      />

      {/* Filters */}
      <Card style={{ marginBottom: 24 }}>
        <Row gutter={[16, 16]} align="bottom">
          <Col xs={24} sm={12} lg={6}>
            <label>Report period:</label>
            <br />
            <Segmented
              style={{ marginTop: 4 }}
              value={period}
              onChange={(value) => setPeriod(value as "day" | "month" | "all")}
              options={[
                { label: "Daily", value: "day" },
                { label: "Monthly", value: "month" },
                { label: "Till Date", value: "all" },
              ]}
            />
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <label>
              {period === "day"
                ? "Date:"
                : period === "month"
                  ? "Month:"
                  : "Through date:"}
            </label>
            <DatePicker
              style={{ width: "100%", marginTop: 4 }}
              value={dayjs(selectedDate)}
              onChange={(date) => {
                if (date) {
                  setSelectedDate(date.format("YYYY-MM-DD"));
                }
              }}
              format="YYYY-MM-DD"
              allowClear={false}
              picker={period === "month" ? "month" : "date"}
            />
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <label>Branch:</label>
            <Select
              style={{ width: "100%", marginTop: 4 }}
              placeholder="All Branches"
              value={selectedBranch}
              onChange={(value) => setSelectedBranch(value)}
              allowClear
            >
              {userBranches.map((branch) => (
                <Option key={branch.id} value={branch.id}>
                  {branch.name}
                </Option>
              ))}
            </Select>
          </Col>
        </Row>
      </Card>

      {isLoading ? (
        <Card>
          <div style={{ textAlign: "center", padding: "50px" }}>
            <Spin size="large" />
            <p style={{ marginTop: 16 }}>Loading business report...</p>
          </div>
        </Card>
      ) : eodData ? (
        <>
          {/* Sales & Collection Overview */}
          <Row gutter={16} style={{ marginBottom: 16 }}>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Gross Sales"
                  value={eodData.summary.total_amount}
                  prefix={takaPrefix}
                  precision={2}
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {eodData.summary.total_sales} transactions
                  {eodData.summary.total_discount ? (
                    <>
                      {" "}
                      · Disc: <Money value={eodData.summary.total_discount} />
                    </>
                  ) : null}
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Real Money Collected"
                  value={
                    eodData.summary.real_money_collected ??
                    eodData.summary.cash_sales +
                      (eodData.summary.digital_sales || 0)
                  }
                  prefix={takaPrefix}
                  precision={2}
                  valueStyle={{ color: "#3f8600" }}
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  Physical Cash & Digital Banking
                  {Number(eodData.summary.partner_payouts_received || 0) > 0 ? (
                    <>
                      {" "}
                      · Partner payouts:{" "}
                      <Money value={eodData.summary.partner_payouts_received} />
                    </>
                  ) : null}
                  {eodData.summary.due_collected ? (
                    <>
                      {" "}
                      · Due paid:{" "}
                      <Money value={eodData.summary.due_collected} />
                    </>
                  ) : null}
                  {eodData.summary.advance_collected ? (
                    <>
                      {" "}
                      · Orders not counted as sales:{" "}
                      <Money value={eodData.summary.advance_collected} />
                    </>
                  ) : null}
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Due / Receivables"
                  value={eodData.summary.total_due || 0}
                  prefix={takaPrefix}
                  precision={2}
                  valueStyle={
                    eodData.summary.total_due ? { color: "#cf1322" } : undefined
                  }
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {eodData.summary.due_sales_count || 0} invoice(s) with due
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Net Sales"
                  value={eodData.summary.net_sale_amount}
                  prefix={takaPrefix}
                  precision={2}
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {eodData.summary.cancelled_orders_count
                    ? "Product sales less returns and cancelled online orders"
                    : "Product sales less returned product value"}
                </Text>
              </Card>
            </Col>
          </Row>

          {/* Settlement Channels */}
          <Row gutter={16} style={{ marginBottom: 16 }}>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Cash Sales"
                  value={eodData.summary.cash_sales}
                  prefix={takaPrefix}
                  precision={2}
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  Net Cash Collections:{" "}
                  <Money value={eodData.summary.net_cash_sales} />
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Digital Sales (Card/MFS)"
                  value={eodData.summary.digital_sales || 0}
                  prefix={takaPrefix}
                  precision={2}
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  Card, bKash, Nagad, Bank
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Reward Points Redeemed"
                  value={eodData.summary.reward_point_sales || 0}
                  prefix={takaPrefix}
                  precision={2}
                  valueStyle={
                    eodData.summary.reward_point_sales
                      ? { color: "#d48806" }
                      : undefined
                  }
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  Store credit / customer loyalty
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Product Exchanges"
                  value={
                    eodData.summary.unique_exchanges ??
                    eodData.summary.exchange_sales ??
                    eodData.summary.total_exchange_return ??
                    0
                  }
                  prefix={takaPrefix}
                  precision={2}
                  valueStyle={
                    eodData.summary.unique_exchanges ||
                    eodData.summary.exchange_sales ||
                    eodData.summary.total_exchange_return
                      ? { color: "#1677ff" }
                      : undefined
                  }
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  Deduplicated exchange value
                </Text>
              </Card>
            </Col>
          </Row>
          {(Number(eodData.summary.online_sales_count || 0) > 0 ||
            Number(eodData.summary.delivery_partner_collected || 0) > 0 ||
            Number(eodData.summary.partner_payouts_received || 0) > 0 ||
            Number(eodData.summary.partner_payments_made || 0) > 0 ||
            (eodData.delivery_partners || []).length > 0) && (
            <div style={{ marginBottom: 16 }}>
              <Title level={5} style={{ marginBottom: 8 }}>
                Shop sales and online sales
              </Title>
              <Row gutter={16} style={{ marginBottom: 16 }}>
                <Col xs={24} md={12}>
                  <Card>
                    <Statistic
                      title={`Shop sales (${eodData.summary.offline_sales_count || 0})`}
                      value={eodData.summary.offline_sales_amount || 0}
                      prefix={takaPrefix}
                      precision={2}
                    />
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      Invoices issued at the counter in this period, including
                      unpaid sales. See collections and dues for payment totals.
                    </Text>
                  </Card>
                </Col>
                <Col xs={24} md={12}>
                  <Card>
                    <Statistic
                      title={`Online sales (${eodData.summary.online_sales_count || 0})`}
                      value={eodData.summary.online_sales_amount || 0}
                      prefix={takaPrefix}
                      precision={2}
                    />
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      Online invoices counted in this period: Online Store
                      orders from confirmation, other online orders when saved.
                      Partner collections and payouts are shown separately.
                    </Text>
                  </Card>
                </Col>
              </Row>

              <Title level={5} style={{ marginBottom: 8 }}>
                Delivery partners: where the money is
              </Title>
              <Row gutter={16} style={{ marginBottom: 16 }}>
                <Col xs={24} sm={12} md={6}>
                  <Card>
                    <Statistic
                      title="Customers paid partners"
                      value={eodData.summary.delivery_partner_collected || 0}
                      prefix={takaPrefix}
                      precision={2}
                      valueStyle={{ color: "#d46b08" }}
                    />
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      Cash on delivery taken by partners in this period. It is
                      with them, not with you, until they pay it over.
                    </Text>
                  </Card>
                </Col>
                <Col xs={24} sm={12} md={6}>
                  <Card>
                    <Statistic
                      title="Partners paid you"
                      value={eodData.summary.partner_payouts_received || 0}
                      prefix={takaPrefix}
                      precision={2}
                      valueStyle={{ color: "#3f8600" }}
                    />
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      Cash, in your drawer:{" "}
                      <Money
                        value={eodData.summary.partner_payouts_cash || 0}
                      />
                      <br />
                      Bank / digital:{" "}
                      <Money
                        value={
                          Number(
                            eodData.summary.partner_payouts_received || 0,
                          ) - Number(eodData.summary.partner_payouts_cash || 0)
                        }
                      />
                    </Text>
                  </Card>
                </Col>
                <Col xs={24} sm={12} md={6}>
                  <Card>
                    <Statistic
                      title="You paid partners"
                      value={eodData.summary.partner_payments_made || 0}
                      prefix={takaPrefix}
                      precision={2}
                    />
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      Cash, from your drawer:{" "}
                      <Money
                        value={eodData.summary.partner_payments_cash || 0}
                      />
                      <br />
                      Bank / digital:{" "}
                      <Money
                        value={
                          Number(eodData.summary.partner_payments_made || 0) -
                          Number(eodData.summary.partner_payments_cash || 0)
                        }
                      />
                    </Text>
                  </Card>
                </Col>
                <Col xs={24} sm={12} md={6}>
                  {partnerOwesNow === null ? (
                    <Card>
                      <Statistic title="Partners owe you now" value="-" />
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        Partner balances belong to no branch. Choose All
                        Branches to see them.
                      </Text>
                    </Card>
                  ) : (
                    <Card>
                      <Statistic
                        title="Partners owe you now"
                        value={partnerOwesNow}
                        prefix={takaPrefix}
                        precision={2}
                        valueStyle={{
                          color: partnerOwesNow > 0 ? "#cf1322" : "#3f8600",
                        }}
                      />
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        Cash they collected, minus their charges, minus what
                        they already paid you. This is today's balance, not only
                        this period.
                      </Text>
                    </Card>
                  )}
                </Col>
              </Row>
              {(eodData.delivery_partners || []).length > 0 && (
                <Card
                  size="small"
                  title="Each delivery partner"
                  styles={{ body: { padding: 0 } }}
                >
                  <Table
                    size="small"
                    pagination={false}
                    rowKey="partner_id"
                    scroll={{ x: "max-content" }}
                    dataSource={eodData.delivery_partners}
                    columns={partnerColumns}
                  />
                  <div style={{ padding: 12 }}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      Cash collected from customers is the money the partner
                      collected in this period. Order counts cover invoices
                      issued in this period, shown at their current status.
                      Charges are fees and corrections booked in this period.
                      Owed now = what they still have to pay you (red) or what
                      you still have to pay them (green, minus sign).
                    </Text>
                  </div>
                </Card>
              )}
            </div>
          )}

          {(Number(eodData.summary.shipping_refunded || 0) > 0 ||
            Number(eodData.summary.total_shipping || 0) > 0 ||
            Number(eodData.summary.partner_delivery_charges || 0) > 0) && (
            <Row gutter={16} style={{ marginBottom: 16 }}>
              <Col xs={24} sm={12} md={8}>
                <Card>
                  <Statistic
                    title="Shipping Charged to Customers"
                    value={eodData.summary.total_shipping || 0}
                    prefix={takaPrefix}
                    precision={2}
                  />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    Shipping charged before shipping refunds
                  </Text>
                </Card>
              </Col>
              <Col xs={24} sm={12} md={8}>
                <Card>
                  <Statistic
                    title="Partner Charges Booked"
                    value={eodData.summary.partner_delivery_charges || 0}
                    prefix={takaPrefix}
                    precision={2}
                  />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    Delivery, COD fee and return charges
                  </Text>
                </Card>
              </Col>
              <Col xs={24} sm={12} md={8}>
                <Card>
                  <Statistic
                    title="Shipping Margin"
                    value={eodData.summary.shipping_margin || 0}
                    prefix={takaPrefix}
                    precision={2}
                    valueStyle={{
                      color:
                        Number(eodData.summary.shipping_margin || 0) < 0
                          ? "#cf1322"
                          : "#3f8600",
                    }}
                  />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    Shipping charged less shipping returned and partner charges
                  </Text>
                </Card>
              </Col>
            </Row>
          )}

          {/* Cash Drawer & Operational Costs */}
          <Row gutter={16} style={{ marginBottom: 16 }}>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Cash Refunds"
                  value={eodData.summary.cash_refunds}
                  prefix={takaPrefix}
                  precision={2}
                  valueStyle={
                    eodData.summary.cash_refunds
                      ? { color: "#cf1322" }
                      : undefined
                  }
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  Cash paid out from drawer
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Net Cash Collections"
                  value={eodData.summary.net_cash_sales}
                  prefix={takaPrefix}
                  precision={2}
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {eodData.summary.partner_payouts_cash ||
                  eodData.summary.partner_payments_cash
                    ? "Cash sales minus cash refunds, plus partner cash"
                    : "Cash sales minus cash refunds"}
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Operational Costs"
                  value={eodData.summary.operational_costs}
                  prefix={takaPrefix}
                  precision={2}
                  valueStyle={{ color: "#cf1322" }}
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  Business daily expenses
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Net Operating Result"
                  value={eodData.summary.net_operating_result}
                  prefix={takaPrefix}
                  precision={2}
                  valueStyle={{
                    color:
                      eodData.summary.net_operating_result >= 0
                        ? "#3f8600"
                        : "#cf1322",
                  }}
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  After returns, cancelled online orders, delivery charges &
                  expenses; before product costs
                </Text>
              </Card>
            </Col>
          </Row>

          {eodData.summary.cancelled_orders_count ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 16 }}
              message={
                <>
                  {eodData.summary.cancelled_orders_count} confirmed online
                  order(s) cancelled in this period:{" "}
                  <Money value={eodData.summary.cancelled_orders_amount} />
                </>
              }
              description="Taken off net sales in this period, like returns. The period in which the order was confirmed does not change."
            />
          ) : null}

          {eodData.summary.cancel_refunds ? (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 16 }}
              message={
                <>
                  {eodData.summary.cancel_refunds_count} gateway refund(s) on
                  cancelled web orders:{" "}
                  <Money value={eodData.summary.cancel_refunds} />
                </>
              }
              description={
                <>
                  Refunded in this period, so they come off money collected (net
                  money collected:{" "}
                  <Money value={eodData.summary.net_money_collected ?? 0} />
                  ). Net sales are not reduced again: the cancellation already
                  did that.
                </>
              }
            />
          ) : null}

          {eodData.summary.pending_cancel_refunds ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 16 }}
              message={
                <>
                  {eodData.summary.pending_cancel_refunds_count} gateway
                  refund(s) on cancelled web orders still pending:{" "}
                  <Money value={eodData.summary.pending_cancel_refunds} />
                </>
              }
              description="Not subtracted yet. Each one comes off money collected on the day the gateway confirms it."
            />
          ) : null}

          {eodData.summary.total_returns > 0 && (
            <Card title="Return Value Breakdown" style={{ marginBottom: 16 }}>
              <Row gutter={[16, 16]}>
                {[
                  [
                    "Total returned value",
                    eodData.summary.total_return_value ??
                      eodData.summary.total_refund +
                        (eodData.summary.total_exchange_return || 0),
                  ],
                  ["Due cancelled", eodData.summary.due_reduced || 0],
                  [
                    "Cash / digital refunded",
                    eodData.summary.cash_refunds +
                      (eodData.summary.digital_refunds || 0),
                  ],
                  [
                    "Store credit refunded",
                    eodData.summary.credit_refunds || 0,
                  ],
                  [
                    "Shipping returned (included above)",
                    eodData.summary.shipping_refunded || 0,
                  ],
                ].map(([title, value]) => (
                  <Col xs={24} sm={12} lg={8} key={title}>
                    <Statistic
                      title={title}
                      value={value}
                      precision={2}
                      prefix={takaPrefix}
                    />
                  </Col>
                ))}
              </Row>
              <Text type="secondary">
                Returned value includes refunds, exchange credit and cancelled
                due. Only cash and digital refunds reduce money collected, and
                so do gateway refunds of cancelled web orders (shown above).
              </Text>
            </Card>
          )}

          {/* Operational Volume & Metadata */}
          <Row gutter={16} style={{ marginBottom: 24 }}>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Total Refunds"
                  value={eodData.summary.total_refund}
                  prefix={takaPrefix}
                  precision={2}
                  valueStyle={
                    eodData.summary.total_refund
                      ? { color: "#cf1322" }
                      : undefined
                  }
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {eodData.summary.total_returns} return(s) ·{" "}
                  {eodData.summary.total_items_returned} item(s)
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Average Transaction"
                  value={eodData.summary.average_transaction_value}
                  prefix={takaPrefix}
                  precision={2}
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  Average ticket size
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Items Sold"
                  value={eodData.summary.total_items_sold}
                  suffix="items"
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {eodData.summary.unique_products_sold} unique products
                </Text>
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card>
                <Statistic
                  title="Report Date"
                  value={dayjs(eodData.date).format("MMM DD, YYYY")}
                />
                {eodData.branch_name && (
                  <Text
                    type="secondary"
                    style={{ fontSize: 12, display: "block" }}
                  >
                    Branch: {eodData.branch_name}
                  </Text>
                )}
              </Card>
            </Col>
          </Row>

          {/* Payment Method Breakdown */}
          <Card title="Payment Method Breakdown" style={{ marginBottom: 24 }}>
            <Row gutter={24}>
              <Col span={14}>
                <Table
                  columns={paymentMethodColumns}
                  dataSource={eodData.payment_method_breakdown}
                  rowKey="payment_method"
                  pagination={false}
                  size="small"
                />
              </Col>
              <Col span={10}>
                {paymentMethodChartData.length > 0 && (
                  <ResponsiveContainer width="100%" height={300}>
                    <PieChart>
                      <Pie
                        data={paymentMethodChartData}
                        cx="50%"
                        cy="50%"
                        labelLine={false}
                        label={({ name, percent }) =>
                          `${name} ${((percent || 0) * 100).toFixed(0)}%`
                        }
                        outerRadius={80}
                        fill="#8884d8"
                        dataKey="amount"
                      >
                        {paymentMethodChartData.map((_entry, index) => (
                          <Cell
                            key={`cell-${index}`}
                            fill={COLORS[index % COLORS.length]}
                          />
                        ))}
                      </Pie>
                      <Tooltip
                        formatter={(value) => [
                          `BDT ${Number(value).toFixed(2)}`,
                          "Amount",
                        ]}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                )}
              </Col>
            </Row>
          </Card>

          {/* Sales by Payment Status */}
          {eodData.payment_status_breakdown &&
            eodData.payment_status_breakdown.length > 0 && (
              <Card
                title="Sales by Payment Status"
                style={{ marginBottom: 24 }}
              >
                <Table
                  columns={paymentStatusColumns}
                  dataSource={eodData.payment_status_breakdown}
                  rowKey="status"
                  pagination={false}
                  size="small"
                />
              </Card>
            )}

          {/* Refund Method Breakdown */}
          {eodData.return_payment_breakdown.length > 0 && (
            <Card title="Refund Method Breakdown" style={{ marginBottom: 24 }}>
              <Table
                columns={paymentMethodColumns}
                dataSource={eodData.return_payment_breakdown}
                rowKey="payment_method"
                pagination={false}
                size="small"
              />
            </Card>
          )}

          {/* Hourly Sales Chart */}
          {period === "day" && hourlyChartData.length > 0 && (
            <Card
              title="Hourly Sales Distribution"
              style={{ marginBottom: 24 }}
            >
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={hourlyChartData}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="hour" />
                  <YAxis yAxisId="left" />
                  <YAxis yAxisId="right" orientation="right" />
                  <Tooltip
                    formatter={(value, name) => [
                      name === "amount"
                        ? `BDT ${Number(value).toFixed(2)}`
                        : value,
                      name === "amount" ? "Amount" : "Sales Count",
                    ]}
                  />
                  <Legend />
                  <Bar
                    yAxisId="left"
                    dataKey="sales"
                    fill="#8884d8"
                    name="Sales Count"
                  />
                  <Bar
                    yAxisId="right"
                    dataKey="amount"
                    fill="#82ca9d"
                    name="Amount"
                  />
                </BarChart>
              </ResponsiveContainer>
            </Card>
          )}

          {/* Product Sales Statistics */}
          <Card title="Product Sales Statistics">
            <Table
              columns={productSalesColumns}
              dataSource={eodData.product_sales}
              rowKey="variant_id"
              pagination={{
                pageSize: 20,
                showSizeChanger: true,
                showQuickJumper: true,
                showTotal: (total, range) =>
                  `${range[0]}-${range[1]} of ${total} products`,
              }}
              scroll={{ x: 800 }}
            />
          </Card>
          <Card title="Operational Costs" style={{ marginTop: 24 }}>
            <Table
              dataSource={eodData.operational_costs}
              rowKey="id"
              pagination={false}
              columns={[
                {
                  title: "Date",
                  dataIndex: "incurred_on",
                  render: (value: string) => dayjs(value).format("DD MMM YYYY"),
                },
                { title: "Cost name", dataIndex: "name" },
                {
                  title: "Branch",
                  dataIndex: "branch_name",
                  render: (value?: string) => value || "All business",
                },
                {
                  title: "Amount",
                  dataIndex: "amount",
                  align: "right" as const,
                  render: (value: number) => <Money value={value} />,
                },
              ]}
            />
          </Card>

          {/* Accounting Definitions & Report Closure */}
          <Card
            style={{
              marginTop: 24,
              border: isDarkMode ? "1px solid #303030" : "1px solid #e2e8f0",
              background: isDarkMode ? "#141414" : "#f8fafc",
              borderRadius: "8px",
            }}
            styles={{
              body: { padding: "20px 24px" },
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                marginBottom: "16px",
                paddingBottom: "12px",
                borderBottom: `1px solid ${isDarkMode ? "#303030" : "#e2e8f0"}`,
              }}
            >
              <AuditOutlined style={{ color: "#1677ff", fontSize: "16px" }} />
              <span
                style={{
                  fontWeight: 700,
                  fontSize: "14px",
                  color: isDarkMode ? "#f1f5f9" : "#0f172a",
                  letterSpacing: "0.3px",
                }}
              >
                ACCOUNTING DEFINITIONS & REPORT CLOSURE
              </span>
            </div>

            <Row gutter={[24, 16]}>
              <Col xs={24} md={12}>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "10px",
                  }}
                >
                  <div>
                    <Text
                      strong
                      style={{ color: isDarkMode ? "#93c5fd" : "#1d4ed8" }}
                    >
                      • Gross Sales:{" "}
                    </Text>
                    <Text
                      style={{
                        fontSize: "13px",
                        color: isDarkMode ? "#cbd5e1" : "#475569",
                      }}
                    >
                      Invoiced subtotal less line & promotional discounts, plus
                      tax & shipping. Net Sales leaves shipping out.
                    </Text>
                  </div>
                  <div>
                    <Text
                      strong
                      style={{ color: isDarkMode ? "#86efac" : "#15803d" }}
                    >
                      • Real Money Collected:{" "}
                    </Text>
                    <Text
                      style={{
                        fontSize: "13px",
                        color: isDarkMode ? "#cbd5e1" : "#475569",
                      }}
                    >
                      Cash and digital collections, including partner payouts.
                      Excludes reward points, exchanges and money still held by
                      partners.
                    </Text>
                  </div>
                  <div>
                    <Text
                      strong
                      style={{ color: isDarkMode ? "#5eead4" : "#0f766e" }}
                    >
                      • Net Cash Collections:{" "}
                    </Text>
                    <Text
                      style={{
                        fontSize: "13px",
                        color: isDarkMode ? "#cbd5e1" : "#475569",
                      }}
                    >
                      Cash sales and due collections, less cash refunds, plus
                      partner cash received less partner cash paid. Excludes
                      opening cash, inventory purchases and operational
                      expenses.
                    </Text>
                  </div>
                </div>
              </Col>

              <Col xs={24} md={12}>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "10px",
                  }}
                >
                  <div>
                    <Text
                      strong
                      style={{ color: isDarkMode ? "#fca5a5" : "#b91c1c" }}
                    >
                      • Due / Receivables:{" "}
                    </Text>
                    <Text
                      style={{
                        fontSize: "13px",
                        color: isDarkMode ? "#cbd5e1" : "#475569",
                      }}
                    >
                      Balance at period end on invoices issued during this
                      period, after collections and due cancellations up to that
                      date.
                    </Text>
                  </div>
                  <div>
                    <Text
                      strong
                      style={{ color: isDarkMode ? "#c084fc" : "#7e22ce" }}
                    >
                      • Product Exchanges:{" "}
                    </Text>
                    <Text
                      style={{
                        fontSize: "13px",
                        color: isDarkMode ? "#cbd5e1" : "#475569",
                      }}
                    >
                      Deduplicated barter value of exchanged goods; counted once
                      across linked records.
                    </Text>
                  </div>
                  <div>
                    <Text
                      strong
                      style={{ color: isDarkMode ? "#fdba74" : "#c2410c" }}
                    >
                      • Net Operating Result:{" "}
                    </Text>
                    <Text
                      style={{
                        fontSize: "13px",
                        color: isDarkMode ? "#cbd5e1" : "#475569",
                      }}
                    >
                      Invoiced sales less full returned value, delivery partner
                      charges and operational expenses. Before product costs and
                      tax payments; this is not net profit.
                    </Text>
                  </div>
                </div>
              </Col>
            </Row>

            <div
              style={{
                marginTop: "16px",
                paddingTop: "12px",
                borderTop: `1px dashed ${isDarkMode ? "#303030" : "#cbd5e1"}`,
                textAlign: "center",
              }}
            >
              <Text
                type="secondary"
                style={{
                  fontSize: "12px",
                  fontStyle: "italic",
                }}
              >
                Computer-generated business report. Prepared from recorded
                invoices, returns, collections and expenses. Net Operating
                Result excludes product costs and tax payments.
              </Text>
            </div>
          </Card>
        </>
      ) : (
        <Card>
          <div style={{ textAlign: "center", padding: "50px" }}>
            <Text type="secondary">
              No data available for the selected date and branch.
            </Text>
          </div>
        </Card>
      )}

      <PdfPreviewModal {...previewProps} />
    </div>
  );
};

export default EODReport;

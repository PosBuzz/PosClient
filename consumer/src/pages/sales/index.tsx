import { Money, takaPrefix } from "../../components/Currency";
import {
  EyeOutlined,
  PlusOutlined,
  PrinterOutlined,
  SearchOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  DeleteOutlined,
  UndoOutlined,
  MessageOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Card,
  Col,
  DatePicker,
  Dropdown,
  Input,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  Modal,
  Popconfirm,
} from "antd";
import dayjs from "dayjs";
import debounce from "lodash/debounce";
import saveAs from "file-saver";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { salesApi } from "../../api/sales-api";
import { smsApi } from "../../api/sms-api";
import { Permissions } from "../../constants/permissions";
import { PlanFeatures } from "../../constants/planFeatures";
import { usePlanFeatures } from "../../hooks/usePlanFeatures";
import { describeResend } from "../../utils/invoice-resend";
import { SALE_DOCUMENT_PRESETS } from "../../api/receipt-settings-api";
import PageTitle from "../../components/PageTitle";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import type {
  PaymentMethod,
  Sale,
  SaleListFilters,
} from "../../types/sale.types";
import { PaymentStatus } from "../../types/sale.types";
import { invalidateSalesReports } from "../../utils/invalidate-sales-reports";
import { setPageTitle } from "../../utils/setPageTitle";
import { getErrorMessage } from "../../utils/api-error";

const { Option } = Select;
const { Text } = Typography;
const { RangePicker } = DatePicker;

const SalesTable = () => {
  const { user } = useAuthStore();
  const navigate = useNavigate();
  const { messageApi } = useMessageStore();

  const showMessage = (
    content: string,
    type: "success" | "error" | "info" = "info",
  ) => {
    messageApi?.[type](content);
  };

  const { hasFeature } = usePlanFeatures();
  const canResendInvoice =
    hasFeature(PlanFeatures.messagingSms) &&
    !!user?.permissions?.includes(Permissions.messaging_send);

  const handleResendInvoice = async (saleId: number) => {
    try {
      const result = await smsApi.resendInvoice(
        saleId,
        globalThis.crypto.randomUUID(),
      );
      const outcome = describeResend(result);
      showMessage(outcome.text, outcome.ok ? "success" : "error");
    } catch (error) {
      showMessage(
        getErrorMessage(error, "The invoice could not be sent."),
        "error",
      );
    }
  };

  const queryClient = useQueryClient();

  const [filters, setFilters] = useState<SaleListFilters>({
    page: 1,
    limit: 20,
    search: "",
    status: "active",
  });

  const isDeletedTab = filters.status === "deleted";

  // Soft delete: keeps the sale in the Deleted tab and restores its stock
  const [deleteTarget, setDeleteTarget] = useState<Sale | null>(null);
  const [deleteReason, setDeleteReason] = useState("");

  const deleteMutation = useMutation({
    mutationFn: ({ id, reason }: { id: number; reason?: string }) =>
      salesApi.deleteSale(id, reason),
    onSuccess: () => {
      showMessage("Sale deleted and stock restored", "success");
      setDeleteTarget(null);
      setDeleteReason("");
      invalidateSalesReports(queryClient);
    },
    onError: (error: any) => {
      showMessage(getErrorMessage(error, "Failed to delete sale"), "error");
    },
  });

  const restoreMutation = useMutation({
    mutationFn: (id: number) => salesApi.restoreSale(id),
    onSuccess: () => {
      showMessage("Sale restored", "success");
      invalidateSalesReports(queryClient);
    },
    onError: (error: any) => {
      showMessage(getErrorMessage(error, "Failed to restore sale"), "error");
    },
  });

  // Use real API query with optimized caching
  const salesQuery = useQuery({
    queryKey: [queryKeys.sales, filters],
    queryFn: () => salesApi.getSales(filters),
    placeholderData: (previousData) => previousData,
    staleTime: queryStaleTimeMap[queryKeys.sales],
  });

  const debouncedSearch = useCallback(
    debounce((value: string) => {
      setFilters((prev) => ({ ...prev, search: value, page: 1 }));
    }, 300),
    [],
  );

  // Cleanup debounced function on unmount
  useEffect(() => {
    return () => {
      debouncedSearch.cancel();
    };
  }, [debouncedSearch]);

  const handleSearch = (value: string) => {
    debouncedSearch(value);
  };

  const hasActiveFilters = () => {
    return (
      filters.search ||
      filters.payment_status ||
      filters.payment_method ||
      filters.date_from ||
      filters.date_to ||
      filters.branch_id ||
      filters.source
    );
  };

  const handlePrint = async (saleId: number) => {
    try {
      // Get sale data first
      const sale = await salesApi.getSale(saleId);

      if (!sale) {
        showMessage("Failed to load sale data", "error");
        return;
      }

      const customerRewards = sale.customer?.rewards_points;

      // Format payment methods
      const paymentMethods =
        sale.payments && sale.payments.length > 0
          ? sale.payments
              .map((payment: any) => {
                const methods = {
                  CASH: "Cash",
                  CARD: "Card",
                  BANK_TRANSFER: "Bank Transfer",
                  CHEQUE: "Cheque",
                  MOBILE_MONEY: "Mobile Money",
                  MFS: "MFS",
                  CREDIT: "Credit",
                };
                return (
                  methods[payment.payment_method as keyof typeof methods] ||
                  payment.payment_method
                );
              })
              .join(", ")
          : "Cash";

      // Calculate correct total using database values
      const correctTotal = Number(sale?.total_amount) || 0;
      const amountPaid = Number(sale?.received_amount) || 0;

      // Format receipt data according to the required structure
      const receiptData = {
        orderId: sale.sale_number,
        receiptNumber: sale.sale_number,
        saleNumber: sale.sale_number,
        sale_number: sale.sale_number,
        barcodeValue: sale.sale_number,
        date: dayjs(sale.sale_date).format("YYYY-MM-DD"),
        time: dayjs(sale.sale_date).format("HH:mm:ss"),
        sale_date: sale.sale_date,
        cashier: sale.user?.name || sale.user_name || "Staff",
        servedBy: sale.served_by?.name || undefined,
        customer: sale.customer_name || "Walk-in Customer",
        customerName:
          sale.customer_name || sale.customer?.name || "Walk-in Customer",
        customerPhone: sale.customer_phone || sale.customer?.phone || "",
        customerEmail: sale.customer_email || sale.customer?.email || "",
        rewardPoints: customerRewards?.total_points,
        pointsEarned: customerRewards?.lifetime_earned,
        pointsRedeemed: customerRewards?.lifetime_redeemed,
        branch: sale.branch
          ? {
              name: sale.branch.name,
              address: sale.branch.address,
              phone: sale.branch.phone,
              email: sale.branch.email,
            }
          : undefined,
        user: sale.user
          ? {
              name: sale.user.name,
              id: String(sale.user.id),
            }
          : undefined,
        items:
          sale.items?.map((item: any) => {
            const quantity = Number(item.quantity) || 0;
            const unitPrice = Number(item.unit_price) || 0;
            const grossLineTotal = unitPrice * quantity;
            const averageDiscountAmount =
              Number(item.average_discount_amount) || 0;
            const specialDiscountAmount =
              Number(item.special_discount_amount) || 0;
            const promotionDiscountAmount =
              Number(item.promotion_discount_amount) || 0;
            const discountAmount =
              averageDiscountAmount +
              specialDiscountAmount +
              promotionDiscountAmount;
            const taxAmount = Number(item.tax_amount) || 0;
            const taxMethod = item.variant?.product?.tax_method || "exclusive";
            const isInclusiveTax = String(taxMethod)
              .toLowerCase()
              .startsWith("inc");
            const computedLineTotal = Math.max(
              0,
              grossLineTotal -
                discountAmount +
                (isInclusiveTax ? 0 : taxAmount),
            );

            return {
              name: `${item.variant?.product?.name || "Product"} - ${item.variant?.name || ""}`.trim(),
              quantity,
              unitPrice,
              price: unitPrice,
              grossLineTotal,
              averageDiscountAmount,
              specialDiscountAmount,
              promotionDiscountAmount,
              discountAmount,
              taxAmount,
              taxPercentage: Number(item.variant?.product?.tax) || 0,
              taxMethod,
              lineTotal: computedLineTotal,
              total: computedLineTotal,
            };
          }) || [],
        subtotal: Number(sale?.subtotal) || 0,
        discount: Number(sale?.discount_amount) || 0,
        discountAmount: Number(sale?.discount_amount) || 0,
        shipping: Number(sale?.shipping_cost) || 0,
        shippingCost: Number(sale?.shipping_cost) || 0,
        tax: Number(sale?.tax_amount) || 0,
        taxAmount: Number(sale?.tax_amount) || 0,
        total: correctTotal,
        totalAmount: correctTotal,
        amountPaid,
        receivedAmount: amountPaid,
        change: Math.max(0, amountPaid - correctTotal),
        changeAmount: Math.max(0, amountPaid - correctTotal),
        due: Math.max(0, correctTotal - amountPaid),
        dueAmount: Math.max(0, correctTotal - amountPaid),
        paymentMethod: paymentMethods,
        payments:
          sale.payments?.map((payment: any) => ({
            payment_method: payment.payment_method,
            amount: Number(payment.amount) || 0,
          })) || [],
        paymentStatus: sale.payment_status,
        notes: sale.notes || undefined,
      };

      // Send direct request to localhost:8080/print
      const response = await fetch("http://localhost:8080/print", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(receiptData),
      });

      if (response.ok) {
        await response.json(); // Parse response for completeness
        showMessage("Receipt printed successfully!", "success");
      } else {
        const errorText = await response.text();
        showMessage("Failed to print receipt: " + errorText, "error");
      }
    } catch (error: any) {
      console.error("Print error:", error);
      if (error.message.includes("fetch")) {
        showMessage(
          "Printing agent is not running. Please start the printing agent on your computer and try again.",
          "error",
        );
      } else {
        showMessage(
          "Failed to print receipt. Please check your connection.",
          "error",
        );
      }
    }
  };

  const handleDownloadPdf = async (saleId: number, saleNumber: string) => {
    try {
      // Call the API to generate and download PDF (similar to admin billing approach)
      const pdfBlob = await salesApi.generateReceipt(saleId);

      // Get the filename - you could also get this from response headers if backend sets it
      const filename = `${saleNumber}.pdf`;

      // Use file-saver to download the PDF
      saveAs(pdfBlob, filename);

      showMessage("PDF receipt downloaded successfully!", "success");
    } catch (error: any) {
      console.error("PDF download error:", error);
      showMessage("Failed to download PDF receipt", "error");
    }
  };

  // Chalan / money receipt / delivery slip: same sale, different receipt preset.
  const handleDownloadDocument = async (
    saleId: number,
    saleNumber: string,
    preset: (typeof SALE_DOCUMENT_PRESETS)[number],
  ) => {
    try {
      const pdfBlob = await salesApi.generateReceipt(saleId, preset.type);
      saveAs(pdfBlob, `${preset.filePrefix}-${saleNumber}.pdf`);
      showMessage(`${preset.label} downloaded successfully!`, "success");
    } catch (error) {
      console.error("Document download error:", error);
      showMessage(`Failed to download ${preset.label}`, "error");
    }
  };

  const getPaymentStatusColor = (status: PaymentStatus) => {
    const colors = {
      paid: "success",
      partial: "processing",
      due: "warning",
      cancelled: "error",
    };
    return colors[status] || "default";
  };

  // Use database payment status - backend now calculates correctly
  const getActualPaymentStatus = (sale: Sale) => {
    // Use the database payment_status directly since backend calculates it correctly now
    return sale.payment_status || PaymentStatus.DUE;
  };

  // Use database total amount - backend now calculates correctly
  const getCorrectTotal = (sale: Sale) => {
    // Use the database total_amount directly since backend calculates it correctly now
    return Number(sale?.total_amount) || 0;
  };

  const getPaymentMethodDisplay = (method: PaymentMethod) => {
    const displays = {
      CASH: "Cash",
      CARD: "Card",
      BANK_TRANSFER: "Bank Transfer",
      CHEQUE: "Cheque",
      MOBILE_MONEY: "Mobile Money",
      MFS: "MFS",
      CREDIT: "Credit",
    };
    return displays[method] || method;
  };

  const columns = [
    {
      title: "Sale #",
      dataIndex: "sale_number",
      key: "sale_number",
      sorter: true,
      render: (text: string, record: Sale) => (
        <Link to={`/sales/view/${record.id}`}>{text}</Link>
      ),
    },
    {
      title: "Customer",
      key: "customer",
      render: (record: Sale) => (
        <div>
          <div>{record.customer_name || "Walk-in Customer"}</div>
          {record.customer_phone && (
            <Text type="secondary" style={{ fontSize: "12px" }}>
              {record.customer_phone}
            </Text>
          )}
        </div>
      ),
    },
    {
      title: "Branch",
      key: "branch",
      render: (record: Sale) =>
        record.branch?.name || record.branch_name || "N/A",
    },
    {
      title: "Sale Date",
      dataIndex: "sale_date",
      key: "sale_date",
      sorter: true,
      render: (date: string) => dayjs(date).format("MMM DD, YYYY HH:mm"),
    },
    {
      title: "Items",
      key: "items_count",
      render: (record: Sale) => record.items?.length || 0,
    },
    {
      title: "Total Amount",
      dataIndex: "total_amount",
      key: "total_amount",
      sorter: true,
      render: (_amount: number, record: Sale) => {
        // Use corrected total calculation instead of backend total
        const correctTotal = getCorrectTotal(record);
        return <Money value={correctTotal} />;
      },
    },
    {
      title: "Returns",
      key: "returns",
      render: (record: Sale) => {
        const summary = record.return_summary;

        if (!summary?.has_returns) {
          return <Text type="secondary">—</Text>;
        }

        return (
          <Tooltip
            title={`${summary.return_count} return(s) · Net after refunds: ${summary.net_amount}`}
          >
            <Space direction="vertical" size={0}>
              <Tag
                color={summary.status === "fully_returned" ? "red" : "orange"}
              >
                {summary.status === "fully_returned"
                  ? "RETURNED"
                  : "PARTIAL RETURN"}
              </Tag>
              <Text type="secondary" style={{ fontSize: 12 }}>
                Refund: <Money value={summary.total_refund} />
              </Text>
            </Space>
          </Tooltip>
        );
      },
    },
    {
      title: "Payment",
      key: "payment",
      render: (record: Sale) => {
        const actualStatus = getActualPaymentStatus(record);
        return (
          <div>
            <Tag color={getPaymentStatusColor(actualStatus)}>
              {actualStatus.toUpperCase()}
            </Tag>
            <div style={{ fontSize: "12px", color: "#666" }}>
              {record.payments && record.payments.length > 0
                ? record.payments.length === 1
                  ? getPaymentMethodDisplay(record.payments[0].payment_method)
                  : `${record.payments.length} methods`
                : "N/A"}
            </div>
          </div>
        );
      },
    },
    {
      title: "Sold By",
      dataIndex: ["user", "name"],
      key: "user_name",
    },
    {
      title: "Served By",
      key: "served_by",
      render: (record: Sale) => record.served_by?.name || "—",
    },
    {
      title: "Actions",
      key: "actions",
      render: (record: Sale) => (
        <Space size="small">
          <Tooltip title="View Sale">
            <Button
              type="text"
              icon={<EyeOutlined />}
              onClick={() => navigate(`/sales/view/${record.id}`)}
            />
          </Tooltip>
          <Tooltip title="Print Receipt">
            <Button
              type="text"
              icon={<PrinterOutlined />}
              onClick={() => handlePrint(record.id!)}
            />
          </Tooltip>
          <Tooltip title="Download PDF Receipt">
            <Button
              type="text"
              icon={<FilePdfOutlined />}
              onClick={() => handleDownloadPdf(record.id!, record.sale_number)}
            />
          </Tooltip>
          {canResendInvoice && !isDeletedTab ? (
            <Tooltip title="Resend invoice by SMS or email">
              <Button
                type="text"
                aria-label={`Resend invoice ${record.sale_number}`}
                icon={<MessageOutlined />}
                onClick={() => handleResendInvoice(record.id!)}
              />
            </Tooltip>
          ) : null}
          <Tooltip title="Other Documents">
            <Dropdown
              trigger={["click"]}
              menu={{
                items: SALE_DOCUMENT_PRESETS.map((preset) => ({
                  key: preset.type,
                  label: preset.label,
                  icon: <FileTextOutlined />,
                  onClick: () =>
                    handleDownloadDocument(
                      record.id!,
                      record.sale_number,
                      preset,
                    ),
                })),
              }}
            >
              <Button type="text" icon={<FileTextOutlined />} />
            </Dropdown>
          </Tooltip>
          {isDeletedTab ? (
            <Popconfirm
              title="Restore this sale?"
              description="Stock will be deducted again from the original batches."
              okText="Restore"
              cancelText="Cancel"
              onConfirm={() => restoreMutation.mutate(record.id!)}
            >
              <Tooltip title="Restore Sale">
                <Button
                  type="text"
                  icon={<UndoOutlined />}
                  loading={
                    restoreMutation.isPending &&
                    restoreMutation.variables === record.id
                  }
                />
              </Tooltip>
            </Popconfirm>
          ) : (
            <Tooltip title="Delete Sale">
              <Button
                type="text"
                danger
                icon={<DeleteOutlined />}
                onClick={() => {
                  setDeleteTarget(record);
                  setDeleteReason("");
                }}
              />
            </Tooltip>
          )}
          {/* <Tooltip title="Edit Sale">
            <Button
              type="text"
              icon={<EditOutlined />}
              onClick={() => navigate(`/sales/edit/${record.id}`)}
            />
          </Tooltip>
          <Popconfirm
            title="Are you sure you want to delete this sale?"
            onConfirm={() => deleteMutation.mutate(record.id!)}
            okText="Yes"
            cancelText="No"
          >
            <Tooltip title="Delete Sale">
              <Button type="text" icon={<DeleteOutlined />} danger />
            </Tooltip>
          </Popconfirm> */}
        </Space>
      ),
    },
  ];

  const deletedColumns = [
    {
      title: "Deleted By",
      key: "deleted_by",
      render: (record: Sale) => record.deleted_by?.name || "—",
    },
    {
      title: "Deleted At",
      key: "deleted_at",
      render: (record: Sale) =>
        record.deleted_at
          ? dayjs(record.deleted_at).format("MMM DD, YYYY HH:mm")
          : "—",
    },
    {
      title: "Reason",
      key: "delete_reason",
      render: (record: Sale) => record.delete_reason || "—",
    },
  ];

  const tableColumns = isDeletedTab
    ? [
        ...columns.slice(0, columns.length - 1),
        ...deletedColumns,
        columns[columns.length - 1],
      ]
    : columns;

  return (
    <div>
      {setPageTitle("Sales")}
      <PageTitle
        title="Sales"
        breadcrumbs={[{ title: "Home", href: "/" }, { title: "Sales" }]}
        rightSection={
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => navigate("/sales/new")}
          >
            New Sale
          </Button>
        }
      />

      {/* Sales Summary Cards */}
      {salesQuery.data?.summary && (
        <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
          <Col xs={24} sm={12} md={8} lg={4}>
            <Card>
              <Statistic
                title="Total Sales"
                value={salesQuery.data.summary.total_sales}
                suffix="sales"
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} md={8} lg={4}>
            <Card>
              <Statistic
                title="Gross Invoiced"
                value={salesQuery.data.summary.total_amount}
                prefix={takaPrefix}
                precision={2}
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} md={8} lg={4}>
            <Card>
              <Statistic
                title="Total Received"
                value={
                  salesQuery.data.summary.total_received ??
                  salesQuery.data.summary.total_amount
                }
                prefix={takaPrefix}
                precision={2}
                valueStyle={{ color: "#389e0d" }}
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} md={8} lg={4}>
            <Card>
              <Statistic
                title="Total Due"
                value={salesQuery.data.summary.total_due || 0}
                prefix={takaPrefix}
                precision={2}
                valueStyle={
                  (salesQuery.data.summary.total_due || 0) > 0
                    ? { color: "#cf1322" }
                    : undefined
                }
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} md={8} lg={4}>
            <Card>
              <Statistic
                title="Refunds"
                value={salesQuery.data.summary.total_refund || 0}
                prefix={takaPrefix}
                precision={2}
                valueStyle={
                  salesQuery.data.summary.total_refund
                    ? { color: "#cf1322" }
                    : undefined
                }
                suffix={
                  salesQuery.data.summary.return_count ? (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      ({salesQuery.data.summary.return_count})
                    </Text>
                  ) : undefined
                }
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} md={8} lg={4}>
            <Card>
              <Statistic
                title="Net Sales"
                value={
                  salesQuery.data.summary.net_amount ??
                  salesQuery.data.summary.total_amount
                }
                prefix={takaPrefix}
                precision={2}
                valueStyle={{ color: "#1890ff" }}
              />
            </Card>
          </Col>
        </Row>
      )}

      <Card>
        <Tabs
          activeKey={filters.status || "active"}
          onChange={(key) =>
            setFilters((prev) => ({
              ...prev,
              status: key as "active" | "deleted",
              page: 1,
            }))
          }
          items={[
            { key: "active", label: "Sales" },
            { key: "deleted", label: "Deleted Sales" },
          ]}
        />

        {/* Filters */}
        <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
          <Col xs={24} sm={12} md={4}>
            <Input
              placeholder="Search sales..."
              prefix={<SearchOutlined />}
              onChange={(e) => handleSearch(e.target.value)}
              allowClear
            />
          </Col>
          <Col xs={24} sm={12} md={4}>
            <RangePicker
              style={{ width: "100%" }}
              value={
                filters.date_from && filters.date_to
                  ? [dayjs(filters.date_from), dayjs(filters.date_to)]
                  : null
              }
              onChange={(dates) => {
                setFilters((prev) => ({
                  ...prev,
                  date_from: dates?.[0]?.startOf("day").toISOString(),
                  date_to: dates?.[1]?.endOf("day").toISOString(),
                  page: 1,
                }));
              }}
              placeholder={["Start Date", "End Date"]}
              allowClear
              presets={[
                {
                  label: "Today",
                  value: [dayjs().startOf("day"), dayjs().endOf("day")],
                },
                {
                  label: "Yesterday",
                  value: [
                    dayjs().subtract(1, "day").startOf("day"),
                    dayjs().subtract(1, "day").endOf("day"),
                  ],
                },
                {
                  label: "This Week",
                  value: [dayjs().startOf("week"), dayjs().endOf("week")],
                },
                {
                  label: "Last Week",
                  value: [
                    dayjs().subtract(1, "week").startOf("week"),
                    dayjs().subtract(1, "week").endOf("week"),
                  ],
                },
                {
                  label: "This Month",
                  value: [dayjs().startOf("month"), dayjs().endOf("month")],
                },
                {
                  label: "Last Month",
                  value: [
                    dayjs().subtract(1, "month").startOf("month"),
                    dayjs().subtract(1, "month").endOf("month"),
                  ],
                },
                {
                  label: "Last 30 Days",
                  value: [dayjs().subtract(30, "day"), dayjs()],
                },
                {
                  label: "Last 90 Days",
                  value: [dayjs().subtract(90, "day"), dayjs()],
                },
              ]}
            />
          </Col>
          <Col xs={24} sm={12} md={4}>
            <Select
              placeholder="Payment Status"
              style={{ width: "100%" }}
              value={filters.payment_status}
              onChange={(value) =>
                setFilters((prev) => ({
                  ...prev,
                  payment_status: value,
                  page: 1,
                }))
              }
              allowClear
            >
              <Option value="paid">Paid</Option>
              <Option value="partial">Partial</Option>
              <Option value="due">Due</Option>
              <Option value="cancelled">Cancelled</Option>
            </Select>
          </Col>
          <Col xs={24} sm={12} md={4}>
            <Select
              placeholder="Payment Method"
              style={{ width: "100%" }}
              value={filters.payment_method}
              onChange={(value) =>
                setFilters((prev) => ({
                  ...prev,
                  payment_method: value,
                  page: 1,
                }))
              }
              allowClear
            >
              <Option value="CASH">Cash</Option>
              <Option value="CARD">Card</Option>
              <Option value="BANK_TRANSFER">Bank Transfer</Option>
              <Option value="CHEQUE">Cheque</Option>
              <Option value="MOBILE_MONEY">Mobile Money</Option>
              <Option value="MFS">MFS</Option>
              <Option value="CREDIT">Credit</Option>
            </Select>
          </Col>
          <Col xs={24} sm={12} md={3}>
            <Select
              placeholder="Branch"
              value={filters.branch_id}
              style={{ width: "100%" }}
              onChange={(value) =>
                setFilters((prev) => ({
                  ...prev,
                  branch_id: value,
                  page: 1,
                }))
              }
              allowClear
            >
              {user?.branches?.map((branch) => (
                <Option key={branch.id} value={branch.id}>
                  {branch.name}
                </Option>
              ))}
            </Select>
          </Col>
          <Col xs={24} sm={12} md={3}>
            <Select
              placeholder="Source"
              value={filters.source}
              style={{ width: "100%" }}
              onChange={(value) =>
                setFilters((prev) => ({
                  ...prev,
                  source: value,
                  page: 1,
                }))
              }
              allowClear
            >
              <Option value="quotation">From Quotation</Option>
              <Option value="direct">Direct Sale</Option>
            </Select>
          </Col>
          <Col xs={24} sm={12} md={2}>
            <Button
              onClick={() => {
                setFilters({
                  page: 1,
                  limit: 20,
                  search: "",
                });
              }}
              disabled={!hasActiveFilters()}
            >
              Clear
            </Button>
          </Col>
        </Row>

        {/* Active Filters Display */}
        {hasActiveFilters() && (
          <Row style={{ marginBottom: 16 }}>
            <Col span={24}>
              <div
                style={{
                  padding: "8px 12px",
                  borderRadius: "6px",
                  fontSize: "12px",
                  color: "#666",
                }}
              >
                <Text strong>Active Filters: </Text>
                {filters.search && (
                  <Tag
                    closable
                    onClose={() => {
                      setFilters((prev) => ({ ...prev, search: "" }));
                    }}
                  >
                    Search: {filters.search}
                  </Tag>
                )}
                {filters.payment_status && (
                  <Tag
                    closable
                    onClose={() =>
                      setFilters((prev) => ({
                        ...prev,
                        payment_status: undefined,
                      }))
                    }
                  >
                    Status: {filters.payment_status}
                  </Tag>
                )}
                {filters.payment_method && (
                  <Tag
                    closable
                    onClose={() =>
                      setFilters((prev) => ({
                        ...prev,
                        payment_method: undefined,
                      }))
                    }
                  >
                    Method: {filters.payment_method}
                  </Tag>
                )}
                {filters.date_from && filters.date_to && (
                  <Tag
                    closable
                    onClose={() =>
                      setFilters((prev) => ({
                        ...prev,
                        date_from: undefined,
                        date_to: undefined,
                      }))
                    }
                  >
                    Date: {dayjs(filters.date_from).format("MMM DD")} -{" "}
                    {dayjs(filters.date_to).format("MMM DD, YYYY")}
                  </Tag>
                )}
                {filters.branch_id && (
                  <Tag
                    closable
                    onClose={() =>
                      setFilters((prev) => ({ ...prev, branch_id: undefined }))
                    }
                  >
                    Branch:{" "}
                    {
                      user?.branches.find(
                        (branch) => branch.id === filters.branch_id,
                      )?.name
                    }
                  </Tag>
                )}
              </div>
            </Col>
          </Row>
        )}

        <Table
          columns={tableColumns}
          dataSource={salesQuery.data?.data || []}
          loading={salesQuery.isLoading}
          rowKey="id"
          onChange={(pagination, _filters, sorter, extra) => {
            // antd fires onChange for every table interaction, so branch on the
            // action: sorting used to run on page changes too and knock the
            // page back to 1, making "next page" a no-op.
            if (extra.action === "paginate") {
              const newPage = pagination.current || 1;
              const newLimit = pagination.pageSize || 20;

              if (newPage !== filters.page || newLimit !== filters.limit) {
                setFilters((prev) => ({
                  ...prev,
                  page: newPage,
                  // Changing page size re-anchors the list at the first page
                  limit: newLimit,
                  ...(newLimit !== prev.limit ? { page: 1 } : {}),
                }));
              }
              return;
            }

            if (extra.action === "sort" && sorter && !Array.isArray(sorter)) {
              const sortField = sorter.field as string;
              const sortOrder =
                sorter.order === "ascend"
                  ? "asc"
                  : sorter.order === "descend"
                    ? "desc"
                    : undefined;

              setFilters((prev) => ({
                ...prev,
                sort_by: sortOrder ? sortField : "created_at",
                sort_order: sortOrder || "desc",
                page: 1, // Reset to first page when sorting
              }));
            }
          }}
          pagination={{
            current: filters.page,
            pageSize: filters.limit,
            total: salesQuery.data?.meta.total || 0,
            showSizeChanger: true,
            showQuickJumper: true,
            showTotal: (total, range) =>
              `${range[0]}-${range[1]} of ${total} sales`,
          }}
        />
      </Card>

      <Modal
        title={`Delete sale ${deleteTarget?.sale_number ?? ""}`}
        open={!!deleteTarget}
        onCancel={() => setDeleteTarget(null)}
        okText="Delete Sale"
        okButtonProps={{ danger: true, loading: deleteMutation.isPending }}
        onOk={() =>
          deleteTarget &&
          deleteMutation.mutate({
            id: deleteTarget.id!,
            reason: deleteReason.trim() || undefined,
          })
        }
      >
        <p>
          The sale is kept under <strong>Deleted Sales</strong> and the stock it
          sold is put back into the original batches. Sales that already have a
          return against them cannot be deleted.
        </p>
        <Input.TextArea
          rows={3}
          placeholder="Reason (optional)"
          value={deleteReason}
          onChange={(e) => setDeleteReason(e.target.value)}
          maxLength={500}
        />
      </Modal>
    </div>
  );
};

export default SalesTable;

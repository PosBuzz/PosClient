import { Modal, Table, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import dayjs from "dayjs";
import { Link } from "react-router-dom";
import { inventoryApi } from "../api/inventory-api";
import { queryKeys } from "../constants/queryKeys";

/** The sales that took units from one batch, for a recall or a complaint */
export function BatchSalesModal({
  batchId,
  batchNumber,
  onClose,
}: {
  batchId: number | null;
  batchNumber?: string;
  onClose: () => void;
}) {
  const sales = useQuery({
    queryKey: [queryKeys.batches, "sales", batchId],
    queryFn: () => inventoryApi.getBatchSales(batchId!),
    enabled: batchId !== null,
  });
  return (
    <Modal
      open={batchId !== null}
      onCancel={onClose}
      footer={null}
      width={720}
      title={`Sold from batch ${batchNumber ?? ""}`}
    >
      {sales.isError ? (
        <Typography.Text type="danger">
          The sales of this batch could not be loaded.
        </Typography.Text>
      ) : (
        <Table
          size="small"
          rowKey={(row) => `${row.sale_id}-${row.quantity}`}
          loading={sales.isLoading}
          dataSource={sales.data?.sales ?? []}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          locale={{ emptyText: "No sale has used this batch yet" }}
          scroll={{ x: "max-content" }}
          columns={[
            {
              title: "Sale",
              key: "sale",
              render: (_, row) => (
                <Link to={`/sales/${row.sale_id}`}>{row.sale_number}</Link>
              ),
            },
            {
              title: "Date",
              dataIndex: "sale_date",
              render: (date: string) => dayjs(date).format("DD/MM/YYYY"),
            },
            {
              title: "Customer",
              key: "customer",
              render: (_, row) =>
                row.customer_name || row.customer_phone
                  ? [row.customer_name, row.customer_phone]
                      .filter(Boolean)
                      .join(" · ")
                  : "Walk-in",
            },
            { title: "Qty", dataIndex: "quantity", align: "right" },
            {
              title: "Returned",
              dataIndex: "returned_quantity",
              align: "right",
            },
          ]}
        />
      )}
    </Modal>
  );
}

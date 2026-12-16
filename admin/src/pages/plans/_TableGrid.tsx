/* eslint-disable */

import { DeleteOutlined, EditOutlined } from "@ant-design/icons";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button, Popconfirm, Space, Table, Tag } from "antd";
import { deleteApi, get } from "../../api/http";
import { endpoints } from "../../api/endpoints";
import { useMessageStore } from "../../stores/messageStore";
import { getErrorMessage } from "../../utils/api-error";

export default function _TableGrid({ model, onClickEdit }) {
  const { messageApi } = useMessageStore();
  const KEY = `all-${model}`;

  const {
    isLoading,
    isError,
    data: fetchData,
    refetch,
  } = useQuery({
    queryKey: [KEY],
    queryFn: () => get(endpoints.plan),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: any) => await deleteApi(`${endpoints.plan}/${id}`),
    onSuccess: () => {
      messageApi?.success("Deleted Successfully");
      refetch();
    },
    onError: (error) => {
      messageApi?.error(getErrorMessage(error, "Something went wrong"));
    },
  });

  const handleDeleteClient = (id: any) => {
    deleteMutation.mutate(id);
  };

  const columns = [
    {
      title: "Name",
      dataIndex: "name",
      key: "name",
    },
    {
      title: "Price",
      dataIndex: "price",
      key: "Price",
    },
    {
      title: "Max Products",
      key: "max_products",
      render: (record: any) =>
        record.max_products ? (
          record.max_products
        ) : (
          <Tag color="green">Unlimited</Tag>
        ),
    },
    {
      title: "Features",
      render: (record: any) =>
        record.features?.length ? (
          <>
            {record.features.map((f: any) => (
              <Tag color="purple" key={f.id}>
                {f.feature_key}
                {f.limit_value === null || f.limit_value === undefined
                  ? ""
                  : ` (${f.limit_value})`}
              </Tag>
            ))}
          </>
        ) : (
          <Tag>None</Tag>
        ),
      key: "features",
    },
    {
      title: "Permissions",
      render: (record: any) => (
        <>
          {record.permissions?.map((p: any) => (
            <Tag color="blue" key={p.permission_id}>
              {p.permission?.label || p.permission?.action}
            </Tag>
          ))}
        </>
      ),
      key: "permissions",
    },
    {
      title: "Actions",
      key: "actions",
      render: (record: any) => (
        <Space>
          <Button onClick={() => onClickEdit(record)} type={"link"}>
            <EditOutlined />
          </Button>
          <Popconfirm
            title="Delete this item?"
            description="This action cannot be undone"
            onConfirm={() => handleDeleteClient(record.id)}
            okText="Yes"
            cancelText="No"
          >
            <Button danger type={"link"}>
              <DeleteOutlined />
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  if (isError) {
    return <p>Failed to load data</p>;
  }

  return (
    <>
      <Table
        rowKey="id"
        scroll={{
          x: true,
        }}
        loading={isLoading}
        columns={columns}
        dataSource={fetchData}
      />
    </>
  );
}

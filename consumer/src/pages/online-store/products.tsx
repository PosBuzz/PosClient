import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Segmented, Space, Table, Tag } from "antd";
import { useState } from "react";
import { Link } from "react-router-dom";
import { storeApi } from "../../api/store-api";
import PageTitle from "../../components/PageTitle";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import type { StoreProductRow } from "../../types/store.types";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";

const PAGE = 20;
const taka = (value: number | null) =>
  value === null ? "-" : `৳${value.toLocaleString("en-BD")}`;

/** Online Store → Products: which products are on the website, with bulk publish and hide. */
export default function OnlineStoreProducts() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const canPublish = useAuthStore((s) =>
    s.user?.permissions.includes(Permissions.online_store_publish),
  );
  const [state, setState] = useState("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<number[]>([]);

  const list = useQuery({
    queryKey: [queryKeys.storeProducts, state, search, page],
    queryFn: () =>
      storeApi.products({
        state,
        search: search || undefined,
        page,
        limit: PAGE,
      }),
    staleTime: queryStaleTimeMap[queryKeys.storeProducts],
  });
  const refresh = () => {
    setSelected([]);
    return queryClient.invalidateQueries({
      queryKey: [queryKeys.storeProducts],
    });
  };
  const fail = (error: unknown) =>
    messageApi?.error(getErrorMessage(error, "The change could not be saved."));
  const publish = useMutation({
    mutationFn: storeApi.publishProducts,
    onSuccess: ({ published }) => {
      messageApi?.success(
        published === 1
          ? "1 product is on the website."
          : `${published} products are on the website.`,
      );
      refresh();
    },
    onError: fail,
  });
  const hide = useMutation({
    mutationFn: storeApi.unpublishProducts,
    onSuccess: ({ unpublished }) => {
      messageApi?.success(
        unpublished === 1
          ? "1 product is hidden from the website."
          : `${unpublished} products are hidden from the website.`,
      );
      refresh();
    },
    onError: fail,
  });

  const data = list.data;
  return (
    <>
      {setPageTitle("Online Store products")}
      <PageTitle
        title="Products on the website"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Online Store" },
          { title: "Products" },
        ]}
      />
      {list.isError ? (
        <Alert
          type="error"
          className="mb-4!"
          message={getErrorMessage(
            list.error,
            "The products could not be loaded.",
          )}
        />
      ) : null}
      {data?.product_limit != null ? (
        <Alert
          type="info"
          className="mb-4!"
          message={`Your plan allows ${data.product_limit} products on the website; ${data.counts.published} are there now.`}
        />
      ) : null}
      <Space wrap className="mb-4!">
        <Segmented
          value={state}
          onChange={(value) => {
            setState(String(value));
            setPage(1);
          }}
          options={[
            { value: "all", label: "All" },
            {
              value: "published",
              label: `On the website${data ? ` (${data.counts.published})` : ""}`,
            },
            {
              value: "unpublished",
              label: `Not on the website yet${data ? ` (${data.counts.not_published})` : ""}`,
            },
          ]}
        />
        <Input.Search
          allowClear
          placeholder="Search name, code or SKU"
          aria-label="Search products"
          onSearch={(value) => {
            setSearch(value.trim());
            setPage(1);
          }}
        />
        {canPublish ? (
          <>
            <Button
              type="primary"
              disabled={!selected.length}
              loading={publish.isPending}
              onClick={() => publish.mutate(selected)}
            >
              Put on the website
            </Button>
            <Button
              disabled={!selected.length}
              loading={hide.isPending}
              onClick={() => hide.mutate(selected)}
            >
              Hide from the website
            </Button>
          </>
        ) : null}
      </Space>
      <Table<StoreProductRow>
        rowKey="id"
        size="small"
        scroll={{ x: "max-content" }}
        loading={list.isLoading}
        dataSource={data?.items ?? []}
        locale={{ emptyText: "No products found" }}
        rowSelection={
          canPublish
            ? {
                selectedRowKeys: selected,
                onChange: (keys) => setSelected(keys as number[]),
              }
            : undefined
        }
        pagination={{
          current: page,
          pageSize: PAGE,
          total: data?.total ?? 0,
          showSizeChanger: false,
          onChange: setPage,
        }}
        columns={[
          {
            title: "Product",
            render: (_, row) => (
              <Link to={`/online-store/products/${row.id}`}>{row.name}</Link>
            ),
          },
          {
            title: "Category",
            render: (_, row) => row.category?.name ?? "None",
          },
          {
            title: "Price",
            render: (_, row) =>
              row.price_from === row.price_to
                ? taka(row.price_from)
                : `${taka(row.price_from)} - ${taka(row.price_to)}`,
          },
          {
            title: "In online stock",
            dataIndex: "stock",
          },
          {
            title: "Website",
            render: (_, row) =>
              row.is_published ? (
                <Tag color="green">On the website</Tag>
              ) : (
                <Tag>Not on the website</Tag>
              ),
          },
        ]}
      />
    </>
  );
}

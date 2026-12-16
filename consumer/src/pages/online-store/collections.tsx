import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Card, Input, InputNumber, Switch, Table } from "antd";
import { useState } from "react";
import { storeApi } from "../../api/store-api";
import PageTitle from "../../components/PageTitle";
import SiteImagePicker from "../../components/SiteImagePicker";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import type {
  StoreCollection,
  StoreCollectionChange,
} from "../../types/store.types";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";

type Kind = "category" | "tag";

function CollectionTable({
  kind,
  rows,
  canEdit,
  onSave,
  saving,
}: {
  kind: Kind;
  rows: StoreCollection[];
  canEdit: boolean;
  onSave: (id: number, change: StoreCollectionChange) => void;
  saving: boolean;
}) {
  const [slugs, setSlugs] = useState<Record<number, string>>({});
  return (
    <Table<StoreCollection>
      size="small"
      rowKey="id"
      pagination={false}
      dataSource={rows}
      scroll={{ x: "max-content" }}
      locale={{
        emptyText: `No ${kind === "category" ? "categories" : "tags"} yet`,
      }}
      columns={[
        { title: "Name", dataIndex: "name" },
        { title: "Published products", dataIndex: "published_count" },
        {
          title: "Shown on the website",
          render: (_, row) => (
            <Switch
              aria-label={`Show ${row.name}`}
              checked={row.is_visible}
              disabled={!canEdit || saving}
              onChange={(is_visible) => onSave(row.id, { is_visible })}
            />
          ),
        },
        {
          title: "Order",
          render: (_, row) => (
            <InputNumber
              aria-label={`Order of ${row.name}`}
              min={0}
              max={10000}
              disabled={!canEdit}
              defaultValue={row.position}
              onBlur={(e) => {
                const value = Number(e.target.value);
                if (Number.isInteger(value) && value !== row.position) {
                  onSave(row.id, { position: value });
                }
              }}
            />
          ),
        },
        {
          title: "Web address",
          render: (_, row) => (
            <Input
              aria-label={`Web address of ${row.name}`}
              disabled={!canEdit}
              maxLength={80}
              value={slugs[row.id] ?? row.slug}
              onChange={(e) =>
                setSlugs((s) => ({ ...s, [row.id]: e.target.value }))
              }
              onBlur={() => {
                const next = slugs[row.id];
                if (next !== undefined && next !== row.slug) {
                  onSave(row.id, { slug: next });
                }
              }}
            />
          ),
        },
        {
          title: "Cover picture",
          render: (_, row) => (
            <SiteImagePicker
              label={`cover of ${row.name}`}
              kind="CATEGORY"
              url={row.cover?.url}
              disabled={!canEdit}
              onPicked={(image) =>
                onSave(row.id, { cover_media_id: image.media_id })
              }
              onClear={() => onSave(row.id, { cover_media_id: null })}
            />
          ),
        },
      ]}
    />
  );
}

/** Online Store → Collections: how categories and tags appear on the website. */
export default function OnlineStoreCollections() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const canEdit = !!useAuthStore((s) =>
    s.user?.permissions.includes(Permissions.online_store_products_edit),
  );
  const query = useQuery({
    queryKey: [queryKeys.storeCollections],
    queryFn: storeApi.collections,
    staleTime: queryStaleTimeMap[queryKeys.storeCollections],
  });
  const onSuccess = (data: unknown) => {
    queryClient.setQueryData([queryKeys.storeCollections], data);
    messageApi?.success("Saved.");
  };
  const onError = (error: unknown) => {
    queryClient.invalidateQueries({ queryKey: [queryKeys.storeCollections] });
    messageApi?.error(getErrorMessage(error, "The change could not be saved."));
  };
  const category = useMutation({
    mutationFn: ({
      id,
      change,
    }: {
      id: number;
      change: StoreCollectionChange;
    }) => storeApi.saveCategory(id, change),
    onSuccess,
    onError,
  });
  const tag = useMutation({
    mutationFn: ({
      id,
      change,
    }: {
      id: number;
      change: StoreCollectionChange;
    }) => storeApi.saveTag(id, change),
    onSuccess,
    onError,
  });
  return (
    <>
      {setPageTitle("Online Store collections")}
      <PageTitle
        title="Collections and tags"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Online Store" },
          { title: "Collections" },
        ]}
      />
      {query.isError ? (
        <Alert
          type="error"
          message={getErrorMessage(
            query.error,
            "The collections could not be loaded.",
          )}
        />
      ) : null}
      <Card title="Categories" className="mb-4!">
        <p>
          Categories are shown on the website when they have a published
          product.
        </p>
        <CollectionTable
          kind="category"
          rows={query.data?.categories ?? []}
          canEdit={canEdit}
          saving={category.isPending}
          onSave={(id, change) => category.mutate({ id, change })}
        />
      </Card>
      <Card title="Tags">
        <p>
          Tags are hidden from the website until you show them, because shops
          also use tags for their own notes.
        </p>
        <CollectionTable
          kind="tag"
          rows={query.data?.tags ?? []}
          canEdit={canEdit}
          saving={tag.isPending}
          onSave={(id, change) => tag.mutate({ id, change })}
        />
      </Card>
    </>
  );
}

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Table,
} from "antd";
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { storeApi } from "../../api/store-api";
import PageTitle from "../../components/PageTitle";
import SiteImagePicker from "../../components/SiteImagePicker";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import type {
  StoreProductDetail,
  StoreProductSave,
} from "../../types/store.types";
import { getErrorMessage } from "../../utils/api-error";
import { RECOMMENDED_PRODUCT_PICTURE } from "../../utils/shrink-image";
import { setPageTitle } from "../../utils/setPageTitle";
import { parseSizeChart, sizeChartToText } from "../../utils/size-chart";

interface Picture {
  media_id: number;
  url: string;
  alt: string | null;
  variant_id: number | null;
}

/** Online Store → Products → one product: its web address, text, pictures, size chart and website prices. */
export default function OnlineStoreProduct() {
  const { id } = useParams();
  const productId = Number(id);
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const permissions = useAuthStore((s) => s.user?.permissions ?? []);
  const canEdit = permissions.includes(Permissions.online_store_products_edit);
  const canPublish = permissions.includes(Permissions.online_store_publish);

  const query = useQuery({
    queryKey: [queryKeys.storeProduct, productId],
    queryFn: () => storeApi.product(productId),
    staleTime: queryStaleTimeMap[queryKeys.storeProduct],
  });
  const product = query.data;

  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [seoTitle, setSeoTitle] = useState("");
  const [seoDescription, setSeoDescription] = useState("");
  const [askForSize, setAskForSize] = useState(false);
  const [chartOn, setChartOn] = useState(false);
  const [chartText, setChartText] = useState("");
  const [prices, setPrices] = useState<Record<number, number | null>>({});
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [related, setRelated] = useState<
    Array<{ value: number; label: string }>
  >([]);
  const [chartError, setChartError] = useState<string | null>(null);
  const [options, setOptions] = useState<
    Array<{ value: number; label: string }>
  >([]);

  const load = (p: StoreProductDetail) => {
    setSlug(p.slug ?? p.suggested_slug);
    setDescription(p.web_description ?? "");
    setSeoTitle(p.seo_title ?? "");
    setSeoDescription(p.seo_description ?? "");
    setAskForSize(p.ask_for_size);
    setChartOn(p.size_chart_enabled);
    setChartText(sizeChartToText(p.size_chart));
    setPrices(Object.fromEntries(p.variants.map((v) => [v.id, v.web_price])));
    setPictures(
      p.images.map((i) => ({
        media_id: i.media_id,
        url: i.url,
        alt: i.alt,
        variant_id: i.variant_id,
      })),
    );
    setRelated(p.goes_well_with.map((r) => ({ value: r.id, label: r.name })));
    setChartError(null);
  };
  useEffect(() => {
    if (product) load(product);
  }, [product]);

  const done = (saved: StoreProductDetail, text: string) => {
    queryClient.setQueryData([queryKeys.storeProduct, productId], saved);
    queryClient.invalidateQueries({ queryKey: [queryKeys.storeProducts] });
    messageApi?.success(text);
  };
  const fail = (error: unknown) =>
    messageApi?.error(getErrorMessage(error, "The change could not be saved."));

  const save = useMutation({
    mutationFn: (body: StoreProductSave) =>
      storeApi.saveProduct(productId, body),
    onSuccess: (saved) => done(saved, "Saved."),
    onError: fail,
  });
  const togglePublish = useMutation({
    mutationFn: async (on: boolean) => {
      if (on) await storeApi.publishProducts([productId]);
      else await storeApi.unpublishProducts([productId]);
    },
    onSuccess: async (_, on) => {
      done(
        await storeApi.product(productId),
        on ? "The product is on the website." : "The product is hidden.",
      );
    },
    onError: fail,
  });

  const submit = () => {
    if (!product) return;
    const body: StoreProductSave = {
      slug,
      web_description: description.trim() || null,
      seo_title: seoTitle.trim() || null,
      seo_description: seoDescription.trim() || null,
      ask_for_size: askForSize,
      size_chart_enabled: chartOn,
      goes_well_with: related.map((r) => r.value),
      images: pictures.map((p) => ({
        media_id: p.media_id,
        alt: p.alt,
        variant_id: p.variant_id,
      })),
    };
    if (chartText.trim()) {
      const parsed = parseSizeChart(chartText);
      if ("error" in parsed) {
        setChartError(parsed.error);
        return;
      }
      body.size_chart = parsed.chart;
    } else if (chartOn) {
      setChartError("Add the size chart, or switch it off.");
      return;
    } else {
      body.size_chart = null;
    }
    setChartError(null);
    if (canPublish) {
      body.prices = product.variants
        .filter((v) => (prices[v.id] ?? null) !== v.web_price)
        .map((v) => ({ variant_id: v.id, web_price: prices[v.id] ?? null }));
    }
    save.mutate(body);
  };

  const move = (index: number, by: number) =>
    setPictures((list) => {
      const next = [...list];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });

  return (
    <>
      {setPageTitle("Product on the website")}
      <PageTitle
        title={product?.name ?? "Product"}
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Online Store" },
          { title: "Products", href: "/online-store/products" },
          { title: product?.name ?? "Product" },
        ]}
      />
      {query.isError ? (
        <Alert
          type="error"
          message={getErrorMessage(
            query.error,
            "The product could not be loaded.",
          )}
        />
      ) : null}
      {product ? (
        <Space direction="vertical" size="middle" style={{ width: "100%" }}>
          <Card title="On the website">
            <Space wrap>
              <Switch
                aria-label="Show this product on the website"
                checked={product.is_published}
                disabled={!canPublish}
                loading={togglePublish.isPending}
                onChange={(on) => togglePublish.mutate(on)}
              />
              {product.is_published
                ? "Visitors can see this product."
                : "Visitors cannot see this product yet."}
              {!product.category ? (
                <Alert
                  type="warning"
                  message="Give the product a category in the product screen before putting it on the website."
                />
              ) : null}
            </Space>
            {product.is_published && product.host && product.slug ? (
              <p className="mt-2!">
                Address: {product.host}/products/{product.slug}
              </p>
            ) : null}
          </Card>
          <Card title="Page">
            <Form layout="vertical" disabled={!canEdit}>
              <Form.Item
                label="Web address"
                extra="Letters and numbers; a changed address keeps the old link working."
              >
                <Input
                  aria-label="Web address"
                  value={slug}
                  maxLength={80}
                  onChange={(e) => setSlug(e.target.value)}
                />
              </Form.Item>
              <Form.Item label="Description for the website">
                <Input.TextArea
                  aria-label="Description for the website"
                  rows={4}
                  maxLength={5000}
                  placeholder={product.description ?? ""}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </Form.Item>
              <Form.Item label="Search title">
                <Input
                  aria-label="Search title"
                  maxLength={70}
                  value={seoTitle}
                  onChange={(e) => setSeoTitle(e.target.value)}
                />
              </Form.Item>
              <Form.Item label="Search description">
                <Input.TextArea
                  aria-label="Search description"
                  rows={2}
                  maxLength={200}
                  value={seoDescription}
                  onChange={(e) => setSeoDescription(e.target.value)}
                />
              </Form.Item>
            </Form>
          </Card>
          <Card title="Pictures (the first one is the main picture)">
            <Space direction="vertical" style={{ width: "100%" }}>
              {pictures.map((picture, index) => (
                <Space key={picture.media_id} wrap>
                  <img
                    src={picture.url}
                    alt={picture.alt ?? `Picture ${index + 1}`}
                    style={{ width: 56, height: 56, objectFit: "cover" }}
                  />
                  <Input
                    aria-label={`Description of picture ${index + 1}`}
                    placeholder="Description (for screen readers)"
                    maxLength={160}
                    disabled={!canEdit}
                    value={picture.alt ?? ""}
                    onChange={(e) =>
                      setPictures((list) =>
                        list.map((p, i) =>
                          i === index ? { ...p, alt: e.target.value } : p,
                        ),
                      )
                    }
                  />
                  <Select
                    aria-label={`Variant of picture ${index + 1}`}
                    allowClear
                    placeholder="All variants"
                    style={{ minWidth: 140 }}
                    disabled={!canEdit}
                    value={picture.variant_id ?? undefined}
                    options={product.variants.map((v) => ({
                      value: v.id,
                      label: v.name,
                    }))}
                    onChange={(value) =>
                      setPictures((list) =>
                        list.map((p, i) =>
                          i === index ? { ...p, variant_id: value ?? null } : p,
                        ),
                      )
                    }
                  />
                  <Button
                    disabled={!canEdit || index === 0}
                    onClick={() => move(index, -1)}
                    aria-label={`Move picture ${index + 1} up`}
                  >
                    Up
                  </Button>
                  <Button
                    disabled={!canEdit || index === pictures.length - 1}
                    onClick={() => move(index, 1)}
                    aria-label={`Move picture ${index + 1} down`}
                  >
                    Down
                  </Button>
                  <Button
                    danger
                    disabled={!canEdit}
                    onClick={() =>
                      setPictures((list) => list.filter((_, i) => i !== index))
                    }
                    aria-label={`Remove picture ${index + 1}`}
                  >
                    Remove
                  </Button>
                </Space>
              ))}
              {pictures.length < 10 ? (
                <SiteImagePicker
                  label="a product picture"
                  kind="PRODUCT"
                  disabled={!canEdit}
                  onPicked={(image) =>
                    setPictures((list) => [
                      ...list,
                      {
                        media_id: image.media_id,
                        url: image.url,
                        alt: image.alt,
                        variant_id: null,
                      },
                    ])
                  }
                />
              ) : (
                <span>A product can have at most 10 pictures.</span>
              )}
              <small>
                Best size: {RECOMMENDED_PRODUCT_PICTURE}. Under 3MB (JPG, PNG or
                WEBP).
              </small>
            </Space>
          </Card>
          <Card title="Prices">
            <Table
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={product.variants}
              scroll={{ x: "max-content" }}
              columns={[
                { title: "Variant", dataIndex: "name" },
                { title: "Regular price", dataIndex: "regular_price" },
                {
                  title: "Website price",
                  render: (_, v) => (
                    <InputNumber
                      aria-label={`Website price of ${v.name}`}
                      min={0.01}
                      max={10000000}
                      precision={2}
                      placeholder="Same as regular"
                      disabled={!canPublish}
                      value={prices[v.id] ?? null}
                      onChange={(value) =>
                        setPrices((p) => ({ ...p, [v.id]: value }))
                      }
                    />
                  ),
                },
                { title: "In online stock", dataIndex: "stock" },
              ]}
            />
            {!canPublish ? (
              <small>
                Only people who can publish can change website prices.
              </small>
            ) : (
              <small>
                Leave a website price empty to charge the regular price.
              </small>
            )}
          </Card>
          <Card title="Size guide and related products">
            <Form layout="vertical" disabled={!canEdit}>
              <Form.Item>
                <Switch
                  aria-label="Ask for size instead of a guide"
                  checked={askForSize}
                  onChange={setAskForSize}
                  style={{ marginRight: 8 }}
                />
                Let customers ask for their size by chat
              </Form.Item>
              <Form.Item>
                <Switch
                  aria-label="Turn the size chart on"
                  checked={chartOn}
                  onChange={setChartOn}
                  style={{ marginRight: 8 }}
                />
                Show a size chart
              </Form.Item>
              <Form.Item
                label="Size chart"
                extra="First line: the column names. One line per row, values separated by commas."
                validateStatus={chartError ? "error" : undefined}
                help={chartError ?? undefined}
              >
                <Input.TextArea
                  aria-label="Size chart"
                  rows={5}
                  value={chartText}
                  onChange={(e) => setChartText(e.target.value)}
                />
              </Form.Item>
              <Form.Item label="Goes well with (up to 8)">
                <Select
                  mode="multiple"
                  labelInValue={false}
                  aria-label="Goes well with"
                  filterOption={false}
                  maxCount={8}
                  value={related.map((r) => r.value)}
                  options={[
                    ...related,
                    ...options.filter(
                      (o) => !related.some((r) => r.value === o.value),
                    ),
                  ]}
                  onSearch={async (text) => {
                    if (text.trim().length < 2) return;
                    try {
                      const found = await storeApi.products({
                        search: text.trim(),
                        limit: 10,
                      });
                      setOptions(
                        found.items
                          .filter((p) => p.id !== productId)
                          .map((p) => ({ value: p.id, label: p.name })),
                      );
                    } catch (error) {
                      fail(error);
                    }
                  }}
                  onChange={(values: number[]) => {
                    const all = [...related, ...options];
                    setRelated(
                      values.flatMap(
                        (v) => all.find((o) => o.value === v) ?? [],
                      ),
                    );
                  }}
                />
              </Form.Item>
            </Form>
          </Card>
          {canEdit ? (
            <Button type="primary" loading={save.isPending} onClick={submit}>
              Save changes
            </Button>
          ) : null}
        </Space>
      ) : null}
    </>
  );
}

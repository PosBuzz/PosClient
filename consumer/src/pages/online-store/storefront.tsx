import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
} from "antd";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { storeApi } from "../../api/store-api";
import PageTitle from "../../components/PageTitle";
import SiteImagePicker from "../../components/SiteImagePicker";
import PreviewButton from "./preview-button";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import type { SiteData, SiteDraft, SiteSection } from "../../types/store.types";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";

const SECTION_TYPES: Array<{ value: SiteSection["type"]; label: string }> = [
  { value: "hero", label: "Big banner with a button" },
  { value: "products", label: "Products" },
  { value: "categories", label: "Categories" },
  { value: "banner", label: "Picture banner" },
  { value: "text", label: "Text" },
  { value: "image_text", label: "Picture and text" },
];
const TABS = [
  "home",
  "header",
  "look",
  "about",
  "footer",
  "chat",
  "seo",
  "versions",
];

/** Online Store → Storefront: the theme tabs (kept as a draft) and the earlier versions. */
export default function OnlineStoreStorefront() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const [params, setParams] = useSearchParams();
  const tab = TABS.includes(params.get("tab") ?? "")
    ? params.get("tab")!
    : "home";
  const permissions = useAuthStore((s) => s.user?.permissions ?? []);
  const canEdit = permissions.includes(
    Permissions.online_store_storefront_edit,
  );
  const canSeo = permissions.includes(Permissions.online_store_seo);
  const canPublish = permissions.includes(Permissions.online_store_publish);

  const query = useQuery({
    queryKey: [queryKeys.storeSite],
    queryFn: storeApi.site,
    staleTime: queryStaleTimeMap[queryKeys.storeSite],
  });
  const versions = useQuery({
    queryKey: [queryKeys.storeVersions],
    queryFn: storeApi.versions,
    staleTime: queryStaleTimeMap[queryKeys.storeVersions],
  });
  const [data, setData] = useState<SiteData | null>(null);
  const [dirty, setDirty] = useState(false);
  const [media, setMedia] = useState<SiteDraft["media"]>({});
  useEffect(() => {
    if (query.data) {
      setData(structuredClone(query.data.data));
      setMedia(query.data.media);
      setDirty(false);
    }
  }, [query.data]);

  const change = (apply: (draft: SiteData) => void) => {
    setData((current) => {
      if (!current) return current;
      const next = structuredClone(current);
      apply(next);
      return next;
    });
    setDirty(true);
  };
  const fail = (error: unknown) =>
    messageApi?.error(getErrorMessage(error, "The change could not be saved."));
  const loaded = (site: SiteDraft, text: string) => {
    queryClient.setQueryData([queryKeys.storeSite], site);
    queryClient.invalidateQueries({ queryKey: [queryKeys.storeVersions] });
    queryClient.invalidateQueries({ queryKey: [queryKeys.storeSettings] });
    messageApi?.success(text);
  };
  const save = useMutation({
    mutationFn: () => storeApi.saveSite(data!, query.data!.revision),
    onSuccess: (site) => loaded(site, "Draft saved."),
    onError: fail,
  });
  const publish = useMutation({
    mutationFn: async () => {
      if (dirty) await storeApi.saveSite(data!, query.data!.revision);
      await storeApi.publishSite();
      return storeApi.site();
    },
    onSuccess: (site) => loaded(site, "The website is updated."),
    onError: fail,
  });
  const restore = useMutation({
    mutationFn: storeApi.restoreVersion,
    onSuccess: (site) =>
      loaded(site, "Restored into the draft. Publish to make it live."),
    onError: fail,
  });

  const text = (
    label: string,
    value: string,
    set: (value: string) => void,
    opts: { max?: number; rows?: number; editable?: boolean } = {},
  ) => {
    const Field = opts.rows ? Input.TextArea : Input;
    return (
      <div className="mb-3!">
        <label>
          <div>{label}</div>
          <Field
            aria-label={label}
            rows={opts.rows}
            maxLength={opts.max}
            disabled={!(opts.editable ?? canEdit)}
            value={value}
            onChange={(e) => {
              set(e.target.value);
            }}
          />
        </label>
      </div>
    );
  };
  const picture = (id: number | null) =>
    id ? (media[String(id)]?.url ?? null) : null;
  const linkList = (
    label: string,
    items: Array<{ label: string; href: string }>,
    apply: (
      draft: SiteData,
      list: Array<{ label: string; href: string }>,
    ) => void,
  ) => (
    <Card title={label} size="small" className="mb-3!">
      {items.map((item, index) => (
        <Space key={index} wrap className="mb-2!">
          <Input
            aria-label={`${label} name ${index + 1}`}
            placeholder="Name"
            maxLength={60}
            disabled={!canEdit}
            value={item.label}
            onChange={(e) =>
              change((d) =>
                apply(
                  d,
                  items.map((x, i) =>
                    i === index ? { ...x, label: e.target.value } : x,
                  ),
                ),
              )
            }
          />
          <Input
            aria-label={`${label} link ${index + 1}`}
            placeholder="/products or https://..."
            maxLength={500}
            disabled={!canEdit}
            value={item.href}
            onChange={(e) =>
              change((d) =>
                apply(
                  d,
                  items.map((x, i) =>
                    i === index ? { ...x, href: e.target.value } : x,
                  ),
                ),
              )
            }
          />
          <Button
            danger
            disabled={!canEdit}
            aria-label={`Remove ${label} ${index + 1}`}
            onClick={() =>
              change((d) =>
                apply(
                  d,
                  items.filter((_, i) => i !== index),
                ),
              )
            }
          >
            Remove
          </Button>
        </Space>
      ))}
      <Button
        disabled={!canEdit}
        onClick={() =>
          change((d) => apply(d, [...items, { label: "", href: "/" }]))
        }
      >
        Add a link
      </Button>
    </Card>
  );

  const sections = data?.home.sections ?? [];
  const setSection = (index: number, apply: (s: SiteSection) => void) =>
    change((d) => apply(d.home.sections[index]));
  const moveSection = (index: number, by: number) =>
    change((d) => {
      const list = d.home.sections;
      [list[index], list[index + by]] = [list[index + by], list[index]];
    });

  const homeTab = data && (
    <>
      {sections.map((section, index) => (
        <Card
          key={section.id}
          size="small"
          className="mb-3!"
          title={`${index + 1}. ${SECTION_TYPES.find((t) => t.value === section.type)?.label}`}
        >
          <div className="mb-3!">
            <Space wrap>
              <Switch
                aria-label={`Show section ${index + 1}`}
                checked={section.enabled}
                disabled={!canEdit}
                onChange={(on) => setSection(index, (s) => (s.enabled = on))}
              />
              <Button
                disabled={!canEdit || index === 0}
                aria-label={`Move section ${index + 1} up`}
                onClick={() => moveSection(index, -1)}
              >
                Up
              </Button>
              <Button
                disabled={!canEdit || index === sections.length - 1}
                aria-label={`Move section ${index + 1} down`}
                onClick={() => moveSection(index, 1)}
              >
                Down
              </Button>
              <Button
                danger
                disabled={!canEdit}
                aria-label={`Remove section ${index + 1}`}
                onClick={() => change((d) => d.home.sections.splice(index, 1))}
              >
                Remove
              </Button>
            </Space>
          </div>
          {[
            "hero",
            "products",
            "categories",
            "banner",
            "text",
            "image_text",
          ].includes(section.type) &&
            text(
              `Section ${index + 1} title`,
              section.settings.title ?? "",
              (v) => setSection(index, (s) => (s.settings.title = v)),
              { max: 120 },
            )}
          {section.type === "hero" &&
            text(
              `Section ${index + 1} subtitle`,
              section.settings.subtitle ?? "",
              (v) => setSection(index, (s) => (s.settings.subtitle = v)),
              { max: 200 },
            )}
          {(section.type === "text" || section.type === "image_text") &&
            text(
              `Section ${index + 1} text`,
              section.settings.body ?? "",
              (v) => setSection(index, (s) => (s.settings.body = v)),
              { max: 5000, rows: 4 },
            )}
          {["hero", "banner", "image_text"].includes(section.type) && (
            <div className="mb-3!">
              <SiteImagePicker
                label={`picture of section ${index + 1}`}
                url={picture(section.settings.media_id ?? null)}
                disabled={!canEdit}
                onPicked={(image) => {
                  setMedia((m) => ({
                    ...m,
                    [image.media_id]: { url: image.url, alt: image.alt },
                  }));
                  setSection(
                    index,
                    (s) => (s.settings.media_id = image.media_id),
                  );
                }}
                onClear={() =>
                  setSection(index, (s) => (s.settings.media_id = null))
                }
              />
            </div>
          )}
          {["hero", "banner", "text", "image_text"].includes(section.type) && (
            <Space wrap>
              {text(
                `Section ${index + 1} link`,
                section.settings.button_href ?? "",
                (v) => setSection(index, (s) => (s.settings.button_href = v)),
                { max: 500 },
              )}
              {text(
                `Section ${index + 1} button text`,
                section.settings.button_label ?? "",
                (v) => setSection(index, (s) => (s.settings.button_label = v)),
                { max: 40 },
              )}
            </Space>
          )}
          {section.type === "products" && (
            <Space wrap>
              <Select
                aria-label={`Section ${index + 1} category`}
                allowClear
                placeholder="Any category"
                style={{ minWidth: 180 }}
                disabled={!canEdit}
                value={section.settings.category || undefined}
                options={(query.data?.categories ?? []).map((c) => ({
                  value: c.slug,
                  label: c.name,
                }))}
                onChange={(v) =>
                  setSection(index, (s) => (s.settings.category = v ?? ""))
                }
              />
              <Select
                aria-label={`Section ${index + 1} tag`}
                allowClear
                placeholder="Any tag"
                style={{ minWidth: 180 }}
                disabled={!canEdit}
                value={section.settings.tag || undefined}
                options={(query.data?.tags ?? []).map((c) => ({
                  value: c.slug,
                  label: c.name,
                }))}
                onChange={(v) =>
                  setSection(index, (s) => (s.settings.tag = v ?? ""))
                }
              />
              <InputNumber
                aria-label={`Section ${index + 1} how many`}
                min={1}
                max={24}
                precision={0}
                disabled={!canEdit}
                value={section.settings.limit ?? 8}
                onChange={(v) =>
                  setSection(index, (s) => (s.settings.limit = v ?? 8))
                }
              />
            </Space>
          )}
        </Card>
      ))}
      <Space wrap>
        <Select
          aria-label="Kind of section to add"
          placeholder="Add a section"
          style={{ minWidth: 220 }}
          disabled={!canEdit || sections.length >= 30}
          key={sections.length}
          options={SECTION_TYPES}
          onChange={(type: SiteSection["type"]) =>
            change((d) =>
              d.home.sections.push({
                id: `s${Date.now().toString(36)}${d.home.sections.length}`,
                type,
                enabled: true,
                settings: {},
              }),
            )
          }
        />
        <span>
          With no sections the website shows your name, categories and newest
          products.
        </span>
      </Space>
    </>
  );

  const tabs = data
    ? [
        { key: "home", label: "Home page", children: homeTab },
        {
          key: "header",
          label: "Header & menu",
          children: (
            <>
              {text(
                "Announcement bar",
                data.header.announcement,
                (v) => change((d) => (d.header.announcement = v)),
                { max: 200 },
              )}
              <div className="mb-3!">
                <Switch
                  aria-label="Show the search box"
                  checked={data.header.show_search}
                  disabled={!canEdit}
                  onChange={(on) => change((d) => (d.header.show_search = on))}
                  style={{ marginRight: 8 }}
                />
                Show the search box
              </div>
              {linkList("Menu", data.menu, (d, list) => (d.menu = list))}
            </>
          ),
        },
        {
          key: "look",
          label: "Look",
          children: (
            <>
              {text(
                "Shop name",
                data.site.name,
                (v) => change((d) => (d.site.name = v)),
                { max: 80 },
              )}
              {text(
                "Tagline",
                data.site.tagline,
                (v) => change((d) => (d.site.tagline = v)),
                { max: 160 },
              )}
              <div className="mb-3!">
                <SiteImagePicker
                  label="logo"
                  url={picture(data.site.logo_media_id)}
                  disabled={!canEdit}
                  onPicked={(image) => {
                    setMedia((m) => ({
                      ...m,
                      [image.media_id]: { url: image.url, alt: image.alt },
                    }));
                    change((d) => (d.site.logo_media_id = image.media_id));
                  }}
                  onClear={() => change((d) => (d.site.logo_media_id = null))}
                />
              </div>
              <Space wrap size="large">
                <label>
                  <div>Main colour</div>
                  <input
                    type="color"
                    aria-label="Main colour"
                    disabled={!canEdit}
                    value={data.theme.primary_color}
                    onChange={(e) =>
                      change((d) => (d.theme.primary_color = e.target.value))
                    }
                  />
                </label>
                <label>
                  <div>Accent colour</div>
                  <input
                    type="color"
                    aria-label="Accent colour"
                    disabled={!canEdit}
                    value={data.theme.accent_color}
                    onChange={(e) =>
                      change((d) => (d.theme.accent_color = e.target.value))
                    }
                  />
                </label>
                <Select
                  aria-label="Style"
                  disabled={!canEdit}
                  value={data.theme.preset}
                  style={{ minWidth: 140 }}
                  options={[
                    { value: "classic", label: "Classic" },
                    { value: "modern", label: "Modern" },
                    { value: "minimal", label: "Minimal" },
                  ]}
                  onChange={(v) => change((d) => (d.theme.preset = v))}
                />
                <Select
                  aria-label="Font"
                  disabled={!canEdit}
                  value={data.theme.font}
                  style={{ minWidth: 140 }}
                  options={[
                    { value: "sans", label: "Clean" },
                    { value: "serif", label: "Elegant" },
                    { value: "bangla", label: "Bangla friendly" },
                  ]}
                  onChange={(v) => change((d) => (d.theme.font = v))}
                />
              </Space>
            </>
          ),
        },
        {
          key: "about",
          label: "About",
          children: (
            <>
              {text(
                "About page title",
                data.about.title,
                (v) => change((d) => (d.about.title = v)),
                { max: 120 },
              )}
              {text(
                "About page text",
                data.about.body,
                (v) => change((d) => (d.about.body = v)),
                { max: 5000, rows: 8 },
              )}
            </>
          ),
        },
        {
          key: "footer",
          label: "Footer",
          children: (
            <>
              {text(
                "Footer text",
                data.footer.text,
                (v) => change((d) => (d.footer.text = v)),
                { max: 500, rows: 3 },
              )}
              {linkList(
                "Footer links",
                data.footer.links,
                (d, list) => (d.footer.links = list),
              )}
            </>
          ),
        },
        {
          key: "chat",
          label: "Chat",
          children: (
            <>
              {text(
                "WhatsApp number",
                data.chat.whatsapp,
                (v) => change((d) => (d.chat.whatsapp = v)),
                { max: 20 },
              )}
              {text(
                "Messenger page name",
                data.chat.messenger_page,
                (v) => change((d) => (d.chat.messenger_page = v)),
                { max: 120 },
              )}
            </>
          ),
        },
        {
          key: "seo",
          label: "Search settings",
          children: (
            <>
              {!canSeo ? (
                <Alert
                  type="info"
                  className="mb-3!"
                  message="You need the SEO & Google permission to change these."
                />
              ) : null}
              {text(
                "Search title",
                data.seo.title,
                (v) => change((d) => (d.seo.title = v)),
                { max: 70, editable: canSeo },
              )}
              {text(
                "Search description",
                data.seo.description,
                (v) => change((d) => (d.seo.description = v)),
                { max: 200, rows: 3, editable: canSeo },
              )}
              <SiteImagePicker
                label="sharing picture"
                url={picture(data.seo.og_media_id)}
                disabled={!canSeo}
                onPicked={(image) => {
                  setMedia((m) => ({
                    ...m,
                    [image.media_id]: { url: image.url, alt: image.alt },
                  }));
                  change((d) => (d.seo.og_media_id = image.media_id));
                }}
                onClear={() => change((d) => (d.seo.og_media_id = null))}
              />
            </>
          ),
        },
        {
          key: "versions",
          label: "Versions",
          children: (
            <Table
              size="small"
              rowKey="id"
              pagination={false}
              loading={versions.isLoading}
              locale={{ emptyText: "Nothing has been published yet" }}
              dataSource={versions.data ?? []}
              columns={[
                {
                  title: "Published",
                  render: (_, v) =>
                    v.published_at
                      ? new Date(v.published_at).toLocaleString()
                      : "-",
                },
                { title: "By", render: (_, v) => v.published_by ?? "-" },
                { title: "", render: (_, v) => (v.is_live ? "Live now" : "") },
                {
                  title: "",
                  render: (_, v) =>
                    canPublish && !v.is_live ? (
                      <Button
                        size="small"
                        aria-label={`Restore the version of ${v.published_at ? new Date(v.published_at).toLocaleString() : v.id}`}
                        loading={restore.isPending}
                        onClick={() => restore.mutate(v.id)}
                      >
                        Restore into draft
                      </Button>
                    ) : null,
                },
              ]}
            />
          ),
        },
      ]
    : [];

  return (
    <>
      {setPageTitle("Online Store storefront")}
      <PageTitle
        title="Storefront"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Online Store" },
          { title: "Storefront" },
        ]}
        rightSection={
          <Space wrap>
            {canEdit ? (
              <PreviewButton
                beforeCreate={
                  dirty
                    ? () => save.mutateAsync().then(() => undefined)
                    : undefined
                }
                disabled={!data}
              />
            ) : null}
            {canEdit || canSeo ? (
              <Button
                disabled={!dirty}
                loading={save.isPending}
                onClick={() => save.mutate()}
              >
                Save draft
              </Button>
            ) : null}
            {canPublish ? (
              <Button
                type="primary"
                disabled={!dirty && !query.data?.has_unpublished_changes}
                loading={publish.isPending}
                onClick={() => publish.mutate()}
              >
                Publish
              </Button>
            ) : null}
          </Space>
        }
      />
      {query.isError ? (
        <Alert
          type="error"
          className="mb-4!"
          message={getErrorMessage(
            query.error,
            "The storefront could not be loaded.",
          )}
        />
      ) : null}
      {query.data ? (
        <Alert
          className="mb-4!"
          type={
            dirty || query.data.has_unpublished_changes ? "warning" : "success"
          }
          message={
            dirty
              ? "You have changes that are not saved."
              : query.data.has_unpublished_changes
                ? "The draft has changes that visitors cannot see yet. Publish to show them."
                : "Visitors see this version."
          }
        />
      ) : null}
      <Tabs
        activeKey={tab}
        onChange={(key) => setParams({ tab: key })}
        items={tabs}
      />
    </>
  );
}

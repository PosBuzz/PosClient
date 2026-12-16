import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Input,
  Space,
  Spin,
  Switch,
  Typography,
} from "antd";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { storeApi } from "../../api/store-api";
import PageTitle from "../../components/PageTitle";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import type { StoreSeoChange } from "../../types/store.types";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";
import { storefrontOrigin } from "../../utils/storefront-url";

/** Search Console shows a whole tag; the shop may paste that or only the code inside it */
export const verificationCode = (pasted: string): string =>
  /content\s*=\s*["']([^"']*)["']/i.exec(pasted)?.[1].trim() ?? pasted.trim();

/** Online Store → SEO & Google (PLAN 11). */
export default function OnlineStoreSeo() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const permissions = useAuthStore((s) => s.user?.permissions ?? []);
  const canEdit = permissions.includes(Permissions.online_store_seo);
  const query = useQuery({
    queryKey: [queryKeys.storeSeo],
    queryFn: storeApi.seo,
    staleTime: queryStaleTimeMap[queryKeys.storeSeo],
  });
  const [code, setCode] = useState("");
  const data = query.data;
  useEffect(() => {
    setCode(data?.search_console_token ?? "");
  }, [data?.search_console_token]);

  const save = useMutation({
    mutationFn: (change: StoreSeoChange) => storeApi.updateSeo(change),
    onSuccess: (saved) => {
      queryClient.setQueryData([queryKeys.storeSeo], saved);
      messageApi?.success("Saved.");
    },
    onError: (error) =>
      messageApi?.error(
        getErrorMessage(error, "The change could not be saved."),
      ),
  });

  const site = data?.site_host ? storefrontOrigin(data.site_host) : null;
  return (
    <>
      {setPageTitle("Online Store SEO & Google")}
      <PageTitle
        title="SEO & Google"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Online Store" },
          { title: "SEO & Google" },
        ]}
      />
      {query.isError ? (
        <Alert
          type="error"
          message={getErrorMessage(
            query.error,
            "The settings could not be loaded.",
          )}
        />
      ) : null}
      {!data && !query.isError ? <Spin aria-label="Loading settings" /> : null}
      {data ? (
        <Space direction="vertical" size="middle" style={{ width: "100%" }}>
          {data.store_status !== "LIVE" ? (
            <Alert
              type="info"
              showIcon
              message="Your website is not published, so Google cannot see it yet."
            />
          ) : null}
          <Card title="Search engines">
            <Space direction="vertical" size="middle">
              <div>
                <Switch
                  aria-label="Let Google find my website"
                  disabled={!canEdit}
                  loading={save.isPending}
                  checked={data.allow_search_engines}
                  onChange={(allow_search_engines) =>
                    save.mutate({ allow_search_engines })
                  }
                  style={{ marginRight: 8 }}
                />
                <strong>Let Google find my website</strong>
                <div className="text-gray-600">
                  {data.allow_search_engines
                    ? "Google and other search engines may show your shop in their results."
                    : "Search engines are asked not to show your shop. People with the address can still visit it."}
                </div>
              </div>
              <div>
                <Switch
                  aria-label="Tell Google my shop's address and phone"
                  disabled={!canEdit}
                  loading={save.isPending}
                  checked={data.local_business_markup}
                  onChange={(local_business_markup) =>
                    save.mutate({ local_business_markup })
                  }
                  style={{ marginRight: 8 }}
                />
                <strong>Tell Google my shop&apos;s address and phone</strong>
                <div className="text-gray-600">
                  Uses the address and phone number of your company profile, so
                  search results can show you as a local business. Leave it off
                  if you do not want them public.
                </div>
              </div>
            </Space>
          </Card>
          <Card title="Google Search Console">
            <p className="mt-0!">
              In Search Console, add your website, choose the HTML tag method
              and paste the tag (or only its code) here. Save, then press Verify
              in Search Console.
            </p>
            <Space.Compact style={{ width: "100%", maxWidth: 560 }}>
              <Input
                aria-label="Search Console verification code"
                placeholder='<meta name="google-site-verification" content="…">'
                disabled={!canEdit}
                maxLength={300}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              <Button
                type="primary"
                disabled={
                  !canEdit ||
                  verificationCode(code) === (data.search_console_token ?? "")
                }
                loading={save.isPending}
                onClick={() =>
                  save.mutate({
                    search_console_token: verificationCode(code) || null,
                  })
                }
              >
                Save code
              </Button>
            </Space.Compact>
          </Card>
          <Card title="What search results show">
            <p className="mt-0!">
              The search title, description and sharing picture are part of your
              website&apos;s pages.{" "}
              <Link to="/online-store/storefront?tab=seo">
                Edit the search settings
              </Link>
              . Each product has its own title and description on its page.
            </p>
            {site ? (
              <p className="m-0! break-all">
                Your site map, which you can give to Search Console:{" "}
                <Typography.Text copyable code>
                  {`${site}/sitemap.xml`}
                </Typography.Text>
              </p>
            ) : null}
          </Card>
        </Space>
      ) : null}
    </>
  );
}

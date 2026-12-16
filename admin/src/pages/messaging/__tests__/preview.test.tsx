import { screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, fail, ok } from "../../../test/msw/api";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import Page from "../index";
import PreviewTab from "../PreviewTab";

const summary = (over = {}) => ({
  id: "2",
  channel: "EMAIL",
  created_at: "2026-12-15T10:00:00.000Z",
  recipient: "owner@example.test",
  subject: "Your PosBuzz sign-in code",
  preview: "Use this code to finish signing in. 12345",
  from_address: "PosBuzz <store@posbuzz.com>",
  kind: "code-login",
  purpose: null,
  consumer_id: 7,
  consumer_name: "Rina Fashion",
  sms_segments: null,
  sms_encoding: null,
  length: null,
  charged_poisha: null,
  ...over,
});
const smsRow = summary({
  id: "3",
  channel: "SMS",
  recipient: "8801712345678",
  subject: null,
  preview: "Eid offer: 20% off today",
  from_address: "PosBuzz",
  kind: "T",
  purpose: "invoice",
  sms_segments: 1,
  sms_encoding: "GSM-7",
  length: 24,
  charged_poisha: 46,
});
const list = (items: unknown[], over = {}) => ({
  enabled: true,
  sms_provider: "capture",
  email_provider: "capture",
  retention_days: 30,
  items,
  total: items.length,
  page: 1,
  limit: 25,
  ...over,
});
const last = (urls: URL[]) => urls[urls.length - 1];
/** Answers the list and remembers the query of every call */
function serve(body: unknown | ((url: URL) => unknown)) {
  const urls: URL[] = [];
  server.use(
    http.get(`${API}${endpoints.messagingCaptured}`, ({ request }) => {
      const url = new URL(request.url);
      urls.push(url);
      return ok((typeof body === "function" ? body(url) : body) as never);
    }),
  );
  return urls;
}
const detail = (over = {}) => ({
  ...summary(),
  body_text: "Use this code to finish signing in.\n12345",
  body_html: "<p>Use this code: <b>12345</b></p>",
  reply_to: "shop@example.test",
  stream: "transactional",
  headers: { "List-Unsubscribe": "<https://x.test/u>" },
  ...over,
});

describe("Admin Message preview (D-140)", () => {
  it("[AD-CAP-001] lists the kept messages with channel, address, shop, what the message is and what the shop was charged", async () => {
    const urls = serve(list([smsRow, summary()]));
    renderWithProviders(<PreviewTab />);
    expect(await screen.findByText("8801712345678")).toBeInTheDocument();
    expect(screen.getByText("Nothing here was sent")).toBeInTheDocument();
    const rows = screen.getAllByRole("row");
    const sms = within(rows[1]);
    expect(sms.getByText("SMS")).toBeInTheDocument();
    expect(sms.getByText("invoice")).toBeInTheDocument();
    expect(sms.getByText("৳0.46")).toBeInTheDocument();
    expect(sms.getByText("Rina Fashion")).toBeInTheDocument();
    expect(sms.getByText("Eid offer: 20% off today")).toBeInTheDocument();
    const mail = within(rows[2]);
    expect(mail.getByText("Email")).toBeInTheDocument();
    expect(mail.getByText("owner@example.test")).toBeInTheDocument();
    expect(mail.getByText("code-login")).toBeInTheDocument();
    expect(mail.getByText(/Your PosBuzz sign-in code/)).toBeInTheDocument();
    expect(urls[0].searchParams.get("page")).toBe("1");
    expect(urls[0].searchParams.get("limit")).toBe("25");
    expect(urls[0].searchParams.has("channel")).toBe(false);
    expect(urls[0].searchParams.has("q")).toBe(false);
  });

  it("[AD-CAP-002] the channel buttons and the search word narrow the list and go back to the first page", async () => {
    const urls = serve(list([smsRow], { total: 60 }));
    const { user } = renderWithProviders(<PreviewTab />);
    await screen.findByText("8801712345678");
    await user.click(screen.getByRole("listitem", { name: "2" }));
    await waitFor(() => expect(last(urls)?.searchParams.get("page")).toBe("2"));
    await user.click(
      screen.getByText("SMS", { selector: ".ant-segmented-item-label" }),
    );
    await waitFor(() => {
      expect(last(urls)?.searchParams.get("channel")).toBe("SMS");
      expect(last(urls)?.searchParams.get("page")).toBe("1");
    });
    await user.type(
      screen.getByRole("searchbox", { name: "Search messages" }),
      "12345{Enter}",
    );
    await waitFor(() =>
      expect(last(urls)?.searchParams.get("q")).toBe("12345"),
    );
    await user.click(
      screen.getByText("Email", { selector: ".ant-segmented-item-label" }),
    );
    await waitFor(() => {
      expect(last(urls)?.searchParams.get("channel")).toBe("EMAIL");
      expect(last(urls)?.searchParams.get("q")).toBe("12345");
    });
    await user.click(
      screen.getByText("All", { selector: ".ant-segmented-item-label" }),
    );
    await waitFor(() =>
      expect(last(urls)?.searchParams.has("channel")).toBe(false),
    );
  });

  it("[AD-CAP-003] opening an email shows it in a sandboxed frame (no scripts), the plain text, who and what, and the extra headers", async () => {
    serve(list([summary()]));
    server.use(
      http.get(`${API}${endpoints.messagingCapturedOne("2")}`, () =>
        ok(detail() as never),
      ),
    );
    const { user } = renderWithProviders(<PreviewTab />);
    await user.click(
      await screen.findByRole("button", { name: "Open message 2" }),
    );
    const frame = (await screen.findByTitle(
      "Email preview",
    )) as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("srcdoc")).toBe(
      "<p>Use this code: <b>12345</b></p>",
    );
    expect(screen.getByTestId("captured-text").textContent).toBe(
      "Use this code to finish signing in.\n12345",
    );
    expect(screen.getByText("shop@example.test")).toBeInTheDocument();
    expect(
      screen.getByText("Your PosBuzz sign-in code", { selector: "td, td *" }),
    ).toBeInTheDocument();
    expect(screen.getByText("code-login (transactional)")).toBeInTheDocument();
    expect(screen.getByText("Rina Fashion (#7)")).toBeInTheDocument();
    await user.click(screen.getByText("Extra headers"));
    expect(await screen.findByText("List-Unsubscribe")).toBeInTheDocument();
    expect(screen.getByText("<https://x.test/u>")).toBeInTheDocument();
  });

  it("[AD-CAP-004] opening an SMS shows its text, characters, parts, encoding, sender ID and what the shop paid", async () => {
    serve(list([smsRow]));
    server.use(
      http.get(`${API}${endpoints.messagingCapturedOne("3")}`, () =>
        ok({
          ...smsRow,
          body_text: "Eid offer: 20% off today",
          body_html: null,
          reply_to: null,
          stream: null,
          headers: null,
        } as never),
      ),
    );
    const { user } = renderWithProviders(<PreviewTab />);
    await user.click(
      await screen.findByRole("button", { name: "Open message 3" }),
    );
    expect(
      await screen.findByText("24 characters, 1 part (GSM-7)"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("captured-text").textContent).toBe(
      "Eid offer: 20% off today",
    );
    expect(screen.getByText("Sender ID")).toBeInTheDocument();
    expect(screen.getByText("Transactional (invoice)")).toBeInTheDocument();
    expect(screen.getAllByText("৳0.46").length).toBeGreaterThan(0);
    expect(screen.queryByTitle("Email preview")).not.toBeInTheDocument();
    expect(screen.queryByText("Extra headers")).not.toBeInTheDocument();
  });

  it("[AD-CAP-005] a Bangla promotional SMS says how many parts it takes", async () => {
    const bangla = {
      ...smsRow,
      kind: "P",
      purpose: null,
      sms_encoding: "UCS-2",
      sms_segments: 3,
      length: 150,
      charged_poisha: null,
    };
    serve(list([bangla]));
    server.use(
      http.get(`${API}${endpoints.messagingCapturedOne("3")}`, () =>
        ok({
          ...bangla,
          body_text: "ঈদ অফার",
          body_html: null,
          reply_to: null,
          stream: null,
          headers: null,
        } as never),
      ),
    );
    const { user } = renderWithProviders(<PreviewTab />);
    await user.click(
      await screen.findByRole("button", { name: "Open message 3" }),
    );
    expect(
      await screen.findByText("150 characters, 3 parts (UCS-2)"),
    ).toBeInTheDocument();
    expect(screen.getByText("Promotional")).toBeInTheDocument();
    expect(screen.getByTestId("captured-text").textContent).toBe("ঈদ অফার");
  });

  it("[AD-CAP-006] with capture off (a real server) the page says so and shows no table", async () => {
    serve(
      list([], {
        enabled: false,
        sms_provider: "mimsms",
        email_provider: "resend",
      }),
    );
    renderWithProviders(<PreviewTab />);
    expect(await screen.findByText("Capture is off")).toBeInTheDocument();
    expect(screen.getByText(/does not capture messages/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByText("Nothing here was sent")).not.toBeInTheDocument();
  });

  it("[AD-CAP-007] an empty list says nothing has been captured yet; a failed load and a failed open show the problem", async () => {
    serve(list([]));
    const first = renderWithProviders(<PreviewTab />);
    expect(
      await screen.findByText("No message has been captured yet"),
    ).toBeInTheDocument();
    first.unmount();

    server.use(
      http.get(`${API}${endpoints.messagingCaptured}`, () => fail(500, "boom")),
    );
    const second = renderWithProviders(<PreviewTab />);
    expect(
      await screen.findByText("The messages could not be loaded."),
    ).toBeInTheDocument();
    second.unmount();

    serve(list([summary()]));
    server.use(
      http.get(`${API}${endpoints.messagingCapturedOne("2")}`, () =>
        fail(404, "That message is not there any more."),
      ),
    );
    const third = renderWithProviders(<PreviewTab />);
    await third.user.click(
      await screen.findByRole("button", { name: "Open message 2" }),
    );
    expect(
      await screen.findByText("That message could not be opened."),
    ).toBeInTheDocument();
  });

  it("[AD-CAP-008] the Messaging page has a Message preview tab", async () => {
    serve(list([smsRow]));
    const { user } = renderWithProviders(<Page />);
    await user.click(screen.getByRole("tab", { name: "Message preview" }));
    expect(await screen.findByText("8801712345678")).toBeInTheDocument();
  });
});

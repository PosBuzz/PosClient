import { screen, waitFor } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { endpoints } from "../../../api/endpoints";
import { API, ok } from "../../../test/msw/api";
import { captureRequests } from "../../../test/msw/capture";
import { server } from "../../../test/msw/server";
import { renderWithProviders } from "../../../test/render";
import OrderMessagesCard from "../OrderMessagesCard";

const sample = (text: string, perMessage = 40) => ({
  text,
  segments: 1,
  encoding: "GSM-7",
  unit_poisha: perMessage,
  per_message_poisha: perMessage,
});
const settings = (over = {}) => ({
  cod_sms: false,
  cod_email: false,
  paid_sms: false,
  paid_email: false,
  sms_available: true,
  email_available: true,
  samples: {
    cod_sms: sample(
      "Shop: order ON-1042 received. 2 x Red shirt. Total Tk 1,850.00.",
    ),
    paid_sms: sample("Shop: Tk 1,850.00 received for order ON-1042."),
  },
  ...over,
});
const serve = (body: object) =>
  server.use(
    http.get(`${API}${endpoints.storeOrderMessages}`, () => ok(body as never)),
  );
const BOTH = [
  "online_store.view",
  "online_store.messages.sms",
  "online_store.messages.email",
];

describe("Order messages card (D-111)", () => {
  it("[CO-OMSG-001] shows the four switches off and what an example SMS says and costs", async () => {
    serve(settings());
    renderWithProviders(<OrderMessagesCard />, { permissions: BOTH });
    for (const name of [
      "Cash on delivery order placed: SMS",
      "Cash on delivery order placed: email",
      "Online payment received: SMS",
      "Online payment received: email",
    ]) {
      expect(await screen.findByRole("switch", { name })).not.toBeChecked();
    }
    expect(screen.getByText(/order ON-1042 received/)).toBeInTheDocument();
    expect(
      screen.getAllByText(/1 part \(GSM-7\), costs ৳0\.40 for each message/),
    ).toHaveLength(2);
    expect(screen.getByText(/not repeated here/)).toBeInTheDocument();
  });

  it("[CO-OMSG-002] a switch is turned on with its permission, and only that switch is sent", async () => {
    serve(settings());
    const saved = captureRequests(
      "patch",
      endpoints.storeOrderMessages,
      settings({ cod_sms: true }),
    );
    const { user } = renderWithProviders(<OrderMessagesCard />, {
      permissions: BOTH,
    });
    await user.click(
      await screen.findByRole("switch", {
        name: "Cash on delivery order placed: SMS",
      }),
    );
    await waitFor(() => expect(saved.calls).toHaveLength(1));
    expect(saved.calls[0].body).toEqual({ cod_sms: true });
    expect(
      await screen.findByText("Order messages saved."),
    ).toBeInTheDocument();
  });

  it("[CO-OMSG-003] without the SMS permission the SMS switches are disabled and say why; the email ones still work with theirs", async () => {
    serve(settings());
    renderWithProviders(<OrderMessagesCard />, {
      permissions: ["online_store.view", "online_store.messages.email"],
    });
    const sms = await screen.findByRole("switch", {
      name: "Cash on delivery order placed: SMS",
    });
    expect(sms).toBeDisabled();
    expect(
      screen.getAllByText(/You need the Order SMS switches permission/),
    ).toHaveLength(2);
    expect(
      screen.getByRole("switch", {
        name: "Cash on delivery order placed: email",
      }),
    ).toBeEnabled();
    expect(
      screen.queryByText(/You need the Order email switches permission/),
    ).toBeNull();
  });

  it("[CO-OMSG-004] a viewer sees every switch but can change none", async () => {
    serve(settings({ cod_email: true }));
    renderWithProviders(<OrderMessagesCard />, {
      permissions: ["online_store.view"],
    });
    const email = await screen.findByRole("switch", {
      name: "Cash on delivery order placed: email",
    });
    expect(email).toBeChecked();
    for (const control of screen.getAllByRole("switch"))
      {expect(control).toBeDisabled();}
  });

  it("[CO-OMSG-005] a plan without SMS cannot turn an SMS switch on, but one already on can be turned off", async () => {
    serve(settings({ sms_available: false, paid_sms: true }));
    renderWithProviders(<OrderMessagesCard />, { permissions: BOTH });
    const cod = await screen.findByRole("switch", {
      name: "Cash on delivery order placed: SMS",
    });
    expect(cod).toBeDisabled();
    expect(screen.getAllByText("Your plan does not include SMS.")).toHaveLength(
      2,
    );
    expect(
      screen.getByRole("switch", { name: "Online payment received: SMS" }),
    ).toBeEnabled();
  });
});

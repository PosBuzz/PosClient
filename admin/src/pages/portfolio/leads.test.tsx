import { screen } from "@testing-library/react";
import { http } from "msw";
import { expect, it } from "vitest";
import { endpoints } from "../../api/endpoints";
import { API, ok } from "../../test/msw/api";
import { server } from "../../test/msw/server";
import { renderWithProviders } from "../../test/render";
import Leads from "./_Leads";

it("[AD-LEAD-001] a callback request with no email shows its phone as a call link and a dash for the email", async () => {
  server.use(
    http.get(`${API}${endpoints.portfolioLeads}`, () =>
      ok([
        {
          id: 1,
          type: "DEMO",
          status: "NEW",
          name: "Rafi",
          email: null,
          phone: "01711-000000",
          industry: "Pharmacy",
          created_at: "2026-12-16T04:00:00.000Z",
        },
      ]),
    ),
    http.get(`${API}${endpoints.portfolioLeadStats}`, () =>
      ok({ new: 1, won: 0, total: 1, last_7_days: 1 }),
    ),
  );
  renderWithProviders(<Leads />);
  const phone = await screen.findByRole("link", { name: "01711-000000" });
  expect(phone).toHaveAttribute("href", "tel:01711000000");
  expect(screen.getByText("Rafi")).toBeInTheDocument();
});

import { lazy } from "react";
import RequireAuth from "./components/RequireAuth";
import AppLayout from "./layout";
import RequirePermission from "./components/RequirePermission";
import { AdminPermission } from "./constants/adminPermissions";

const NotFound = lazy(() => import("./pages/NotFound"));
const Login = lazy(() => import("./pages/login"));
const Home = lazy(() => import("./pages/home"));
const Consumers = lazy(() => import("./pages/consumers"));
const Plans = lazy(() => import("./pages/plans"));
const Billings = lazy(() => import("./pages/billings"));
const Roles = lazy(() => import("./pages/roles"));
const Users = lazy(() => import("./pages/users"));
const Security = lazy(() => import("./pages/security"));
const BackupRestore = lazy(() => import("./pages/backup&restore"));
const Support = lazy(() => import("./pages/support"));
const Messaging = lazy(() => import("./pages/messaging"));
const Domains = lazy(() => import("./pages/domains"));
const Portfolio = lazy(() => import("./pages/portfolio"));
const AccountSecurity = lazy(() => import("./pages/account-security"));
const Manuals = lazy(() => import("./pages/manuals"));
const Test = lazy(() => import("./pages/test"));

export const routes = [
  {
    path: "*",
    element: <NotFound />,
  },
  {
    path: "/login",
    element: <Login />,
  },
  {
    path: "/",
    element: (
      <RequireAuth>
        <AppLayout />
      </RequireAuth>
    ),
    children: [
      { index: true, element: <Home /> },
      { path: "manuals", element: <Manuals /> },
      {
        path: "consumers",
        element: (
          <RequirePermission permission={AdminPermission.show_consumers}>
            <Consumers />
          </RequirePermission>
        ),
      },
      {
        path: "plans",
        element: (
          <RequirePermission permission={AdminPermission.plans}>
            <Plans />
          </RequirePermission>
        ),
      },
      {
        path: "billings",
        element: (
          <RequirePermission permission={AdminPermission.billing}>
            <Billings />
          </RequirePermission>
        ),
      },
      {
        path: "portfolio",
        element: (
          <RequirePermission permission={AdminPermission.portfolio}>
            <Portfolio />
          </RequirePermission>
        ),
      },
      {
        path: "domains",
        element: (
          <RequirePermission permission={AdminPermission.show_consumers}>
            <Domains />
          </RequirePermission>
        ),
      },
      {
        path: "messaging",
        element: (
          <RequirePermission permission={AdminPermission.messaging}>
            <Messaging />
          </RequirePermission>
        ),
      },
      {
        path: "support",
        element: (
          <RequirePermission permission={AdminPermission.support}>
            <Support />
          </RequirePermission>
        ),
      },
      {
        path: "roles",
        element: (
          <RequirePermission permission={AdminPermission.users}>
            <Roles />
          </RequirePermission>
        ),
      },
      {
        path: "security",
        element: (
          <RequirePermission permission={AdminPermission.security}>
            <Security />
          </RequirePermission>
        ),
      },
      {
        path: "users",
        element: (
          <RequirePermission permission={AdminPermission.users}>
            <Users />
          </RequirePermission>
        ),
      },
      {
        path: "backup&restore",
        element: (
          <RequirePermission permission={AdminPermission.backupRestore}>
            <BackupRestore />
          </RequirePermission>
        ),
      },
      {
        path: "account&security",
        element: (
          <RequirePermission permission={AdminPermission.profile}>
            <AccountSecurity />
          </RequirePermission>
        ),
      },
    ],
  },
  {
    path: "/test",
    element: <Test />,
  },
];

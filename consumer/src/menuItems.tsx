import {
  CustomerServiceOutlined,
  DashboardOutlined,
  ProductOutlined,
  SettingOutlined,
  ShoppingCartOutlined,
  UserOutlined,
  FileTextOutlined,
  MessageOutlined,
  ShopOutlined,
} from "@ant-design/icons";
import React from "react";
import { MdOutlineInventory } from "react-icons/md";
import { TbCurrencyTaka } from "react-icons/tb";
import { Permissions } from "./constants/permissions";
import { PlanFeatures } from "./constants/planFeatures";

// Define menu items with required permissions
export interface MenuItem {
  key: string;
  icon?: React.ReactNode;
  label: React.ReactNode;
  children?: MenuItem[];
  permissions?: string[];
  /** Plan feature the shop must have (hidden otherwise, like a missing permission); several = any one is enough */
  feature?: string | string[];
}

export const MENU_ITEMS: MenuItem[] = [
  {
    key: "/",
    icon: <DashboardOutlined />,
    label: <span title="Dashboard">Dashboard</span>,
  },
  {
    label: <span title="Products">Products</span>,
    key: "/products-menu",
    icon: <ProductOutlined />,
    children: [
      {
        label: <span title="Add Product">Add Product</span>,
        key: "/products/add",
        permissions: [Permissions.add_product],
      },
      {
        label: <span title="All Products">View Products</span>,
        key: "/products",
        permissions: [Permissions.view_product],
      },
      {
        label: <span title="Variant Sales Stats">Sales Stats</span>,
        key: "/product-variant-sales-stats",
        permissions: [Permissions.business_insights],
      },
      {
        label: <span title="Product Audit">Product Audit</span>,
        key: "/product-audit",
        permissions: [Permissions.product_audit],
      },
      {
        label: <span title="Categories">Categories</span>,
        key: "/categories",
        permissions: [Permissions.edit_product, Permissions.add_product],
      },
      {
        label: <span title="Brands">Brands</span>,
        key: "/brands",
        permissions: [Permissions.edit_product, Permissions.add_product],
      },
      {
        label: <span title="Tags">Tags</span>,
        key: "/tags",
        permissions: [Permissions.edit_product, Permissions.add_product],
      },
      {
        label: <span title="Units">Units</span>,
        key: "/units",
        permissions: [Permissions.edit_product, Permissions.add_product],
      },
      {
        label: <span title="Barcode Printing">Barcode Printing</span>,
        key: "/barcode-printing",
        permissions: [Permissions.add_product],
      },
    ],
  },
  {
    label: <span title="Inventory">Inventory</span>,
    key: "/inventory",
    icon: <MdOutlineInventory />,
    children: [
      {
        label: <span title="Add Inventory">Add Inventory</span>,
        key: "/inventory/batches/add",
        permissions: [Permissions.inventory_batches],
      },
      {
        label: <span title="View Inventory">View Inventory</span>,
        key: "/inventory/batches",
        permissions: [Permissions.inventory_batches],
      },
      {
        label: <span title="Add Transfer">Add Transfer</span>,
        key: "/inventory/transfers/add",
        permissions: [Permissions.inventory_transfer],
      },
      {
        label: <span title="Inventory Transfer">Inventory Transfer</span>,
        key: "/inventory/transfers",
        permissions: [Permissions.inventory_transfer],
      },
      {
        label: <span title="Add Adjustment">Add Adjustment</span>,
        key: "/inventory/adjustments/add",
        permissions: [Permissions.inventory_adjustment],
      },
      {
        label: <span title="Inventory Adjustment">Inventory Adjustment</span>,
        key: "/inventory/adjustments",
        permissions: [Permissions.inventory_adjustment],
      },
      {
        label: <span title="Stock Overview">Stock Overview</span>,
        key: "/inventory/stock-by-variant",
        permissions: [Permissions.inventory_batches],
      },
      {
        label: <span title="Expiring Items">Expiring Items</span>,
        key: "/inventory/expiring",
        permissions: [Permissions.inventory_batches],
      },
      {
        label: <span title="Low Stock">Low Stock</span>,
        key: "/inventory/low-stock",
        permissions: [Permissions.inventory_batches],
      },
      {
        label: <span title="Vendors">Vendors</span>,
        key: "/vendors",
        permissions: [Permissions.vendors, Permissions.inventory_batches],
      },
      {
        label: <span title="Purchase Payments">Purchase Payments</span>,
        key: "/purchase-payments",
        permissions: [Permissions.inventory_batches],
      },
    ],
  },
  {
    label: <span title="Sales">Sales</span>,
    key: "/sales-menu",
    icon: <ShoppingCartOutlined />,
    children: [
      {
        label: <span title="New Sale">New Sale</span>,
        key: "/sales/new",
        permissions: [Permissions.sales],
      },
      {
        label: <span title="View Sales">View Sales</span>,
        key: "/sales",
        permissions: [Permissions.sales],
      },
      {
        label: <span title="New Quotation">New Quotation</span>,
        key: "/add-quotation",
        permissions: [Permissions.quotations],
      },
      {
        label: <span title="View Quotations">View Quotations</span>,
        key: "/quotations",
        permissions: [Permissions.quotations],
      },
      {
        label: <span title="Create Return">Create Return</span>,
        key: "/returns/new",
        permissions: [Permissions.sales],
      },
      {
        label: <span title="View Returns">View Returns</span>,
        key: "/returns",
        permissions: [Permissions.sales],
      },
      {
        label: <span title="Discount & Promotions">Disc. & Promo</span>,
        key: "/promotions",
        permissions: [Permissions.promotions_view],
      },
      {
        label: <span title="Due Payments">Due Payments</span>,
        key: "/partial-payments",
        permissions: [Permissions.sales],
      },
      {
        label: <span title="Online Orders">Online Orders</span>,
        key: "/online-orders",
        permissions: [Permissions.sales],
      },
      {
        label: <span title="Delivery Partners">Delivery Partners</span>,
        key: "/delivery-partners",
        permissions: [Permissions.sales],
      },
      {
        label: <span title="Pending Deliveries">Pending Deliveries</span>,
        key: "/pending-deliveries",
        permissions: [Permissions.sales],
      },
      {
        label: <span title="Daily Sales Target">Sales Target</span>,
        key: "/daily-target",
        permissions: [Permissions.business_insights],
      },

      {
        label: <span title="User Sales Stats">User Sales Stats</span>,
        key: "/user-sales-stats",
        permissions: [Permissions.business_insights],
      },
    ],
  },
  {
    label: <span title="Operational Costs">Operational Costs</span>,
    key: "/operational-costs",
    icon: <TbCurrencyTaka />,
    permissions: [Permissions.business_insights],
  },
  {
    label: (
      <span title="Daily and Monthly Business Report">Business Report</span>
    ),
    key: "/business-report",
    icon: <FileTextOutlined />,
    permissions: [Permissions.business_insights],
  },
  {
    label: <span title="Customers">Customers</span>,
    key: "/customers-menu",
    icon: <UserOutlined />,
    children: [
      {
        label: <span title="Customers">Customers</span>,
        key: "/customers",
        permissions: [Permissions.customers],
      },
      {
        label: <span title="Reward Points">Reward Points</span>,
        key: "/reward-points",
        permissions: [Permissions.customers],
      },
    ],
  },
  {
    label: <span title="Settings">Settings</span>,
    key: "/settings",
    icon: <SettingOutlined />,
    children: [
      {
        label: <span title="Company Profile">Company Profile</span>,
        key: "/profile",
        permissions: [Permissions.companyProfile],
      },
      {
        label: <span title="Branches">Branches</span>,
        key: "/branches",
        permissions: [Permissions.branches],
      },
      {
        label: <span title="Printer Settings">Printer Settings</span>,
        key: "/printer-settings",
        permissions: [Permissions.receipt_settings],
      },
      {
        label: <span title="Rewards">Rewards</span>,
        key: "/rewards-settings",
        permissions: [Permissions.sales],
      },
      {
        label: <span title="POS Layout">POS Layout</span>,
        key: "/pos-layout-settings",
        permissions: [Permissions.sales],
      },
      {
        label: <span title="Roles">Roles</span>,
        key: "/roles",
        permissions: [Permissions.users],
      },
      {
        label: <span title="Users">Users</span>,
        key: "/users",
        permissions: [Permissions.users],
      },
    ],
  },
  {
    label: <span title="Online Store">Online Store</span>,
    key: "/online-store-menu",
    icon: <ShopOutlined />,
    feature: PlanFeatures.onlineStore,
    children: [
      {
        label: <span title="Products on the website">Products</span>,
        key: "/online-store/products",
        permissions: [Permissions.online_store_view],
      },
      {
        label: <span title="Collections and tags">Collections</span>,
        key: "/online-store/collections",
        permissions: [Permissions.online_store_view],
      },
      {
        label: <span title="Storefront pages and look">Storefront</span>,
        key: "/online-store/storefront",
        permissions: [Permissions.online_store_view],
      },
      {
        label: <span title="Search engines and Google">SEO & Google</span>,
        key: "/online-store/seo",
        permissions: [Permissions.online_store_view],
      },
      {
        label: (
          <span title="Meta Pixel, Google Analytics and sales by campaign">
            Tracking & Attribution
          </span>
        ),
        key: "/online-store/tracking",
        permissions: [Permissions.online_store_marketing],
      },
      {
        label: <span title="Store settings">Settings</span>,
        key: "/online-store/settings",
        permissions: [Permissions.online_store_view],
      },
      {
        label: <span title="Payment methods and gateways">Payments</span>,
        key: "/online-store/payments",
        permissions: [Permissions.online_store_payments_view],
      },
    ],
  },
  {
    label: <span title="Messaging">Messaging</span>,
    key: "/messaging-menu",
    icon: <MessageOutlined />,
    feature: [PlanFeatures.messagingSms, PlanFeatures.messagingEmail],
    children: [
      {
        label: <span title="Credit and prices">Credit</span>,
        key: "/messaging",
        permissions: [Permissions.messaging_view],
        feature: PlanFeatures.messagingSms,
      },
      {
        label: <span title="Send SMS">Send SMS</span>,
        key: "/messaging/send",
        permissions: [Permissions.messaging_send],
        feature: PlanFeatures.messagingSms,
      },
      {
        label: <span title="Message log">Message log</span>,
        key: "/messaging/log",
        permissions: [Permissions.messaging_view],
        feature: PlanFeatures.messagingSms,
      },
      {
        label: <span title="Templates">Templates</span>,
        key: "/messaging/templates",
        permissions: [Permissions.messaging_view],
        feature: [PlanFeatures.messagingSms, PlanFeatures.messagingEmail],
      },
      {
        label: <span title="Campaigns">Campaigns</span>,
        key: "/messaging/campaigns",
        permissions: [Permissions.campaigns_view],
        feature: PlanFeatures.campaigns,
      },
      {
        label: <span title="Audiences">Audiences</span>,
        key: "/messaging/audiences",
        permissions: [Permissions.campaigns_view],
        feature: PlanFeatures.campaigns,
      },
      {
        label: <span title="Automations">Automations</span>,
        key: "/messaging/automations",
        permissions: [Permissions.campaigns_view],
        feature: PlanFeatures.campaigns,
      },
      {
        label: <span title="Promo codes">Promo codes</span>,
        key: "/messaging/promo-codes",
        permissions: [Permissions.campaigns_view],
        feature: PlanFeatures.campaigns,
      },
      {
        label: <span title="Campaign results">Campaign results</span>,
        key: "/messaging/campaign-results",
        permissions: [Permissions.campaigns_view],
        feature: PlanFeatures.campaigns,
      },
      {
        label: <span title="Sender IDs">Sender IDs</span>,
        key: "/messaging/sender-ids",
        permissions: [Permissions.messaging_view],
        feature: PlanFeatures.messagingSms,
      },
      {
        label: <span title="Messaging settings">Messaging settings</span>,
        key: "/messaging/settings",
        permissions: [Permissions.messaging_settings],
        feature: PlanFeatures.messagingSms,
      },
      {
        label: <span title="Digital invoice">Digital invoice</span>,
        key: "/messaging/invoice",
        permissions: [Permissions.messaging_settings],
        feature: [PlanFeatures.messagingSms, PlanFeatures.messagingEmail],
      },
    ],
  },
  {
    key: "/support",
    icon: <CustomerServiceOutlined />,
    label: <span title="Support">Support</span>,
    permissions: [Permissions.support],
  },
];

/**
 * A menu entry is shown when the user holds ANY of its permissions and, if it names a plan feature, the shop has that
 * feature (`features` undefined = not loaded yet, so feature-gated entries stay hidden); parents with no visible child
 * disappear.
 */
export const visibleMenuItems = (
  items: MenuItem[],
  permissions: string[] | undefined,
  features?: { hasFeature: (key: string) => boolean },
) => {
  const hasPermission = (required: string[] = []) =>
    !required.length || required.some((perm) => permissions?.includes(perm));
  const hasFeature = (required?: string | string[]) =>
    !required ||
    [required].flat().some((key) => features?.hasFeature(key) === true);
  return items
    .filter(
      (item) => hasFeature(item.feature) && hasPermission(item.permissions),
    )
    .map((item) => ({
      ...item,
      children: item.children
        ? item.children.filter(
            (child) =>
              hasFeature(child.feature) && hasPermission(child.permissions),
          )
        : undefined,
    }))
    .filter((item) => !item.children || item.children.length > 0);
};

export interface SiteConfig {
  name: string;
  title: string;
  description: string;
  url: string;
  author: string;
  contactEmail: string;
  phone: string;
  address?: string;
  keywords?: string[];
  ogImage?: string;
}

export const SITE_CONFIG: SiteConfig = {
  name: "PosBuzz",
  title: "PosBuzz: POS software for shops in Bangladesh",
  description:
    "Sell, track stock, and manage dues for any shop. Barcode billing, batches and expiry, returns, branches and online orders in one POS.",
  url: "https://posbuzz.com",
  author: "PosBuzz Technologies",
  contactEmail: "info@posbuzz.com",
  phone: "+880-1829-898981",
  address: "Dhaka, Bangladesh",
};

/** Opening hours shown next to every phone number. No callback time is promised. */
export const HOURS = "10am to 8pm";

/** "+880-1829-898981" -> "+8801829898981" for tel: links. */
export const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, "")}`;

export interface Pain {
  title: string;
  text: string;
}

export const PAINS: Pain[] = [
  { title: "Stock does not match the shelf", text: "Count once, then every sale, purchase and transfer keeps the number right." },
  { title: "Baki lost in notebooks", text: "Unpaid sales and supplier dues sit next to the customer or vendor, with every payment recorded." },
  { title: "Cash short at closing", text: "See what each payment method collected today, and what is still due." },
  { title: "Staff slow at the counter", text: "Scan or search, add payments, print the receipt. Each staff member sees only the screens you allow." },
];

export interface Step {
  title: string;
  text: string;
  image: string;
  alt: string;
}

export const STEPS: Step[] = [
  {
    title: "Add your products",
    text: "Products with sizes, colours or other variants, a barcode for each, and opening stock.",
    image: "/screens/expiring-list-d.png",
    alt: "Stock batches list with expiry dates in the PosBuzz shop app",
  },
  {
    title: "Sell at the counter",
    text: "Scan or search, split the payment across cash, card or mobile money, and print the receipt.",
    image: "/screens/pos-cart-d.png",
    alt: "PosBuzz point of sale screen with a cart of four products",
  },
  {
    title: "See how the day went",
    text: "Sales, returns, dues, low stock and expiring stock on one dashboard, also on your phone.",
    image: "/screens/dashboard-d.png",
    alt: "PosBuzz dashboard with today's sales, low stock and expiring items",
  },
];

export interface Feature {
  title: string;
  text: string;
}

export interface FeatureGroup {
  id: string;
  title: string;
  intro: string;
  items: Feature[];
}

export const FEATURE_GROUPS: FeatureGroup[] = [
  {
    id: "sell",
    title: "Sell",
    intro: "A fast counter screen, and the paperwork around a sale.",
    items: [
      { title: "Point of sale", text: "Search or scan a barcode, set quantities and discounts, take a split payment or leave part of it unpaid." },
      { title: "Payment methods", text: "Cash, card, cheque, bank transfer and mobile money (bKash, Nagad, Rocket), recorded per sale." },
      { title: "Receipts", text: "Thermal receipts through the PosBuzz print program, or A4, A5 and A6 PDF receipts." },
      { title: "Returns and exchanges", text: "Return goods against a sale and refund, or exchange, with a return receipt." },
      { title: "Quotations", text: "Make a quotation and turn it into a sale when the customer agrees." },
      { title: "Promotions", text: "Run a discount such as 10% off a product for a set period; it applies at the counter." },
    ],
  },
  {
    id: "stock",
    title: "Stock",
    intro: "Know what you have, where it is, and what needs attention.",
    items: [
      { title: "Variants", text: "One product with sizes, colours or other options, each with its own SKU, barcode and price." },
      { title: "Batches and expiry", text: "Stock comes in as batches with cost and an optional expiry date. Items expiring within 30 days are flagged." },
      { title: "Serial numbers and warranty", text: "Track serial numbers for a product and set its warranty in months." },
      { title: "Low stock alerts", text: "Set an alert quantity per product and see what is running low." },
      { title: "Transfers and adjustments", text: "Move stock between branches with a transfer slip, and record damage or corrections." },
      { title: "Barcode labels", text: "Print barcode labels from your browser, with price and shop name." },
    ],
  },
  {
    id: "money",
    title: "Money",
    intro: "Dues, suppliers and the end-of-day picture.",
    items: [
      { title: "Customer dues (baki)", text: "Sell on credit and collect the money later, with a record of each payment." },
      { title: "Vendors and purchase payments", text: "Record what you bought, what you paid, and what you still owe each supplier." },
      { title: "Reports", text: "Daily, monthly and till-date business reports, exportable as PDF." },
      { title: "Operational costs", text: "Log shop expenses so profit is not overstated." },
      { title: "VAT number on receipts", text: "Enter each branch's VAT registration number and it prints on that branch's receipts." },
    ],
  },
  {
    id: "grow",
    title: "Grow",
    intro: "Keep customers and reach new ones.",
    items: [
      { title: "Reward points", text: "Customers earn points and spend them as credit on a later sale." },
      { title: "Online store", text: "Put products on your own website and manage web orders next to counter sales (depends on your plan)." },
      { title: "Online orders and couriers", text: "Track orders from pending to delivered, and record what each courier collects and owes." },
      { title: "SMS and email campaigns", text: "Message your customers from the same system (depends on your plan)." },
      { title: "Sales targets", text: "Set daily targets and watch progress." },
    ],
  },
  {
    id: "control",
    title: "Control",
    intro: "Run more than one counter or branch without losing track.",
    items: [
      { title: "Branches", text: "Each branch has its own stock, address and VAT number, and the owner sees all of them." },
      { title: "Roles and permissions", text: "Owner, manager, cashier or your own roles. Each person sees only the screens you allow." },
      { title: "Works on a phone", text: "The app adjusts to phone and tablet screens, and can be installed from your browser. It needs an internet connection." },
      { title: "Product audit", text: "Check what the system says against what is on the shelf." },
    ],
  },
];

export interface ShopType {
  id: string;
  title: string;
  text: string;
  uses: string[];
}

/** No shop type is ranked above another: PosBuzz fits any store. Claims use documented features only. */
export const SHOP_TYPES: ShopType[] = [
  {
    id: "grocery",
    title: "Grocery and supershops",
    text: "Many items, fast checkout, products that expire.",
    uses: ["Barcode scan at the counter", "Batches with expiry warnings", "Low stock alerts", "Split payments and customer dues"],
  },
  {
    id: "pharmacy",
    title: "Pharmacies",
    text: "Stock that is bought in batches and expires.",
    uses: ["Batch numbers and expiry dates", "Expiring-soon list", "Vendor purchases and dues", "Receipts with your VAT number"],
  },
  {
    id: "apparel",
    title: "Apparel, footwear and boutiques",
    text: "One style in many sizes and colours.",
    uses: ["Variants with their own barcode and price", "Barcode labels", "Returns and exchanges", "Reward points for regulars"],
  },
  {
    id: "electronics",
    title: "Electronics and gadgets",
    text: "Higher-value items you must be able to trace.",
    uses: ["Serial numbers per unit", "Warranty in months", "Quotations turned into sales", "Stock by branch"],
  },
  {
    id: "restaurant",
    title: "Restaurants, cafes and food shops",
    text: "A touch-friendly counter screen.",
    uses: ["Restaurant layout on the POS screen", "Split payments", "Discounts and promotions", "Daily reports"],
  },
  {
    id: "other",
    title: "Any other store",
    text: "If you sell products over a counter, it fits.",
    uses: ["Products, categories and brands", "Staff roles", "Branches", "Online store and orders"],
  },
];

export interface Faq {
  question: string;
  answer: string;
}

export const FAQS: Faq[] = [
  {
    question: "What hardware do I need?",
    answer:
      "A computer, tablet or phone with a browser is enough to sell. For paper receipts you need a thermal printer connected to a Windows computer running the PosBuzz print program. Barcode labels print from your browser. Plain A4, A5 and A6 PDF receipts need no special printer.",
  },
  {
    question: "What happens if the internet goes down?",
    answer:
      "PosBuzz needs an internet connection to sell, so keep a mobile data backup at the counter. Your data is stored online, so nothing is lost when the connection drops.",
  },
  {
    question: "Is my shop data safe?",
    answer:
      "Each shop has its own account with its own address. You decide who can sign in and what each person can see through roles and permissions.",
  },
  {
    question: "Can I print my VAT number on receipts?",
    answer:
      "Yes. Enter the VAT registration number for each branch and it prints on that branch's receipts. PosBuzz prints the number you enter; it does not register you for VAT.",
  },
  {
    question: "Can I move from Excel or another system?",
    answer:
      "You add products and opening stock in the app. Call us and we will tell you the best way to bring your current list across.",
  },
  {
    question: "How do I train my staff?",
    answer:
      "Staff only see the screens their role allows, so a cashier starts with a short menu. There is a step-by-step manual for every screen, and you can call us if you get stuck.",
  },
];

export interface HardwareItem {
  title: string;
  text: string;
  note: string;
}

export const HARDWARE: HardwareItem[] = [
  {
    title: "Thermal receipt printer",
    text: "Receipts print on a thermal printer through a small Windows program called the PosBuzz print agent, which runs on the computer next to the printer.",
    note: "If the agent is not running, the sale is still saved. Start the agent and reprint from the sales list.",
  },
  {
    title: "Barcode scanner",
    text: "Click the product search box on the counter screen and scan, or type the code. Products and variants each have their own barcode.",
    note: "Ask us to confirm your scanner model before you buy.",
  },
  {
    title: "Barcode labels",
    text: "Print labels for products from your browser, choosing your printer and paper size.",
    note: "No separate label printer setup is needed in the print agent.",
  },
  {
    title: "PDF and A4 receipts",
    text: "Download or print A4, A5 and A6 receipts, delivery slips, chalan slips and money receipts from any printer.",
    note: "Good for wholesale and delivery orders.",
  },
  {
    title: "Computer, tablet or phone",
    text: "The counter screen works best on a tablet or computer. Reports and the dashboard work well on a phone.",
    note: "Any modern browser. An internet connection is required.",
  },
];

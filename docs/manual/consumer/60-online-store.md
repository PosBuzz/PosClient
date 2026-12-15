# Part 6 - Online Store

This part explains the **Online Store** group of the side menu. With it your shop gets its own website where customers see your products, put them in a cart, place an order and pay. The orders then arrive in **Sales > Online Orders**, next to the orders your staff enter by hand.

You only see **Online Store** in the menu if your shop's plan includes it. Each screen also needs a permission (see "Roles for the Online Store" at the end of this part). If something described here is missing for you, ask the shop owner.

Part 7 explains the messages and campaigns that can go with the store.

---

## Set up your online store

Do these steps in order the first time. Each step names the screen where you do it and the section that explains it.

1. **Check who can do what.** The store comes with three ready-made roles: **Store Manager**, **Store Editor** and **Order Handler**. Give your staff the one that fits (**Settings > Users**), or make your own role. See "Roles for the Online Store".
2. **Put stock on the website's branch.** The website sells only the stock of one branch, called **Online** unless you renamed it. Add stock to it with **Add Inventory** or **Inventory Transfer**. A product with no stock in that branch cannot be bought. See "Settings".
3. **Give each product a category.** A product needs a category before it can go on the website (**Products > Edit Product**).
4. **Choose your products.** Go to **Online Store > Products**, tick the products and press **Put on the website**. Open a product to add its pictures, description and website price. See "Products and publishing" and "Product pictures".
5. **Set up the look.** Go to **Online Store > Storefront**: name, logo, colours, home page sections, menu, About page, footer and chat links. Press **Save draft**, check it with **Preview**, then press **Publish**. See "Storefront".
6. **Set delivery and cash on delivery.** Go to **Online Store > Settings** and fill in the delivery fees. Press **Save settings**.
7. **Choose how customers pay.** Go to **Online Store > Payments**. Cash on delivery is switched on in Settings. For bKash or Nagad send money, enter your number and switch it on. For a payment gateway, enter its keys, press **Test connection**, then switch it on. See "Payments".
8. **Decide which messages customers get.** Go to **Online Store > Settings > Order messages**. All four switches start off. See "Order messages" in Part 7.
9. **Publish the website.** On **Online Store > Settings**, press **Publish website** under **Website status**. Until you do, visitors cannot see your shop.
10. **Place a test order.** Open your website, order one product with cash on delivery, then find it in **Sales > Online Orders** (it has a **Website** tag). Move it through its statuses and cancel it when you are done.
11. **Optional.** Set up **SEO & Google**, and connect the Meta Pixel and Google Analytics (**Tracking & Attribution**). Your website uses your free PosBuzz address (shown in **Online Store > Settings**; it looks like `yourshop.storefront.posbuzz.xyz`). If your plan includes it, you can connect your own web address in **Online Store > Settings > Domain** (see *SEO & Google, Domain and Tracking* below).

> **Good to know:** a gateway can be set to **Sandbox** (testing, no real money) or **Live**. Test with Sandbox first. Switch to Live only when you have your Live keys.

---

## Products and publishing

*Menu name: **Online Store > Products**. Page title: **Products on the website**. You need View Online Store to see it.*

### What it is

The list of your products with a note on which ones are on the website. Your real product list (**Products > View Products**) is not changed: putting a product on the website only adds website details to it.

### What you see

- If your plan limits the products on the website, a note such as *Your plan allows 100 products on the website; 12 are there now.*
- Three choices: **All**, **On the website** and **Not on the website yet**, each with its number.
- A search box. It finds a product by name, code or SKU.
- A table with **Product** (a link), **Category**, **Price**, **In online stock** and **Website** (a green **On the website** tag or a grey **Not on the website** tag).

### How to put products on the website

1. Tick one or more products in the table.
2. Press **Put on the website**. The message says how many products are on the website now.

To take products off, tick them and press **Hide from the website**. A hidden product keeps its website details and its web address, so putting it back later is quick. The two buttons only show for people with the **Publish** permission.

A product can go on the website only if it has a **category** and at least one variant. If not, the app names the products that stop it. Fix them in **Products > Edit Product** and try again. Your plan may also limit how many products can be on the website.

### One product on the website

Click a product's name. The page has these cards.

| Card | What you do there |
|---|---|
| **On the website** | A switch shows or hides this product. Below it you see the address once it is on the website. |
| **Page** | **Web address** (letters and numbers; if you change it, the old link keeps working), **Description for the website** (up to 5000 characters; if you leave it empty the product's own description is used), **Search title** (up to 70) and **Search description** (up to 200). Search engines show these. |
| **Pictures** | The pictures of the product. See "Product pictures". |
| **Prices** | One row per variant: **Regular price**, **Website price** and **In online stock**. Leave **Website price** empty to charge the regular price. A website price changes only the website. The counter and your reports still use the regular price. Only people with the **Publish** permission can change website prices. |
| **Size guide and related products** | Switch on **Let customers ask for their size by chat**, or **Show a size chart**. For the chart, type the column names on the first line and one row per line after it, with values separated by commas. **Goes well with** lets you choose up to 8 other products to show beside this one (type at least two letters to search). |

Press **Save changes**. The message **Saved.** appears. Changes to a product that is already on the website are live at once. There is no draft for products.

### Collections and tags

*Menu: **Online Store > Collections**.*

This screen decides which categories and tags the website shows. In each table you can switch **Shown on the website**, set the **Order**, change the **Web address** and choose a **Cover picture**.

- **Categories** are shown when they have at least one product on the website.
- **Tags** are hidden until you show them, because many shops use tags for their own notes.

---

## Product pictures

Good pictures sell. The website shows pictures in a tall frame with a 4:5 shape. A picture of another shape is cropped to fill that frame, so keep the product in the middle.

| | Recommendation |
|---|---|
| **Best size** | **1600 x 2000 pixels** (4:5). The upload box says "Best size: 1600 x 2000 px (4:5)". |
| **Shape** | 4:5, a little taller than wide. |
| **File size** | The website accepts up to **3 MB** a picture. You may pick a photo of up to 30 MB. A photo over 800 KB is made smaller in your browser before it is sent (longest side at most 2000 pixels, never enlarged). If it still cannot be made small enough, the app tells you the picture is too big. |
| **File type** | JPG, PNG or WEBP. |
| **How many** | Up to **10 pictures** a product. The first picture is the main picture. |

Use the **Up** and **Down** buttons to change the order and **Remove** to delete one. For each picture you can type a short description (for people who use a screen reader) and choose which variant it belongs to, for example the red shirt. **All variants** means it is shown for every variant.

**Zoom.** On the product page a customer with a mouse can move over the main picture to see a closer look. Clicking or tapping the picture opens it full screen. There they can pinch or double tap on a phone, use the **+** and **-** buttons, or swipe sideways to move between the product's pictures. This is why a large, sharp picture is worth the upload.


---

## Storefront

*Menu name: **Online Store > Storefront**. You need View Online Store to look and **Edit storefront** to change.*

### What it is

Where you design the website. Your changes are kept in a **draft**. Visitors do not see them until you press **Publish**.

### Buttons at the top

| Button | What it does |
|---|---|
| **Preview** | Saves your changes and gives you a link that shows your saved draft on the real website. Press **Open preview** to look. Anyone who has the link can see the draft until you press **Switch off this link** or make a new one. (Needs Edit storefront.) |
| **Save draft** | Saves your changes without showing them to visitors. |
| **Publish** | Shows the draft to visitors. Needs the **Publish** permission. |

A bar under the title tells you the state: *You have changes that are not saved.*, *The draft has changes that visitors cannot see yet. Publish to show them.* or *Visitors see this version.*

### Tabs

| Tab | What you set |
|---|---|
| **Home page** | The sections of the home page. Add a section from **Add a section**: **Big banner with a button**, **Products**, **Categories**, **Picture banner**, **Text** or **Picture and text**. Each section can be switched on or off, moved up or down, or removed. |
| **Header & menu** | The **Announcement bar** text (up to 200 characters), whether to **Show the search box**, and the **Menu** links (a name and a link such as `/products` or a full address). |
| **Look** | **Shop name**, **Tagline**, **logo**, **Main colour**, **Accent colour**, **Style** (Classic, Modern or Minimal) and **Font** (Clean, Elegant or Bangla friendly). |
| **About** | The title and text of your About page. |
| **Footer** | Footer text and footer links. |
| **Chat** | Your **WhatsApp number** and **Messenger page name**, so visitors can message you. |
| **Search settings** | The title, description and sharing picture search engines use for the whole site. Changing them needs the **Edit SEO & Google** permission. |
| **Versions** | The last published versions. Press **Restore into draft** on an older one to copy it back into the draft. It goes live only when you press **Publish**. |

### SEO & Google, Domain and Tracking

- **Online Store > SEO & Google.** Choose whether search engines may show your shop (**Let Google find my website**), whether to share your shop's address and phone with Google, paste the Google Search Console verification code, and copy your site map. Anyone with View Online Store can read it. **Edit SEO & Google** is needed to change it.
- **Online Store > Settings > Domain.** Your free address (for example `yourshop.storefront.posbuzz.xyz`) always works and stays yours. If your plan includes **Custom domains** (the Enterprise plan does), the **Domain** tab lets you connect a web address you own, such as `www.myshop.com`. Without the feature you do not see the tab. Your plan limits how many own addresses you can have. The steps are below.

#### Connect your own web address

You need a domain you have already bought. We suggest `www.myshop.com`: most registrars cannot point a bare domain such as `myshop.com` to us, so forward the bare domain to the `www` one where you bought it (if your DNS is on Cloudflare the bare domain works too).

1. Open **Online Store > Settings > Domain**, type your address in **Your website address** and press **Connect**. You see *Address added. Now add the DNS records shown below.*
2. The card for your address shows its state, **Waiting for DNS**, and **all the records to add**, together. They are, in this order:
   - a **CNAME** record that sends visitors to your PosBuzz website (name: your address, value: the target shown);
   - a **TXT** record that shows the domain is yours (name starting `_cf-custom-hostname`);
   - two **TXT** records, both named `_acme-challenge…`, that let PosBuzz make the security (https) certificate for your address. Add both.
3. Sign in where you bought the domain (your registrar), open its DNS settings and add every record **exactly as shown**. In the Host or Name box some registrars want only the part before your domain. **If your domain uses Cloudflare for its DNS, set the CNAME record to "DNS only" (the grey cloud, not the orange one).**
4. Save, then come back. The page checks by itself, or press **Check now**. It can take a few minutes, and up to a day at some registrars.
5. The state changes to **Checking** ("Your address is connected. Add any record below you have not added yet, including the certificate record…"). Keep every record in place: the list does not shrink while you wait. The security certificate is usually ready about five minutes after the certificate records are found.
6. When the state is **Live**, your website answers at your address. It becomes your **Main address**, and your free address sends visitors to it.

| State | What it means |
|---|---|
| **Waiting for DNS** | We cannot see your records yet. Add the records shown at your registrar. |
| **Checking** | Your address is connected. Add any record you have not added yet, including the certificate records. The site goes live a few minutes after we find them all. |
| **Live** | The address works. |
| **Needs attention** | The address is not working. The card says why (for example the certificate could not be made in time). Remove the address and add it again. |

Other buttons on the card: **Make main address** (only for a Live address; choose which address your visitors are sent to, your free address can be main again), **Check now**, and **Remove** (the address stops answering and visitors use your free address; you can delete the DNS records afterwards). PosBuzz staff can also switch an address off; you then see *This address was switched off by PosBuzz. Please contact support.*

> **Good to know:** a name that belongs to PosBuzz (ending `posbuzz.com`, `posbuzz.xyz` or `posbuzz.cloud`) cannot be connected: you see *This address belongs to PosBuzz. Type the website address you own.* Names of shared hosting services cannot be connected either.

- **Online Store > Tracking & Attribution.** Needs the **Marketing & Ads** permission. **Sales by campaign** shows what your advertising brought in. **Connect Pixel & GA4** connects the Meta Pixel and Google Analytics. Visitors are asked first; nothing loads and no purchase is reported unless the visitor presses **Accept** on your website.

#### Connect Pixel & GA4 (the Tracking fields)

Open **Online Store > Tracking & Attribution** and choose the **Connect Pixel & GA4** tab. To see the tab you need **Marketing & Ads**. To change anything you need **Marketing & Ads** and **Gateway keys** (the **Connect** tab says so if you lack it, and the fields stay greyed out). Each of the two services has its own card with an **On / Off** switch at the top right.

**Meta (Facebook) Pixel**

| Field | What it is | Where to find it | If you leave it blank |
|---|---|---|---|
| **Pixel ID** | The number that tells Meta which pixel is yours. Digits only, 5 to 20 of them. | Meta **Events Manager**, in the details of your pixel (data source). | Nothing is sent to Meta. You cannot turn Meta **On** without it (the app says *Enter your Pixel ID before turning Meta on.*). Saving with the box empty clears the ID and switches Meta **Off**. |
| **Conversions API access token (optional)** | A long key that lets PosBuzz's server report each purchase to Meta as well, so a purchase is counted even when the visitor's browser blocks the Pixel. | Meta **Events Manager**, in the pixel's **Settings**, under **Conversions API**, where you generate an access token. | Purchases are reported only from the visitor's browser. The saved token is never shown again; leaving the box empty keeps the saved one, and **Remove token** (after you confirm) deletes it. If you change the Pixel ID, the old token is dropped, so paste a new one. |
| **Test event code (optional)** | A code from Meta that makes the server's events show in Events Manager's **Test events** tab. | Meta **Events Manager > Test events**. | Events are sent as normal events. Use it only while testing and remove it afterwards. |

Press **Save Meta settings** to save these three. If the server cannot store tokens yet you see *Access tokens cannot be saved on this server yet. Please contact PosBuzz support.*

**Google Analytics (GA4)**

| Field | What it is | Where to find it | If you leave it blank |
|---|---|---|---|
| **Measurement ID** | Identifies your Google Analytics 4 data stream. It starts with **G-** followed by capital letters and numbers, for example `G-ABC1234567`. | Google Analytics > **Admin > Data streams**, then your website stream. | Nothing is sent to Google. You cannot turn Google Analytics **On** without it (*Enter your Measurement ID before turning Google Analytics on.*). Saving with the box empty clears the ID and switches it **Off**. A wrong format is refused with *The Measurement ID looks like G-ABC1234567*. |

Press **Save Google settings** to save it.

**The On / Off switch.** Turning a card **On** also saves the ID typed in its box. While a card is **Off**, your website does not load that service at all, even if an ID is saved.

**What visitors and your website do.** Visitors are asked first. The Pixel and Google Analytics load, and anything is reported, only for visitors who press **Accept** on your website; nothing is tracked in your preview. For an accepted visitor the website reports page views, viewing a product, adding to the cart, starting checkout and the purchase, once per order. A purchase sent from the server is skipped if the order was cancelled before it was sent or is older than 7 days, and the **Purchases sent from our server** table at the bottom of the tab lists the recent ones with their status (**Waiting for payment**, **Sending**, **Sent**, **Not sent** with a note, or **Failed**). It stays empty until an accepted visitor orders and a token is saved.


---

## Settings

*Menu name: **Online Store > Settings**. The **Store** tab is described here.*

**Website status.** A tag shows **Not published** (visitors cannot see the shop), **Live** or **Closed** (your plan no longer includes the Online Store), with your address. Press **Publish website** to open the shop to visitors, or **Take website offline** to close it again (it asks you to confirm).

**Delivery, payment and stock.** Needs **Store settings** to change.

| Field | Notes |
|---|---|
| Delivery inside Dhaka (taka) | The delivery fee. Both fees are required. |
| Delivery outside Dhaka (taka) | The delivery fee. |
| Free delivery over (taka, empty for never) | The order total from which delivery is free. |
| Free delivery applies to | **All orders** or **Inside Dhaka only**. |
| Show "Only N left" at or below | The website shows how many are left only when the stock is this low or lower. Default 5. |
| Release held stock of unconfirmed web orders after (hours) | From 1 to 720. The default is 48. See "Web orders". |
| Cash on delivery | A switch. |
| Text shown with cash on delivery | Up to 500 characters shown to the customer. |
| Name of the Online branch | The branch that holds the website's stock. |

Press **Save settings**.

**Order messages.** Four switches for automatic order messages. See Part 7.

**Sell from another branch.** The website sells the stock of the Online branch. If your online stock is kept in another branch, choose it and press **Use this branch**. Orders from the website then use that branch's stock.

---

## Web orders

### Where they appear

Orders placed on the website appear in **Sales > Online Orders** (Part 5) with a **Website** tag, together with the online orders your staff typed in. Their numbers start with **W-**, for example W-1001.

Seeing and managing web orders are separate permissions:

- **View web orders** lets a person see the website's orders in the list and in the figures. Without it a person sees only the online orders staff entered by hand.
- **Manage web orders** lets a person change the status of a website order, verify a send-money payment, ask the gateway again about a payment (**Check again**) and block phone numbers.
- Both also need **Sales**, because the Online Orders screen is part of Sales.

### What happens to an order

1. A customer places an order. It is **Pending**. The stock is **held** for it, so nobody else can buy those items. The order shows **Stock held**.
2. If you do not confirm it within the hours set in **Online Store > Settings** (48 by default), the hold is released and the order shows **Hold expired**. When you confirm it later, the stock is held again, or the app tells you the stock is no longer there.
3. When you move the order to **Confirmed** it starts to count as a sale in your reports. Your Digital invoice message, if you use it, is sent at this point.
4. **Out for delivery** and **Delivered** take the stock out. **Cancelled** and **Returned** release or put the stock back.

You change the status with **Edit Order** on the order. Statuses may follow each other in any order. The stock follows the status you choose.

### Payment on a web order

Press **Payment** on a web order to open its payment window. It shows what the customer chose, the payment status, any transaction ID the customer gave, and how much is still owed. If the order was paid through a gateway you also see each try the customer made. You need **View online payments** to open it.

### Blocking a phone number

If someone keeps placing false orders, press **Block number** on one of their web orders and confirm. The website then refuses their orders with a neutral message. **Blocked numbers** at the top of the page lists them. You can **Unblock** a number there. People with View web orders can read the list; Manage web orders is needed to add or remove.

### Cancelling a web order that has been paid

If you set a web order to **Cancelled** and money was already received on it, the app shows **Money was received on this order** with the amount. It does not choose for you. You must choose:

- **Refund ... to the online gateway.** The money goes back through the gateway that took it. You need the **Refund online payments** permission, and the gateway must be one that can refund. If it cannot, the app says so and you refund it in the gateway's own panel, then cancel without a refund.
- **Cancel without a refund (this choice is recorded).**

Money received another way, such as bKash or Nagad send money, cannot be sent back by the gateway. The app reminds you to hand it back yourself. Points the customer spent on the order are given back automatically.

After a refund or after points are returned, the cancelled order cannot be moved to another status. Make a new order instead. If the gateway is down when you refund, the order is still cancelled and the refund shows as failed. Open **Payment** and press **Try again** later.

> **Good to know: how a refunded cancelled order appears in your reports.** A cancelled order is taken off your **Net Sale** once (on the Dashboard, End of Day, the Business Report and the sales summaries), so it does not count as a sale. The money it took stays on the day it was received. The refund comes off **money collected** on the day the gateway **confirmed** it, never off Net Sale a second time.
>
> - **Dashboard:** under **Today's Sale Amount**, **Collected (after refunds)** is already lower by the refund, and the line "Cancelled-order refunds" says by how much. Cash or digital money paid back on a return (the line "Returns refunds paid back") lowers it too, so it matches **Net Money Collected** on End of Day. The **Payment Breakdown** card keeps the amounts received and adds a line "Refunded to the gateway on cancelled web orders". Only an order that had counted as a sale lowers **Collected**: one that was cancelled before it was Confirmed never was in it.
> - **Business Report (End of Day) and its PDF:** a blue notice shows the refunds confirmed in the period and the **net money collected**; the PDF lists them under **Returns, Refunds & Due Cancelled**.
> - **A refund the gateway has not confirmed yet** (it shows as pending in the order's **Payment** window) is not subtracted. It appears as a separate "pending" note on the day it was asked for. When the gateway confirms it, it moves into that day's refunds.
> - **A refund that failed, or never started,** changes no figure. Refund it again from **Payment**, or in the gateway's panel.
> - **Returns are separate.** A refund made through **Returns** is in **Refund Method Breakdown** and **Cash Refunds** as before, and is not counted again here.
> - Money you hand back yourself and then cancel with **Cancel without a refund** is not recorded as a refund, so the reports still show it as collected.

---

## Payments

*Menu name: **Online Store > Payments**. You need **View online payments** to open it.*

### Ways customers can pay

| Way | How it works |
|---|---|
| **Cash on delivery** | Switched on in **Online Store > Settings**. The customer pays when the order arrives. |
| **bKash send money** and **Nagad send money** | The customer sends money to your number and types the transaction ID at checkout. You check it in your own bKash or Nagad account and press **Verify payment** on the order. |
| **Payment gateways** | The customer pays on the gateway's page and comes back to your website. The app asks the gateway to confirm the payment, so the order is marked paid without you doing anything. The gateways are **SSLCommerz**, **bKash**, **aamarPay**, **ShurjoPay**, **PortWallet**, **EPS** and **PayStation**. |

Your plan decides which gateways you may use and how many. Without the right plan you can still take bKash and Nagad send-money payments.

### Setting up a gateway

Each gateway has its own card.

1. Choose **Sandbox** or **Live** at the top of the card.
2. Type the keys your gateway gave you under **Sandbox keys** or **Live keys** (the card names each box). Press **Save keys**. This needs the **Gateway keys** permission. Keys are write-only: after saving you cannot read them again, and an empty box keeps what is saved.
3. Press **Test connection**. A green message means the keys work. The card remembers the last test.
4. Switch the card **On**. The status tag shows **Not set up**, **Testing**, **On** or **Needs attention**.
5. If you like, type a **name shown at checkout** and press **Save name**.

In Sandbox mode no real money moves, and customers see these payments marked as test payments.

Some gateways can send a payment notice to an address (called an IPN address). The card shows it with **What to give your gateway**. This is optional: orders are paid without it, because the app also asks the gateway itself. **Make a new address** replaces it and the old one stops working. Other gateways need no notification address at all. The card says so.

**Send money.** The **bKash send money** and **Nagad send money** cards have a switch, your account number and a note for customers.

**Help from PosBuzz support.** You can let PosBuzz support enter your keys, test them and turn gateways on for you. Press **Allow PosBuzz support for 24 hours**. Support can never read your saved keys, and every action appears under **Recent payment activity**. Press **Stop support access** to end it sooner.

### How a gateway payment is confirmed

When a customer pays, the browser comes back to your website. That return is only a hint. The app always asks the gateway whether the money really arrived and for how much. Only if the gateway confirms the right amount is the order marked paid.

If the gateway does not confirm straight away, the app keeps asking by itself. It asks again after about 2, 5, 10 and 30 minutes, then after 1, 3, 6, 12 and 24 hours. Each time it asks is one **check**.

- If the customer's page said "paid" but the gateway has not confirmed, the customer reads **We are checking your payment**. The website asks them not to pay again yet, and for 10 minutes it will not start a second payment for that order, so they do not pay twice.
- If the gateway confirms at any check, the order is marked paid.
- A payment that nobody paid within 24 hours is closed as expired, and the order stays Pending.

### Payment unconfirmed and Check again

Sometimes the customer's page said the payment worked, but the gateway never confirmed it in 24 hours. The order is still unpaid in your records. In **Online Orders** the order then shows an orange tag **Payment unconfirmed, check the gateway panel**, and the same warning is at the top of its payment window.

What to do:

1. Open the gateway's own panel (for example your SSLCommerz or bKash merchant page) and look for the payment.
2. Do not ship the order and do not ask for another payment until you know.
3. In the order's **Payment** window press **Check again** under that try. The app asks the gateway once more and tells you the answer. If the gateway now confirms the payment, the order is marked paid.

**Check again** needs **Manage web orders**. It may be pressed only a few times a minute, so press it once and wait for the answer.

Each try has a **History of checks** you can open. It lists every time the gateway was asked: when, why (**Customer came back**, **Gateway notice**, **Automatic recheck** or **Checked by staff**), what the browser said, what the gateway answered, and where the payment stood afterwards. The history is kept for 90 days.

If a gateway tells you late that an earlier payment did succeed, the order can still be marked paid, with the same amount and duplicate checks.

### Messages on the payment window

| You see | What it means | What to do |
|---|---|---|
| **Verify payment** | A bKash or Nagad send-money order is waiting for you. | Look in your account. If the money is there, press **Verify payment** and **Yes, verify**. |
| **Needs attention: ...** (red) | The try ended with a problem, for example the amount did not match. | Read the reason. Check the gateway panel before you ship. |
| **Risky payment: check it before you ship** (orange) | The gateway flagged the payment. | Check it in the gateway panel. |
| **Refund ...: started, not paid back yet** | The gateway has not finished the refund yet. | Wait. The app asks the gateway again. |
| **Try again** (beside a failed refund) | The refund failed. | Press it to send the refund again. Needs **Refund online payments**. |
| **Refund the unrecorded payment** | Money was taken by the gateway but is not on the order. | Press it to give the money back. |

---

## Roles for the Online Store

### The ready-made roles

When your shop first gets the Online Store, three roles are made for you. You can edit or delete them, and a deleted one is not made again.

| Role | What it holds |
|---|---|
| **Store Manager** | View Online Store, Edit storefront, Edit web products, Publish, Edit SEO & Google, Marketing & Ads, Web offers, View and Manage web orders, View online payments, View and Manage promotions, and Sales. |
| **Store Editor** | View Online Store, Edit storefront and Edit web products. |
| **Order Handler** | View Online Store, View and Manage web orders, View online payments, and Sales. |

Refunds, payment settings, gateway keys and the order-message switches are not in these roles. Give them only to people you trust with money (the shop's Admin role has them).

### The Online Store permissions

| Permission | What it lets a person do |
|---|---|
| View Online Store | See the Online Store menu and its screens (read only). |
| Edit storefront | Change the home page, header, menu, look, About page, footer, chat and sections (as a draft). |
| Edit web products | Change the website details of a product: pictures, description, size chart, search texts, collections and tags. |
| Publish | Publish the site and products, change website prices, restore versions. |
| Edit SEO & Google | Change the SEO and Google settings. |
| Marketing & Ads | Open Tracking & Attribution. |
| Web offers | Create, change or delete a promotion that applies on the website. Needed as well as Manage promotions. |
| View web orders | See web orders and the blocked numbers list. |
| Manage web orders | Change the status of web orders, verify send-money payments, press Check again, block numbers. |
| Store settings | Delivery, Online branch, store on or off (and the Domain tab, when your plan has custom domains). |
| View online payments | Open the Payments screen and the payment window of an order. |
| Manage online payments | Turn gateways and send-money methods on or off, rename them, test the connection. |
| Refund online payments | Refund an online payment, or send a refund again. |
| Gateway keys | Enter or replace gateway keys and the Meta and Google tokens. |
| Order SMS switches / Order email switches | Switch the automatic order messages on or off (Part 7). |
| View promotions / Manage promotions | See, or create, change and delete, promotions. Applying a promotion at the counter needs only Sales. |

### A permission can need other permissions

Some permissions do nothing alone. For example **Manage web orders** is useless to a person who cannot see web orders. The role screen knows what each permission needs and tells you why, so you do not have to guess.

In **Settings > Roles**, when you tick a permission, a short list under it says what it needs and why. Next to each need you see **Included** (you already ticked it) or **Missing**. If something is missing:

- A red box says **Some ticked permissions are missing what they need**, and **Save** is refused with a sentence naming both permissions and the reason.
- Press **Add required permissions** to tick the missing ones in one click.
- If a need is not in your shop's plan the box says so. Ask PosBuzz about your plan, or untick the permission.
- When you untick a permission that others need, a yellow box lists them. Press **Also untick them** or **Keep it ticked**.

Roles made before these rules existed keep working. Opening one for editing shows a warning and asks you to add what is missing before you can save it.

| Permission | Needs | Why |
|---|---|---|
| Edit storefront, Edit web products, Publish, Marketing & Ads, Store settings, Order SMS switches, Order email switches | View Online Store | Their screens open from the Online Store menu. |
| Edit SEO & Google | View Online Store | The SEO screen cannot be opened without it. |
| Web offers | Manage promotions | A website offer is a promotion, made on the Promotions screen. |
| View web orders | Sales | The Online Orders screen is part of Sales. |
| Manage web orders | View web orders and Sales | Changing a status starts from seeing the order, on the Sales screen. |
| View online payments | View Online Store | The Payments screen is in the Online Store menu. |
| Manage online payments | View online payments | Gateways are switched on the Payments screen. |
| Refund online payments | View online payments | The refund button is in the payment window. |
| Gateway keys | Manage online payments or Marketing & Ads | Keys are typed on the Payments and Tracking screens. |
| Send messages, Message templates, Messaging settings, Messaging statement | View messaging | They open from the Messaging pages. |
| Create campaigns | View campaigns, and SMS or email in the plan | A campaign is sent by SMS or email. |
| Send campaigns (SMS) | View campaigns, and SMS in the plan | An SMS campaign needs SMS. |
| Send email campaigns | View campaigns, and email in the plan | An email campaign needs email. |
| Manage promotions | View promotions | Changing a promotion starts from the list. |

> **Good to know:** a role cannot hold anything outside your shop's plan. Where a permission needs a plan feature your shop lacks, the role screen says "Your plan does not include it."

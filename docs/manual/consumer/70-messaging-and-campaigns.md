# Part 7 - Messages, campaigns and automations for your online store

Messages are how your shop talks to customers by SMS and email. This part covers the messages that go with the Online Store: the automatic **order messages**, **campaigns** (one message sent to many customers) and **automations** (a message sent by itself when something happens). It also explains the **email allowance** your plan may set.

Which of these you see depends on your plan and your role:

- SMS needs a plan with **SMS messaging**. Email needs a plan with **Email messaging**. A plan may have both, one, or neither.
- The **Messaging** menu is shown when your plan includes **SMS messaging** or **Email messaging**. With SMS you see all of it. With email only (and the **Campaigns** feature) you see **Campaigns**, **Audiences**, **Automations**, **Promo codes**, **Campaign results** and **Templates**; the SMS pages (Credit, Send SMS, Message log, Sender IDs, Messaging settings, Digital invoice) are not shown, and a new campaign or automation starts as **Email**.
- **Campaigns** and **Automations** need the **Campaigns** feature in your plan.
- Each action needs a permission, listed in each section. If a screen or button is missing, ask the shop owner.

---

## Order messages

*Menu: **Online Store > Settings**, card **Order messages**.*

Four switches tell customers about their own web order. **All four start off.** Nothing is sent until you turn a switch on.

| Switch | When it is sent | What it says |
|---|---|---|
| **Cash on delivery order placed: SMS** | As soon as a customer places a cash on delivery order | The order number, the items, the total and what to pay on delivery. |
| **Cash on delivery order placed: email** | The same, by email | The same text. Sent only if the customer typed an email address. |
| **Online payment received: SMS** | When a payment is confirmed (by the gateway, or by your staff for bKash and Nagad send money) | The amount paid, the transaction ID and what is still due. |
| **Online payment received: email** | The same, by email | Sent only if the customer typed an email address. |

Under each SMS switch the screen shows an example text and what one message costs from your SMS balance. Email has no price shown.

Good to know:

- Each customer gets each message **once** per order. A second payment on the same order does not send a second "payment received" message.
- Nothing is sent for an order that is cancelled or returned, or for an order your staff typed in by hand.
- A pay-online or send-money order is told only when a payment is recorded, not when the order is placed.
- If a message cannot be sent (for example your SMS balance is empty), the order is not affected. The SMS shows as "not sent" in the **Message log**.
- Messages go to customers who have not opted out. Email is not sent to addresses that bounced or were reported as spam.
- The **Digital invoice** (**Messaging > Digital invoice**) is a different message. It is sent when you confirm the order and carries the invoice link. You may use either one or both.

**Who can change the switches.** Anyone with **View Online Store** can see them. **Order SMS switches** is needed to change the SMS ones and **Order email switches** the email ones. If your plan has no SMS (or no email) the matching switches cannot be turned on. A switch that is already on can still be turned off. The screen says why a switch is locked: *Your plan does not include SMS.*, *Your plan does not include email.* or *You need the Order SMS switches permission to change this.*

---

## Campaigns

*Menu: **Messaging > Campaigns**. Page title: **Campaigns**. You need **View campaigns**.*

### What it is

A campaign sends one message to a group of customers, now or later. You can send it by **SMS** or by **email**.

### The list

The **Campaigns** list has one row per campaign: **Name**, **Channel** (SMS or Email), **Type**, **Status**, **Next send**, **Last run** (for example "120 sent, 6 held back") and buttons **Pause**, **Resume**, **Cancel** and **Delete**. You can filter by **Status**. Press **New campaign** to start one. Statuses are **Draft**, **Scheduled**, **Sending**, **Paused**, **Done** and **Cancelled**.

### How to make a campaign

1. Press **New campaign**.
2. Type a **Name**.
3. Choose **Send by**: **SMS** or **Email**. You cannot change it after you save. If your plan has no email, the choice reads **Email (not in your plan)**; if it has no SMS, it reads **SMS (not in your plan)** and a new campaign starts as email.
4. Choose a **Type**: **One time**, **Daily in a period** or **Repeating**.
   - **One time**: choose **Send on** (leave empty to send now).
   - **Daily in a period**: choose the **First day**, the **Last day** and the time to **Send at (Dhaka time)**. A customer already reached earlier in the same campaign is skipped.
   - **Repeating**: choose how often it **Repeats**, for example daily, weekly or monthly, with a first and last day.
5. Choose an **Audience** (a saved group from **Messaging > Audiences**). Leave it empty to reach every customer who can get this channel.
6. Optionally choose **Start from a template**.
7. For email, type the **Subject** (up to 150 characters). Then write the **Message** (SMS) or the **Email text** (email). The buttons under the box, such as `{customer_name}` and `{shop_name}`, insert a variable that is replaced for each customer. An email subject can use only `{customer_name}` and `{shop_name}`.
8. Look at the **Audience and cost** card (see below).
9. Press **Save**. The message **Campaign saved** appears.
10. Press **Send a test** to receive a test first (an SMS to your own number, or an email to your own address).
11. Press **Send now** (or **Schedule** when the campaign has a start time).

### SMS and email differences

| | SMS | Email |
|---|---|---|
| Length | 160 English or 70 Bangla characters make one part, and every part costs money | Up to 5000 characters. A blank line starts a new paragraph. |
| Sender | A sender ID you choose under **Send from** | Your shop's name. Replies go to your shop's email. No sender ID. |
| Cost | The card shows parts, the cost and your balance. You cannot send until your balance covers the cost. | Email is not charged. Your plan may limit how many you send (see "Email allowance"). |
| Stopping messages | You can add a link so customers can stop messages | Every email has an **Unsubscribe** link, added for you. |
| Test | **Send a test** to your own phone | **Send a test** to your own email address. The test is marked **[TEST]** and has no unsubscribe link. |

### Audience and cost

This card updates a moment after every change. **People who will get it** is the number who can be reached. Customers are left out when they have **opted out**. For email they are also left out when they have no email address, have unsubscribed from your shop, or their address bounced or was reported as spam. The card says how many were left out.

### Who can send

- **Create campaigns** lets a person make and change campaigns.
- **Send campaigns** sends, schedules, pauses, resumes and cancels **SMS** campaigns.
- **Send email campaigns** does the same for **email** campaigns. It is a separate permission, so a person who may send SMS cannot send email unless you also give this one.
- Sending also needs the channel in your plan. A person who may not send that channel gets a plain sentence saying so.

### Unsubscribing

An email's **Unsubscribe** link opens a page with a button. When the customer presses it, that address is not emailed again **by your shop**. SMS opt-outs are separate. Order messages, invoices and codes are not stopped by an unsubscribe, because they are about the customer's own order.

### Results

*Menu: **Messaging > Campaign results**, or open a campaign.*

A sent campaign shows each run with **People**, **Sent**, **Delivered**, **Held back** and **Failed**. For email you also see **Bounced** and **Reported as spam**. The list of people shows the result for each address. For SMS the cost is shown.

---

## Automations

*Menu: **Messaging > Automations**. You need **View campaigns** to see them and **Create campaigns** to change them.*

### What it is

An automation sends a message by itself when something happens, without you pressing Send each time.

### The list

One row per automation: **Name**, **Sent by**, **When**, **Status** (**On** or off), **Messages**, and buttons such as **Turn on**. A report shows what it sent. Turning an automation on or off needs the same permission as sending that channel: **Send campaigns** for SMS and **Send email campaigns** for email.

### How to make one

1. Press **New automation**.
2. Type a **Name**.
3. Choose **Send by**: **SMS** or **Email**. You cannot change it later.
4. Choose **Send when**:

| Trigger | What starts it |
|---|---|
| **After a sale** | A customer buys. You can add a wait before sending. |
| **Days since the last purchase (win-back)** | A customer has not bought for the number of days you choose. |
| **Days after the first purchase (welcome)** | A new customer's first purchase was that many days ago. |
| **Birthday** | A customer's birthday, with a number of days before it (0 is the day itself). |
| **Reward points reach a number** | A customer's points reach the number you choose. |
| **Reminder for an unpaid balance** | A customer still owes money. You can add a wait. |
| **Online order status changes** | A web order becomes **Confirmed**, **Out for delivery** or **Delivered**. You can add a wait. |

5. Optionally limit it to one **Audience**, and set **Only from** and **Until** dates.
6. For email type the **Subject**. Write the **Message** or **Email text** using the variable buttons. You can add an offer: choose a promotion, give each customer a single-use code, or add an offer page address.
7. Press **Save**, then turn it on from the list.

### Good to know

- **Quiet hours.** Messages about promotions wait until quiet hours end. Messages about an order's status or a due balance do not wait.
- **Unsubscribe.** Every automatic email carries the **Unsubscribe** link, and it respects your shop's email opt-outs. For SMS you can choose whether to add a link so customers can stop messages.
- **Allowance.** Automatic emails count against your plan's monthly email allowance (next section). When it is used up, they are skipped and not sent.

---

## Email allowance

Your plan may limit how many **campaign emails** your shop sends each calendar month (Bangladesh time). This is the **email allowance**. If your plan has no number, there is no limit and you see nothing about it.

**What counts.** Emails sent by campaigns and by automations that the email service accepted. A failed email, or one held back because the address is blocked, does not count.

**What never counts and is never stopped.** Sign-in codes, invoices and receipts, **Order messages**, the test email you send to yourself, and other system emails. SMS is not part of the allowance.

**Where you see it.** On the **Campaigns** list and on an email campaign's page, a bar and a line such as *1,240 of 5,000 emails this month. Resets on 1 January.* In **Audience and cost** the card tells you if the campaign fits, for example *Only 4 emails are left this month. This campaign sends to the first 4 of 6 people, then pauses.*

**When it is used up.**

- The campaign that is running **pauses**. The reason shows in the list: the allowance for this month is used up, and the rest of the audience was not mailed.
- **Send now** and **Resume** cannot be used. The page says you cannot send until the allowance resets.
- Nothing is mailed twice. After the month changes, press **Resume** and the campaign carries on from where it stopped.
- A repeating campaign whose turn comes while nothing is left skips that turn with the same reason.

> **Good to know:** the allowance is a limit, not a charge. Email has no price at the moment. If you need more, ask PosBuzz to raise the allowance on your plan. Two campaigns that start in the same second can together go slightly over the limit (by up to 50 emails).

---

## Who can do what in messaging

| Permission | What it lets a person do |
|---|---|
| View messaging | See messages, balance and delivery status. |
| Send messages | Send one-off SMS or email to customers. |
| Message templates | Create and edit message templates. |
| Messaging settings | Sender names, quiet hours and opt-out wording. |
| Messaging statement | View the credit statement. |
| View campaigns | See campaigns, automations and their reports. |
| Create campaigns | Create and edit campaigns and automations. |
| Send campaigns | Send or schedule an SMS campaign. |
| Send email campaigns | Send or schedule an email campaign. |
| Order SMS switches, Order email switches | Switch the automatic order messages on or off. |

Each of these needs another permission to be useful. The role screen tells you which, and adds them for you. See "A permission can need other permissions" in Part 6.

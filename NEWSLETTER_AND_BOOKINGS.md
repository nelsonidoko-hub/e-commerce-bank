# Newsletter and Bookings

Two optional features every shop can switch on. Both are off until the owner turns them on.

## For the shop owner

**Admin → Newsletter**
- Setup: switch it on; change the signup heading, text and button; show or hide the footer signup box.
- Subscribers: search, export to CSV, remove people, or paste in people who already agreed ("Name, email", one per line).
- Newsletters: write a subject, message, optional picture and button. Send yourself a test first, then send to everyone.
- Customers who sign up get a "confirm" email first (double opt-in), so nobody can add someone else's email.
- Every newsletter has an unsubscribe link, plus Gmail's own "Unsubscribe" button.
- Builder: add the **Newsletter signup** section for a big signup box on the homepage.

**Admin → Bookings**
- Settings: switch it on, set the button text ("Book now", "Reserve a table"), booking hours for each day, days off, the gap between start times, notice needed, how many days ahead, the cancel deadline, and whether bookings are confirmed straight away or need approval.
- Services: what customers can book.
  - **Appointment** is for one customer at a time: nails, hair, barbing, makeup, repairs. "Customers at the same time" = how many staff do it.
  - **Table or seats** is for groups: restaurants, events, classes, tours. You set the seats per time slot and the biggest group.
  - **Shared calendar:** give two services the same name here (e.g. "Nail desk") so they can't overlap, for example when one person does both manicure and pedicure.
- Bookings: everything by day. Confirm or decline requests, or mark them completed or no-show. Cancel with a note. "Add a booking" is for walk-ins and phone bookings.
- Customers get a confirmation email with a link to view or cancel. The owner gets an email for each new booking.
- Builder: add the **Bookings** section to show services on the homepage, each with a book button.
- A "Book" link appears in the menu and the footer while bookings are on.

## For you (the platform)

New settings on Render (optional):

| Setting | Default | What it does |
|---|---|---|
| `NEWSLETTER_DAILY_BASIC` | 100 | Newsletter emails a Basic shop can send per day |
| `NEWSLETTER_DAILY_PRO` | 500 | The same for Pro shops |
| `API_URL` | (Render URL) | Used for Gmail's one-click unsubscribe |

Keep the total under your email plan. Brevo's free plan allows 300 emails a day for **everything** (orders, resets, newsletters). When newsletters take off, move to a paid Brevo plan.

A big send that goes past the daily limit pauses and carries on the next day by itself.

Tests: `npm run test:features` (21 checks).

Not in this version (good next steps):
- Taking a deposit for bookings through Paystack
- Reminder emails the day before a booking
- Staff members with their own calendars

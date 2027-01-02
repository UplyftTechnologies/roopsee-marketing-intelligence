import { useState } from 'react'
import { Card, Search } from '../ui'

// One place that says exactly how every number in the dashboard is worked out. Keep this in step with mi/transform.py and mi/api.py.
const SECTIONS = [
  ['Visits and people', [
    ['Session (visit)', 'All events that share one session id from the website or app. A session id can stay alive for weeks, so time spent is counted only from gaps of 30 minutes or less between events.'],
    ['Time spent (active time)', 'The sum of the gaps between consecutive events in a session, ignoring any gap longer than 30 minutes. A session with one event has 0 seconds.'],
    ['Repeated events', 'The tracker often fires the same action several times in a row. Repeats of the same action in the same session within 2 seconds (1 second for clicks and scrolls) are flagged and left out of event counts. Nothing is deleted.'],
    ['Bounce', 'A session with at most one page view and no interaction (no click, search, cart action and so on).'],
    ['Person', 'A logged-in account, or an anonymous browser that never logged in. When a browser later logs in, its earlier visits are credited to that account. On a browser shared by several accounts, the most used (then most recent) account wins.'],
    ['Known user vs logged in this session', '“Known user” means the session belongs to an account, even if the login happened in another visit. “Logged in this session” means a login event happened during this visit.'],
  ]],
  ['Orders and revenue', [
    ['Sale (valid order)', 'An order whose status is not “payment cancelled” or “payment pending”, and that is not a test (total of ₹1 or less, or a test product). Sales are counted by the date the order was placed.'],
    ['Revenue and order value', 'The order total of valid sales (what the customer pays, including delivery fees, after discounts).'],
    ['Average order value', 'Revenue divided by the number of valid orders.'],
    ['Payment state', 'Confirmed: paid or cash collected. COD pending: cash on delivery, not collected yet (normal). Unconfirmed: counted as a sale but no payment is confirmed. Conflicting: the order moved on but the payment shows cancelled. Unconfirmed and conflicting sales are flagged as “at risk”.'],
    ['Repeat customer', 'A customer who ordered on at least two different days. Several orders on one day do not count.'],
    ['Internal and test orders', 'Orders from staff accounts, manually excluded customers and test orders are kept but hidden by default.'],
  ]],
  ['Where visits come from', [
    ['Channel', 'Worked out from the link the visitor arrived with. MyGate Partner: source is mygate. Paid Google: Google source with a click id or paid medium. Paid Meta: Instagram or Facebook with a click id or paid medium. Organic Social, Organic Search, Referral and Direct follow from the source and referrer.'],
    ['Direct (new) and Direct (returning)', 'Direct visits split by whether the same browser had visited before. A returning Direct visit is usually someone coming back, not a new source.'],
    ['Campaign', 'The campaign name from the link (utm_campaign, or the Google campaign id). “(not set)” means the link carried no campaign name.'],
    ['Same-session credit', 'An order is credited to the channel and campaign of the visit it was placed in.'],
    ['First-touch credit', 'An order is credited to the channel and campaign of the customer’s first ever visit.'],
    ['Last-campaign credit (7 days)', 'If an order was placed in a Direct visit, it is credited to the customer’s last non-Direct visit in the 7 days before the order. Otherwise it keeps its own channel.'],
  ]],
  ['Funnel and filters', [
    ['Funnel stages', 'Sessions → viewed a product → added to cart → reached checkout → started payment → placed an order. Each stage counts sessions that reached it.'],
    ['Ordered (Sessions filter)', 'A session that placed a real order (not payment cancelled or pending), or that fired an order-placed event.'],
    ['Cart / checkout abandoner', 'A session that added to cart (or reached checkout) but placed no order.'],
    ['Saved an address', 'A session with a save event (address saved, save clicked, address updated) that carries a valid 6-digit pincode.'],
    ['Chose pincode / location', 'A session where the visitor typed or picked a pincode or place (including checking delivery, using current location or choosing a saved address), whether or not they saved it.'],
    ['Had event', 'A session that contains the named event at least once (part of a name is enough).'],
    ['Did / Did not / Any', 'Did: the session did it. Did not: it did not. Any: ignore it. Several Did choices can be combined as All or Any.'],
  ]],
  ['Roop by campaign and ad', [
    ['Opened Roop / Asked', 'A visit opened Roop when it opened the assistant; it asked when it sent at least one message. Opens are about twice as many as questions.'],
    ['Where a visit came from', 'The visit’s own first-touch campaign, ad set (utm_term) and ad (utm_content), not the shortened campaign name on the assistant event. For Meta the campaign is an id; the name shows where Meta is synced.'],
    ['Roop visits vs the rest', 'In each row, the share of visits that opened Roop and then ordered, next to the share of the other visits that ordered. It shows who uses Roop, not what Roop caused: people who open an assistant are often already more interested.'],
    ['Read a blog / Finished a blog', 'Read: the visit opened a blog article. Finished: the reader scrolled down to the share buttons under it. The list of articles on its own does not count.'],
    ['Returning visitor', 'The same person (account, or browser when not logged in) had already visited on an earlier day. A visit starts with a new session id, or after more than 30 idle minutes, so staying on the site past midnight is not a return. On Users, “Visit pattern: came back” is different: it counts two or more sessions, even on one day.'],
    ['Came back after delivery', 'A buyer started a new visit after one of their orders was delivered. Only orders with a recorded delivery time count, so orders never marked delivered are missing.'],
    ['Tracked an order / Opened a tracking link', 'Tracked: opened order tracking, order history or the courier tracking button. Tracking link: the visit started on a /tracking/… page, as from a message or notification.'],
    ['Out of stock viewed', 'Sessions → Quick views. Products lists each product opened while out of stock: times viewed (repeats within 2 seconds count once), visits, people, people who saw it 2 or more times, people with a phone number, people who ordered it later, and the stock held now (less expired batches, as the website counts it, as of the last Refresh). “Restocked (n left)” means it was out of stock when viewed and you hold it again; “Still out of stock only” leaves just the products with none held (ones not in the inventory are left out too). Visits lists the sessions.'],
    ['Sessions filters', 'Ad, ad set, campaign and landing product narrow the Sessions list to the visits behind a row; Roop (opened / asked) joins the Did / Did not choices. Searching an ad id or name also finds its visits.'],
    ['Bracketed rows', 'Visits with no ad id, ad set or campaign tag in their link (shown as “(no ad)” and so on) cannot be listed by it.'],
  ]],
  ['Page speed page', [
    ['Visits with a problem', 'A visit with a page that took over 3 seconds to show, a request that took over 5 seconds, a failed request or a page error. One visit counts once, however many problems it had.'],
    ['Ordered, with a problem', 'The share of those visits that ordered, next to the share of the other visits. It shows where they differ, not that the problem caused it.'],
  ]],
  ['Event parameters, values and scores', [
    ['Parameters and Value', 'Parameters are the extra fields the tracker sends with an event; Value is the event’s own value field. In the event catalogue they come from each event’s latest 60 rows; in Event rows they are the row’s own.'],
    ['Score with a *', 'Some add-to-cart and product events arrive without a product match score. They show the score of the latest earlier event of the same product in the same visit, marked with *. If there is none, the cell stays empty.'],
    ['Returning shoppers in Roop chats', 'Shoppers with two or more chats, grouped by account, or by browser (visitor id) when not logged in. A guest chat joins the account when exactly one account ever logged in on that browser.'],
  ]],
  ['Map', [
    ['What the map shows', 'Orders by delivery address: the same sales orders as the Orders page, from the orders table. The visitor’s IP address is not used. Each state or city name carries its order count. Click an area, a circle or a table row to list its orders.'],
    ['What the circles are', 'Green: orders. Two more can be ticked on: amber (checkouts started) and blue (visits), which only cover the few visitors who typed a pincode or saved an address, so they are a small part of the total.'],
    ['Not on the map', 'Orders whose address we could not place (a name that is not in the place list) are counted under the map, so the areas plus this line always equal the whole.'],
    ['Place data', 'State outlines, pincode centres and place-name centres come from public files stored in mi/geo_data (GeoNames, CC BY 4.0). Only India is drawn, from these outlines, so the map needs no internet. Outlines are simplified, for orientation only.'],
  ]],
  ['Choosing table columns', [
    ['Columns button', 'Every table with more than four columns has a Columns button next to Copy. Tick the columns to show; the first column (it names the row) always stays. All shows every column, Essentials the main ones, Reset goes back to the default.'],
    ['Extra columns', 'Some tables offer columns that are off until you tick them (marked “extra”): for example IP address and visitor id on Sessions, delivery fee on Orders, CPM and cost per order on Meta Ads.'],
    ['Saved views', 'Type a name under the list and press Save to keep the current set of columns; click its name later to bring it back. Everything is remembered in this browser, per table.'],
    ['Copy and Export CSV', 'Copy table copies the columns you can see. Export CSV includes every column unless you tick “shown columns only” next to it.'],
  ]],
  ['Which ad brought a visit', [
    ['How the ad is found', 'The link a visitor arrives with holds the ad in utm_content and the ad set in utm_term. Exact id: it is a Meta ad id (the synced list or the spend report, which also knows archived ads). By name: it is the name of exactly one ad. Probable: several ads share that name (or the value was cut short), so the likeliest is chosen: same ad set, same campaign, spent money that day, spent most. No ad matches / No ad in the link: nothing to tie it to.'],
    ['Why it matters', 'Names and cut-off values are matched so visits are not lost, but a probable match can be wrong. Campaign-level orders and ROAS use a visit’s ad only when it is exact, by name, or every ad it could be sits in the same campaign.'],
    ['Fixing the source', 'Put the URL parameters shown on Meta Ads in every ad (they fill in the real ids). “Ads with spend but no visit tied to them” lists the ads to check; app-install ads rarely bring site visits.'],
    ['Where to see it', 'Meta Ads → “Which ad brought each visit”; the Sessions Ad link filter; the Ad column and the session page show when an ad was matched by name or probably.'],
  ]],
  ['Journeys tab', [
    ['Journey', 'A series of steps a shopper takes towards a goal: Purchase, Checkout, Login & sign-up, Skin quiz, Search & discovery, Roop chat, and After the order (delivery). Every journey is a funnel with the same layout.'],
    ['Reached a step', 'Did that step, or any LATER step of the same journey: a saved address or a default payment method can skip a click, so a later step counts for the earlier ones.'],
    ['People or visits', 'People counts each person once however many visits they made (all their visits in the dates are combined); Visits counts every visit. The lists of who stopped always count people.'],
    ['Stopped here', 'Got to this step but no further, and never bought in these dates. Those are the people worth following up.'],
    ['Biggest drop', 'The step with the lowest share of the step before it (only where the step before had 20 or more).'],
    ['Add-to-cart value', 'Funnel & checkout: the price of every product added to cart, each product once per visit (quantity and later removal are not counted), at the price sent with the add, else our price at the last refresh before it. Ordered = that visit placed a valid order with the product.'],
    ['Cart value left behind','The biggest cart of each person who reached the add-to-cart step of the journey and did not buy.'],
    ['After the order', 'Orders by the day they were placed: picked up, out for delivery, delivered, with the typical time between steps (from the times the rider and courier steps were recorded). Stuck = placed over 48 hours ago and not delivered.'],
    ['Every journey', 'One row per visit (the key actions it took, in order, and where it ended) or per person (their visits in order, each coloured by how far it got). Filter by outcome, or by a journey and a step, and whether they stopped there.'],
    ['Tracking gaps', 'Events were named differently in older versions of the tracker, so some early steps can show lower counts for older dates.'],
  ]],
  ['Revenue', [
    ['Revenue', 'The amount customers pay for valid sales (the order total: item prices, minus coupons and wallet credit, plus delivery and handling fees), counted on the day the order is placed. Cash-on-delivery orders count before the cash is collected.'],
    ['Paid, COD pending, no confirmed payment', 'Every valid sale is revenue, but not every one is paid yet. Paid = a payment is confirmed. COD pending = cash on delivery not collected yet. No confirmed payment = online orders without a confirmed payment (check them). “Sales counted” at the top shows only paid sales, or paid plus COD.'],
    ['Item value vs net revenue', 'On Basket, a product, brand or type shows its item value (list price × quantity, before discounts) and its net revenue (its share of what the order really brought in). The bridge card shows how item value becomes revenue.'],
    ['Coupons and wallet', 'The recorded coupon discount also holds the wallet amount when no coupon code was used. Coupons and wallet credit are shown separately, with the wallet amount taken out of the coupon figure in that case.'],
    ['Staff-account orders', 'Orders placed from accounts with a staff role (admin, rider, doctor) are hidden as internal by default. Mark an account “Real customer” on the Exclusions page and its orders count everywhere.'],
    ['Sales without a person', 'Customers whose orders were placed before tracking began, or that never had a tracked visit, are in the order totals but have no person, so Users, Cohorts and Segments show a note with their revenue.'],
    ['Campaign revenue', 'The Campaigns table credits an order to a visit. Orders with no visit are not in it (a note shows how many). First touch credits an order to the buyer’s first visit and its date, not to the order date.'],
  ]],
  ['Ads & landing pages', [
    ['Ad card', 'Paid Meta visits grouped by the ad id in the link (utm_content). The picture is Meta’s, saved on this computer at the Meta sync. Notes compare the ad with all Paid Meta visits: bounce, add to cart, problems hit, and where the visits landed.'],
    ['Landing product', 'The product page a visit started on. Its picture comes from the product catalogue (products without one show a blank).'],
    ['Concern', 'Taken from the quiz answers when the visitor took the quiz; otherwise inferred from the products they looked at, using the keywords in mi/deeper_defs.py (acne, pigmentation, sun protection, hydration, anti-ageing, oil control, makeup).'],
    ['Ad → concern → products', 'For each ad: the skin concern of the visits it brought (from the quiz, or inferred from the products looked at), then the products those visits viewed, carted and ordered.'],
  ]],
  ['Journey presets (Journeys › My presets)', [
    ['Preset', 'A saved list of actions, each “Did” or “Did not”: a key action (viewed a product, added to cart, checkout, search, quiz, Roop …), any tracked event name, or “Placed a real order”. It finds every visit in the dates that matches all of them. Saved in this dashboard; share with Export / Import.'],
    ['In this order', 'The “Did” steps must happen one after the other in the visit. “Any time later”: other actions may come in between. “Directly after”: the next key action or named event (page views, clicks and scrolls are ignored; the same action several times in a row counts once). “Did not” steps and “Placed a real order” always look at the whole visit.'],
    ['After each step', 'How many visits are left once the first step, then the first two steps, and so on, are applied. The last number is the preset’s total.'],
    ['People', 'Each person once, if at least one of their visits matches.'],
  ]],
  ['Journeys › More detail', [
    ['What led up to the first order (Purchase)', 'For every customer’s first valid order in the dates: how many visits and days it took from their first visit, the first channel and the first landing page.'],
    ['Search detail (Search & discovery)', 'Every search run, searches that found nothing, the search terms with their results and orders, searches per day, where people searched, and the filters and sorting used. “Tapped a search result” counts the tap event itself; the funnel step “Clicked a result” also counts visits that went on further without it.'],
    ['Quiz detail (Skin quiz)', 'The visits that reached each quiz question, the question people left on, the quiz result, concern and skin type with what those visits did, and the wait from finishing the quiz to the first order.'],
    ['Payment timing (Checkout)', 'The time from tapping pay to a confirmed order (cash on delivery and online), the time spent in the payment window, and how long online payments take to be confirmed in the orders table.'],
  ]],
  ['Audiences', [
    ['Interest & behaviour groups', 'Every person can carry many labels: quiz users, makeup users, skincare users, price range (the median catalogue price of what they looked at: budget under ₹300, mid-range to ₹800, premium above), discount checkers (opened coupons, offers or the wallet), searchers, filter users, app users, skin concerns named in the quiz, and their journey stage. Counted for all time, like the other audience lists. Edit the rules in mi/deeper_defs.py.'],
  ]],
  ['Products', [
    ['MRP and Selling Price', 'The list price and selling price for each SKU in the Roopsee master product catalog. Refresh pulls the latest catalog.'],
    ['% off MRP', '(MRP minus Selling Price) divided by MRP. The summary takes the average across matching products with both prices.'],
    ['NEW15 Price', 'The Selling Price after the new-customer offer for a one-unit order that meets the minimum. The eligible count assumes a new customer who can use this offer.'],
    ['Pay Online Price', 'The Selling Price after NEW15 when eligible, followed by the online payment discount.'],
    ['App Price', 'The Selling Price after NEW15 when eligible, followed by the first-app-order discount and then the online payment discount.'],
    ['Coupon discount columns', 'Rupees saved by each active coupon on a one-unit order for an eligible customer. NEW15, GLO10, GLO15, FLAT300 and FLAT500 are separate cart coupon options. Each brand coupon requires its own brand subtotal. APP10 shows the discount used in App Price.'],
    ['Offer estimates', 'Each discount is rounded to the nearest whole rupee before the next one is applied. The stacked price columns exclude delivery fees, platform fees, and brand coupons. The Products page shows its offer rules’ effective date.'],
  ]],
  ['Roop chats inbox', [
    ['Quick filters', 'Couldn’t answer: Roop replied but could not fully answer. No reply: the shopper saw an error instead. Helpful / Not helpful: the shopper rated an answer. Each count is what the filter would list with your other filters applied.'],
    ['Cart or order', 'The visit the chat happened in had an add to cart or an order. It shows what that visit did, not that the chat caused it.'],
    ['Moving through chats', 'J / K, or the arrows at the top of a chat, move to the next or previous conversation in the filtered list. On the Insights view, clicking a topic, question or product opens those conversations.'],
  ]],
  ['Users filters', [
    ['User filters panel', 'Works like the Sessions filters: for each switch choose Any (ignore it), Did / Is, or Did not / Is not. With several Did / Is choices you can ask for all of them or any one. In a list (state, concern …) any ticked value matches, and different filters must all match. Every filter is about a person’s whole history; the dates at the top choose who is listed.'],
    ['Skin quiz', 'Quiz users: finished the skin quiz at least once. Started the quiz: finished it, or answered some of it. “Quiz not finished” is started but not finished. Skin concerns come from quiz answers.'],
    ['Journey stage and the quiz', 'Journey stage is where someone stands now (“Quiz done, no cart”). Quiz users is anyone who finished the quiz, buyers included.'],
    ['Came back after', 'How long a person took to come back the first time: from their last action in the first visit to their first action in the next. A new visit starts after more than 30 idle minutes, whatever the session id. Each person who came back is counted once, and the percentages are of those people. It uses their whole history, so it can differ from “Visit pattern: came back” (two or more sessions) and from the roopsee.com admin analytics (visits in the selected dates only).'],
    ['Last seen and visit pattern', 'Last seen counts back from the latest day of data (7 days, 8 to 30, over 30) and looks across all time, so the dates at the top are not applied. Visit pattern: visited once, or came back.'],
    ['Clicking a label', 'A label on a person’s page opens the users who carry it; a label, quiz state or source in the Users table narrows the list to it.'],
  ]],
  ['Ad performance map', [
    ['Axes', 'Choose the measure up (Y) from the list: web visits, quiz, funnel, clicks, engagement, rates and costs; and across (X): spend by default. The Scale switch sets both axes. Linear (the usual one): both axes start at zero in even steps, so small ads bunch together; only costs keep a separate row for ads with none. Log: counts and costs go up by powers of ten, with that separate row too; rates and returns are always linear. Rates need a minimum sample (500 impressions, 30 visits or clicks, 10 quiz starts), which you can change.'],
    ['Quiz', 'From your tracking, on visits tied to the ad. Started: the visit sent quiz_started, answered a question or finished (the start event alone is often missing). Finished: it completed the quiz.'],
    ['What it shows', 'Meta Ads → Performance map: every ad that spent money in the dates, drawn as its picture at its place on the two measures. Bigger pictures spent more. Pictures that would cover each other are nudged up or down a little within their level.'],
    ['Whose numbers', 'Meta purchases and add-to-carts are Meta’s own counts. Your orders and cart visits are from your tracking: visits tied to the ad by its id or name in the link, and orders credited like everywhere else. The two rarely agree.'],
    ['#1 and the biggest ads', '#1 is the ad with the most of the chosen measure (for costs and bounce rate, the least). “10 biggest ads” is the share of the shown spend taken by the ten ads that spent most.'],
    ['Ad types', 'Video: the creative has a video. Catalogue: a product-set ad. Image or carousel: the rest. Read from Meta by Sync Meta now.'],
  ]],
  ['Meta ad placements', [
    ['Where it comes from', 'The parameters on your own ad links: placement= (where Meta showed the ad), audience=, media_type= and the campaign, ad set and ad. They are read from the visit’s events by the rebuild (Refresh dashboard). Meta’s spend and impressions per placement are not included.'],
    ['Not recorded, cut off, not filled in', '“Not recorded”: a Meta ad visit whose link named no placement (links began carrying it in November 2026). “Cut-off link”: only the start of a placement name arrived. “Not filled in by Meta”: the link still held {{placement}}. None of these are guessed.'],
    ['Visits and orders', 'Visits are sessions from Meta ads in the dates, without hidden traffic (counted separately in the Hidden column). Orders and revenue are credited like everywhere else: a purchase on a direct visit goes to the last ad visit within 7 days.'],
  ]],
  ['Price intelligence', [
    ['Our price', 'The Selling Price and MRP of each product in the product sheet (master_products). The sheet is the only product list this tab uses. The competitor prices typed into the sheet by hand are not used.'],
    ['Competitor price', 'The REGULAR price on the product page of Nykaa, Tira, Purplle or Myntra at the last refresh, whether or not the item is in stock there. If the latest read gave no price (for example a sold-out Tira page), the last price seen is shown with its date and still compared. Nykaa also shows an offer price for some customers (for example a first order): it is shown as a note, never compared.'],
    ['What a shop column says', 'A price; To review (a possible match is waiting for you); Not available (not found on the site, marked “Not sold here”, or no price ever shown); Not checked (not looked for or not read yet).'],
    ['Refresh all prices', 'Reads every matched product page, one page at a time per site with a 3-4 second pause, the three sites side by side (about 15-20 minutes for the whole sheet). Only public product pages and the sitemaps each site publishes are read: no search pages, no logins. Every reading is kept, so price history builds up with each refresh.'],
    ['Refresh one product', 'The round refresh button beside a product’s gap, or the Refresh button in its price history pop-up, reads only that product on the three sites. Progress shows in the shop columns and a message says what happened on each. It also searches again where there is no confirmed match (rejected and “Not sold here” stay as you decided), using the stored site product lists even if older than a week. A refusal is reported at once. Only one refresh runs at a time, on any computer.'],
    ['How a product is found on a site', 'First the product link in the sheet (Nykaa and Tira links; nykaaman.com links are read on nykaa.com, which has the same products). Otherwise the site’s own product list (its sitemap) is searched: same brand, the size must not differ, and the name must match. On Purplle the page carries the barcode, so a Purplle match is automatic only when it equals the barcode in the sheet. On Nykaa and Tira a name match of 85% or more with the same size is automatic; anything less sure waits in Review matches. Myntra works like Nykaa and Tira (name, brand and size); its pages show a price for every size, and the one of our size is used. Myntra’s own product list is huge and mostly fashion, so only the pages of the brands in our catalogue are kept; it is read again when a new brand is added.'],
    ['Review matches', 'Matches we are not sure about. Confirm the right page, reject it (it is never proposed again), or paste the right link. Not found: no page of the same brand, name and size; it is looked for again after a week, or at once with “Search again + refresh” (in the arrow menu beside Refresh all prices).'],
    ['Sharing between computers', 'When set up (docs/price-sync.md), prices, matches and decisions are kept in Supabase and every computer shows the same ones. Only one computer can refresh at a time. A decision made on a screen that is out of date is refused. Without a connection you can view what was last downloaded, but not refresh or decide. Earlier history of a computer is sent only when you press Upload.'],
    ['Price history graph', 'Click a product in the comparison table. One point per price refresh for each shop and for our own price. Our own price is recorded from the first refresh after this was added; before that only today’s price is drawn as a dashed line.'],
    ['Our gap', 'Our price against the cheapest competitor price: +10% means we cost 10% more; the rupee difference is written under it. “We cost more”, “We cost less” and “Same price” use a 1% margin. The cheapest shop price is marked green.'],
    ['Check match', 'A flag on a shop price that may be wrong: ₹1 or less (or a tenth of ours or lower), a page that looks like a combo or multi-pack when our product does not, or a gap over 35% either way. It changes no numbers: open it to check or fix the match.'],
    ['Price index', 'For a brand or category: 100 = the same as the cheapest competitor, 110 = we cost 10% more (the median of its products).'],
    ['Discount', '(MRP − price) ÷ MRP, ours and each site’s, on the same products.'],
    ['Revenue at risk', 'Products that sell or get views (in the dates at the top) while a competitor is cheaper; “cut to match” is how much lower our price would have to be.'],
    ['Price-sensitive products', 'Viewed 20 or more times, added to cart less often than our average, and priced above a competitor: the clearest repricing candidates.'],
    ['When a site changes its pages', 'Its pages fail with “layout not recognised” in the Refresh log. The page reader of each site is in mi/price_sites.py; tests/test_prices.py checks them on saved pages.'],
  ]],
  ['Roop chats', [
    ['Roop', 'The skin-care assistant on roopsee.com and in the app. Every question a shopper sends is a message; the messages of one chat window are a conversation (“New chat” starts another).'],
    ['Shopper', 'A logged-in account, or an anonymous guest (a guest session). A conversation with no identity counts as one shopper.'],
    ['Topic', 'Every question is sorted into the first topic whose words it contains (offers, delivery, routine, alternatives, does it suit me, ingredients, how to use, benefits, price, skin concerns), else Other.'],
    ['No answer', 'A message that failed, for example when the AI service was busy or the key was rejected. The reason is shown with it.'],
    ['Couldn’t answer', 'A reply where Roop says it cannot help (“we don’t stock it”, “not sure”): a gap in the shop or in Roop’s information.'],
    ['Visit of a chat', 'The visit a message was sent in, found from the answer event the site records, else from the guest id, else from the logged-in person’s visit running at that time. A few messages cannot be tied to a visit.'],
    ['Estimated AI cost', 'From the token counts saved with each answer at about ₹88 to the dollar, for the models we know the price of. An estimate, not your bill.'],
    ['Hidden traffic', 'A conversation with any message from hidden internal traffic is left out whole, unless “All traffic shown” is on.'],
  ]],
  ['Logins', [
    ['Login', 'A visit in which someone logged in, by phone OTP or Google. The several events of one login (OTP verified, login successful, existing user login) count once, so one visit with a login is one login.'],
    ['People who logged in', 'Distinct people with at least one login in the dates. One person can log in on several visits.'],
    ['New account', 'The login happened within an hour of the account being created: a sign-up. Every other login is returning.'],
    ['How they logged in', 'Google when the login says so, Phone OTP when an OTP was verified, otherwise “Not recorded”.'],
  ]],
  ['Pain points tab', [
    ['Pain point', 'Something that went wrong for a shopper on the way to buying: an OTP that failed, an address form with errors, an address we do not deliver to, a failed or cancelled payment, a slow page, a broken request. The tracker already sends each of these as an event.'],
    ['Stage', 'Log in, Address, Place order, Payment, and Speed & errors (slow or broken pages anywhere on the site).'],
    ['Tried / Got stuck', 'A visit tried a stage when it did something there or hit a problem there. It got stuck when it never got through, or its last word there was a problem. Placing an order settles every stage.'],
    ['Signs of struggle', 'Asking for the OTP again or closing a form. They explain why a visit got stuck but do not make it stuck on their own.'],
    ['Left with a problem unsolved', 'A visit with no order that ended while a problem at a stage it got stuck in was still standing.'],
    ['Sales lost', 'The biggest cart of people stuck at a stage (login to payment) who did not buy in any later visit in the dates. Speed & errors is not added, so no cart is counted twice.'],
    ['Spike', 'An hour when one problem hit at least 5 visits and 4 times its usual hourly number. Often an outage.'],
    ['Differences from roopsee.com admin', 'Repeated events within 2 seconds are ignored, people are matched with this dashboard’s own identity rules, and a page is shown by its path. Numbers can differ a little from the admin tab.'],
  ]],
  ['Events tab', [
    ['Event catalogue', 'One row per event name: how many times it fired, in how many sessions, by how many people, and its trend by day. Repeated events and hidden internal traffic are left out unless switched on.'],
    ['Event rows', 'One row per tracked event, newest first. Click a row to see everything it carries (its payload) and to jump to its session, person or order.'],
    ['Payload field', 'An extra detail the tracker sends with an event, for example quiz_option, search_term or pincode. Filters match it ignoring capitals; “contains” matches part of the value; “has a value” means the field is present.'],
    ['Slice the data', 'Counts the filtered events by a payload field or a dimension such as day, page, city or channel. Clicking a value (for a payload field, event name, group or channel) adds it as a filter.'],
    ['Data as of the last refresh', 'Events come from the local copy of the tracking table, so they are as fresh as the last Refresh. Payload fields the dashboard treats as plumbing (device, ip, user agent...) are not stored.'],
  ]],
  ['Place', [
    ['City and state (visitor)', 'Looked up from the visitor’s IP address. Mobile networks and VPNs can put someone in the wrong city.'],
    ['Delivery pincode, city and state', 'Where the person wants delivery: their saved address first, then their latest order, then the last pincode they typed. The place for a pincode is learned from saved addresses and orders.'],
  ]],
  ['Merchant Center', [
    ['Clicks and impressions', 'Counted by Google for your products in ads and free listings, as reported by Merchant Center. They are not the dashboard\u2019s own visits, so the two will not match exactly.'],
    ['Change', 'Against the same number of days just before the chosen dates. Hidden when the pulled data does not cover that whole earlier period. Written as Merchant Center writes it: a percentage, or “Up from 0”. Trending up and down are ordered by the number of clicks gained or lost.'],
    ['Popular products and brands', 'Google’s weekly list of what shoppers buy from all sellers, by country and category. “Product suggestion”: a product you do not list from a brand you sell. “Brand suggestion”: from a brand you do not sell.'],
    ['Competitors', 'Sellers shown on Google beside you in a category. Page overlap rate: how often on the same page. Higher position rate: how often above you. Visibility trend: change in how often shown, against the first day.'],
    ['Price benchmark', 'Google\u2019s typical price for the same product at other sellers, beside the price in your product feed. Dearer or cheaper means more than 5% away from it. Latest sync only, no history.'],
    ['Product health', 'Approval status, stock, listed issues and Google\u2019s \u201cclick potential\u201d estimate, as of the latest sync.'],
  ]],
  ['Inventory', [
    ['Units in stock', 'The quantity in the shop\u2019s stock table (store_inventory), as of the last Refresh. It always equals the units left across a product\u2019s batches; “Stock ≠ batches” appears if the two ever disagree.'],
    ['Stock value', 'Units in stock × the current selling price. It is not what the stock cost to buy.'],
    ['Sold, and write-offs', 'Units sold in the last 30 days, from the stock ledger (website and app sales). A write-off is recorded in the ledger as a sale with source “writeoff”: it is shown on its own and never counted as a sale.'],
    ['Days of cover', 'Units in stock ÷ units sold per day over the last 30 days. Blank when nothing sold.'],
    ['Low stock', 'In stock, with 2 units or fewer, or less than 7 days of cover.'],
    ['Expiring', 'A product with units in a batch that expires within 90 days, or has already expired. Batches with no expiry date are never counted as expiring. “Flagged near expiry” is the separate alert already set in the shop\u2019s system.'],
    ['Not selling', 'In stock, with no sale in the last 30 days.'],
    ['Status', 'One label per product, in this order: Out of stock, Expiring, Low, Not selling, OK.'],
  ]],
  ['Data and trust', [
    ['Hidden (excluded) traffic', 'Staff, test, development, bot and non-India traffic, and anything you add on the Exclusions page. It is flagged, never deleted, and can be shown again from the “Internal traffic” menu.'],
    ['Dates and time zone', 'All dates and times are Indian Standard Time (IST).'],
    ['Tracking upgrade (14 Oct)', 'Tracking changed on 14 October, so session counts, bounce rate and time spent before that date are not comparable with later dates.'],
    ['Data as of', 'The time of the newest event pulled from Supabase. Press Refresh to pull newer events and rebuild all tables.'],
    ['Orders not in a table', 'Tables credit orders to visits. An order whose visit started before the chosen period, or that predates tracking (tracking began 1 June 2026), has no row there; the table says how many.'],
  ]],
]

const slug = (t) => `dict-${t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`

/** The text with every match of the search marked. */
function Marked({ text, needle }) {
  if (!needle) return text
  const parts = String(text).split(new RegExp(`(${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig'))
  return parts.map((p, i) => (p.toLowerCase() === needle ? <mark key={i}>{p}</mark> : p))
}

export default function Dictionary() {
  const [q, setQ] = useState('')
  const [closed, setClosed] = useState(() => new Set())
  const needle = q.trim().toLowerCase()
  const shown = SECTIONS.map(([title, rows]) => [title, rows.filter(([t, d]) => !needle || `${t} ${d}`.toLowerCase().includes(needle))]).filter(([, rows]) => rows.length)
  const found = shown.reduce((n, [, rows]) => n + rows.length, 0)
  const total = SECTIONS.reduce((n, [, rows]) => n + rows.length, 0)
  const toggle = (t) => setClosed((c) => { const n = new Set(c); if (n.has(t)) n.delete(t); else n.add(t); return n })
  const jump = (t) => {
    setClosed((c) => { const n = new Set(c); n.delete(t); return n })
    requestAnimationFrame(() => document.getElementById(slug(t))?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }
  return (
    <>
      <div className="chip-row" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Search value={q} onChange={setQ} placeholder="Find a term, for example sale, bounce, direct…" />
        <span className="muted" style={{ fontSize: 12.5 }}>{needle ? `${found} of ${total} terms match` : `${total} terms in ${SECTIONS.length} sections`}</span>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn small" onClick={() => setClosed(new Set())}>Expand all</button>
        <button type="button" className="btn small" onClick={() => setClosed(new Set(SECTIONS.map(([t]) => t)))}>Collapse all</button>
      </div>
      {shown.length === 0 ? <div className="empty">Nothing matches “{q}”.</div> : (
        <div className="dict-layout">
          <nav className="card dict-nav" aria-label="Sections">
            {shown.map(([title, rows]) => <button key={title} type="button" onClick={() => jump(title)}><span>{title}</span><em>{rows.length}</em></button>)}
          </nav>
          <div className="dict-main">
            {shown.map(([title, rows]) => {
              const open = Boolean(needle) || !closed.has(title)
              return (
                <section key={title} id={slug(title)} className="card dict-sec">
                  <button type="button" className="dict-head" aria-expanded={open} onClick={() => toggle(title)} disabled={Boolean(needle)}>
                    <h3>{title}</h3><span className="muted">{rows.length} term{rows.length === 1 ? '' : 's'}</span><span className="dict-chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
                  </button>
                  {open && (
                    <dl className="dict">
                      {rows.map(([t, d]) => (<div key={t} className="dict-row"><dt><Marked text={t} needle={needle} /></dt><dd><Marked text={d} needle={needle} /></dd></div>))}
                    </dl>
                  )}
                </section>
              )
            })}
          </div>
        </div>
      )}
    </>
  )
}

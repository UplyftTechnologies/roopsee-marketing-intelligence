# Sharing Procurement data through Supabase

With sharing on, every computer sees the same procurement prices and the same confirmed or rejected links.

## Set up

1. Once per project: Supabase → **SQL Editor** → paste all of [`procurement-sync.sql`](procurement-sync.sql) → **Run** (if asked, "Run and enable RLS"),
   then run the check query at the end of the file.
2. On each computer: the key `PRICES_SUPABASE_KEY` in `.env`, the same one Price intelligence uses (see [price-sync.md](price-sync.md)).
   Nothing more is needed where price sharing already works. Restart the dashboard.
3. On the computer that already has procurement prices: open **Procurement**. They are uploaded by themselves.

## How it behaves

- Prices and choices are sent automatically, during a refresh and when the tab opens.
- Opening the tab fetches what others added; **Sync now** does it again.
- One computer reads the shops at a time. The lock lapses 5 minutes after that computer stops answering.
- An older reading never replaces a newer one. A choice made on an out-of-date screen is refused.
- Without a connection, downloaded prices can be viewed; refreshes and choices are refused.
- Until the SQL has been run, the tab keeps working on this computer only.
- Only the latest price of each product and shop is kept (no history).

## Test

`tests/price_sync/`: `npm run bridge` in one terminal, then `..\..\.venv\Scripts\python procurement_two_computers.py`.

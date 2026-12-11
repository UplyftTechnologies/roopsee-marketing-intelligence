# Merchant Center page: set-up

**Catalog & pricing → Merchant Center** has five tabs, named as in Merchant Center:

* **Traffic**: clicks, impressions and click rate by day, products, brands, categories, customer countries and product types, compared with the same number of days before.
* **Competitors**: your visibility trend, sellers similar to you and the top merchants of a category.
* **Popular products**: what shoppers buy on Google from all sellers, by week and category, with what you could add.
* **Pricing**: your price against Google's benchmark for the same product.
* **Product health**: approval status, issues, stock and click potential.

Competitors and Popular products are asked from Google when you open them (kept for 5 minutes), so they need a connection. The rest comes from the last sync.
Merchant Center's AI performance, Promotions and Audience tabs have no report in Google's API, so they are not here.

The dashboard only reads. It signs in to Google as a *service account* (a login for a program) whose key file stays on this computer. You do these steps once, on one computer.

You need: the Merchant Center account ID (the number at the top of Merchant Center), admin access to that account, and a Google Cloud account.

## 1. Google Cloud (console.cloud.google.com)

1. Choose a project, or create one (any name). Use one project for one Merchant Center account.
2. **APIs & Services → Library** → search **Merchant API** → **Enable**.
3. **IAM & Admin → Service Accounts → Create service account**. Give it a name such as `roopsee-dashboard`. It needs no project role: skip that step.
4. Open the new service account → **Keys → Add key → Create new key → JSON**. A file downloads. Google does not let you download it again.

If step 4 says key creation is disabled, your organisation blocks it: an organisation policy administrator has to turn off `iam.disableServiceAccountKeyCreation` for this project.

## 2. Merchant Center (merchants.google.com)

**Settings → Access and services → People and access → Add person**: paste the service account's email address (it ends in `.iam.gserviceaccount.com`), choose **Admin**, and add it.

## 3. This computer

1. Move the downloaded file into the dashboard's `data` folder and rename it `gmc-service-account.json`. That folder is not in git. Do not send the file to anyone or paste it into a chat.
2. Add to `.env` (digits only):

   ```
   GMC_ACCOUNT_ID=1234567890
   ```

   Optional: `GMC_SERVICE_ACCOUNT_FILE=` (a different place for the key) and `GMC_SINCE=2026-06-01` (first day to read; the default is 180 days ago).
3. Install the new package and restart: `python run.py --stop`, then `python run.py`.

## 4. Register the project (once)

Google requires the Cloud project to be tied to the Merchant Center account. Use your own or a team Google account, not the service account. Google treats that address as the developer contact, and it may send it an invitation to accept.

```
.venv\Scripts\python -m mi.cli gmc register you@yourcompany.com
```

(macOS or Linux: `.venv/bin/python -m mi.cli gmc register …`)

Wait about 5 minutes, then check:

```
.venv\Scripts\python -m mi.cli gmc check
```

Then open **Merchant Center** in the dashboard and press **Sync Merchant Center now**. After that it syncs with **Refresh dashboard**.

## If something fails

| Message | What to do |
|---|---|
| `Key file not found` | Check the name and place of the file in step 3. |
| `HTTP 401` | The project is not registered yet (step 4), or it was registered less than 5 minutes ago. |
| `HTTP 403` | The Merchant API is not enabled, or the service account was not added in Merchant Center with Admin access. |
| `ALREADY_REGISTERED` | This Cloud project is already registered. If it is registered to another Merchant Center account, use a different project. |

## What the numbers are

* Sources: the Merchant API reports `product_performance_view`, `product_view` and `price_competitiveness_product_view`. Product ids are the ids in the product feed: the Roopsee Product-ids, which Google writes in lower case. Photos, names and product types come from the catalogue.
* Price comparison and product health are what Google said at the latest sync; no history is kept.
* **Change** compares with the same number of days just before the chosen dates. It is hidden when the pulled data does not cover that whole earlier period.
* **Trending up / down** are ordered by the number of clicks gained or lost; the change is written as a percentage, or "Up from 0".
* **Popular products** photos appear only where the barcode matches your catalogue: Google sends none.
* Dates are in the Merchant Center account's time zone. Each sync re-reads the last 7 days, because recent numbers can still change.

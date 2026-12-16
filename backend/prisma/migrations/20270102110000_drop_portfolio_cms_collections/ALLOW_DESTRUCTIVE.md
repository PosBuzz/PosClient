# Why this migration may drop tables

`20270102110000_drop_portfolio_cms_collections` drops six tables: `portfolio_solutions`, `portfolio_features`,
`portfolio_pricing_plans`, `portfolio_faqs`, `portfolio_testimonials` and `portfolio_demo_products`.

- **What the data was:** marketing-site content (copy, prices, quotes and demo products) edited in the admin app. The
  redesigned site (D-146 in `docs/SYSTEM.md`) keeps its page copy in the portfolio app and no longer reads any of it. Nothing
  else in the backend or the apps reads these tables.
- **Why there is no data migration:** the content was deliberately retired (it held old claims such as offline selling,
  USD prices and testimonials), so there is nothing to carry over. `portfolio_settings` and `portfolio_leads` are untouched.
- **Recovery:** every deploy takes a `pg_dump` first (`/opt/posbuzz/predeploy/` for production, last 5), and nightly
  encrypted backups go to R2 (`docs/OPERATIONS.md`). Restoring the dump brings the six tables back; the code that used them is in git history.

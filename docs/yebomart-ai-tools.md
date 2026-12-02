# YeboMart business tools — 2 December 2026

YeboMart owns authorization, tool definitions, execution and business records. Shared Yebo AI generates one bounded model turn at a time through `/api/v1/yebomart/turn`, authenticated by YeboMart’s product key. It never connects directly to YeboMart’s database. The browser cannot supply a shop scope or a tool call.

The registered catalogue has **38 tools**. `/api/ai/tools` shows only tools enabled for the signed-in business’s workspace. The AI assistant shows the records/tools checked for each answer. Tool calls enforce workspace modules again during execution. Staff/kitchen restrictions remain enforced by existing API authentication. Tool output is bounded, explicitly marks truncation and strips credential fields.

Inventory tools cover product search, exact barcode lookup, product details/categories, stock value and missing cost evidence, per-product low-stock points, sales-velocity restocking and days of cover, stock movement history, slow-moving stock, ABC revenue prioritization, margins, linked suppliers, incoming purchase orders, and reviewed stock receipt/correction drafts.

The other tools read sales/product/category/staff reports, receipts, customer accounts, supplier ledgers, expenses, current and historical tills/Z reports, returns, team permissions, restaurant orders/reports, and setup readiness.

Stock drafts return a server-created link/state for the existing Stock screen. Draft creation does not write inventory or move money. Receipt quantities are required; adjustment deltas must be nonzero and cannot make current stock negative. The user reviews and confirms through the existing validated API. There is no arbitrary SQL tool, provider-payment tool, publish/send tool, or automatic stock mutation.

## Research behind the selection

- [Shopify inventory reports](https://help.shopify.com/en/manual/reports-and-analytics/shopify-reports/report-types/default-reports/inventory-reports): inventory value, stock availability and ABC prioritization. YeboMart’s ABC tool deliberately uses its own selected period and net accounting evidence rather than claiming the same calculation/time window as Shopify.
- [Shopify product inventory analytics](https://help.shopify.com/en/manual/products/analytics): stock cover and sell-through inform restocking decisions. YeboMart reuses its existing recorded-sales velocity service; it does not invent forecasts for unsold products.
- [Lightspeed reporting](https://x-series-support.lightspeedhq.com/hc/en-us/articles/25534093525915-Basic-and-advanced-reporting-in-Retail-POS-X-Series): product/category/staff reports, customer credit, inventory replenishment/performance and cash-up are practical owner workflows.
- [Lightspeed replenishment](https://x-series-support.lightspeedhq.com/hc/en-us/articles/25534149698587-Using-the-inventory-replenishment-report): combine stock, demand and supplier information before ordering.

## Evidence and limits

Tools reuse existing service methods or statically registered read-only GET handlers. They never invoke writable controllers. Reporting uses existing return/VAT/cost accounting, with exact business-local start bounds for AI requests. Unknown ingredient costs remain unknown; stock retail value and potential markup are not earned profit. Reorder estimates use completed gross sale quantities and explicitly disclose that return quantities are excluded. Slow-stock analysis excludes items under seven days old and states its sales-history limits.

The AI call must use actual tool results before returning a business answer. Empty, malformed or failed calls remain errors. Billing settlement occurs only after a successful result; no canned answer or alternate provider is substituted. Tool reads cannot establish physical stock, scanner pairing, printer compatibility, cash counting, card settlement or external message delivery.

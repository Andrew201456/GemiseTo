# GemiseTo
Greek-language map-first fuel price comparison.

## Deployment
Connect this repository to Cloudflare Workers Builds; deploy with `npx wrangler deploy`. Local development: `npx wrangler dev`.

## Data: manual Ministry imports only
Fuel-price data is served exclusively from independently supplied Ministry / Παρατηρητήριο Τιμών Υγρών Καυσίμων snapshots in `public/official-diesel-20261203.json` and optional `public/official-prices.json`. Future imports should preserve the original declaration timestamps and exact fuel grades, use `manualOfficial: true`, the official source label, a `manualDate` or `capturedAt`, and normalized station rows with prices and products. Do not copy data from FuelDaddy or other unauthorized third-party services. The Worker does not make upstream fuel-price requests, read old provider caches, or substitute one fuel grade for another. Missing grades remain unavailable. Local official HTML (95) or normalized official JSON imports are browser-only and last until page reload. Historical repository assets are not used as price sources. The scheduled external feed workflow has been removed. No automatic fuel-price refresh is enabled. Station coordinates must be independently verified; unknown locations are displayed only in the list. Map attribution remains in place. Optional Google Maps Embed configuration is independent of fuel data.

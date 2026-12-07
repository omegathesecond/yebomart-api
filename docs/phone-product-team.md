# Phone product capture and product-team accounts

The product team can add shared catalogue identities from a clear front photo and a separate photo wherever the barcode is. The existing Yebo AI visual classification endpoint reads product name/variant, brand, printed pack size, category and barcode from both originals. The existing private worker cleans only the front photograph. No shop inventory, price or stock is created by this workflow.

`CATALOGUE_COLLECTOR` is an internal account role, separate from shop staff. Each member can upload and read only their own captures, confirm the short identity draft and track processing, review and publication. Existing ADMIN/SUPER_ADMIN reviewers publish or return submitted captures. Only SUPER_ADMIN provisions or disables collector accounts. Roles and activation are read from the account on every protected request, including profile access. Collector tokens cannot access existing shop administration, catalogue writes or shop APIs.

## Release order

1. Apply `prisma/migrations/20261207120000_phone_product_team/migration.sql` using the verified target database's schema runner before routing this API revision. This is an additive schema change plus a nullable shop scope for team-owned captures. Existing captures retain their shop scope. A CHECK constraint requires exactly one owning scope; the partial unique index prevents concurrent pending submissions for one GTIN.
2. Deploy this API. Preserve all existing runtime secrets, environment, service-account and database-network configuration. No new secret or environment variable is introduced. The existing capture scheduler, private storage bucket, worker and Yebo AI bindings are reused. Team keys use the worker's existing `captures/<scope>/<id>/original.<ext>` contract.
3. Deploy the companion admin application and shop-app sign-in link. The phone entry is `/capture` on the admin application. SUPER_ADMIN account management is `/product-team`.
4. Sign in with a real team account and check a real package on the intended phone. Confirm the front/wherever-the-barcode-is camera flow, readable OCR/classification, draft review, admin publication and shared catalogue lookup. Local test fixtures do not establish real-camera or real-provider accuracy.

There are no automatic production migrations. Fetch canonical credentials and verify the service/domain/runtime identity at release time; do not infer a current database host from historical notes. No compatibility aliases or alternate authentication scheme were added.

## Recovery and attribution

Both originals have immutable hashes and actor attribution. Upload retries reuse the capture ID and exact bytes; changed bytes or another member are rejected. The UI saves a per-account photo draft in IndexedDB before advancing and clears it only after an acknowledged pair upload. Dependency failures remain visible, with bounded background processing retries. A failed OCR call cannot turn into invented product details or a successful draft. Unclear printed digits must be corrected; GTIN check digits are validated before submission.

Photo content, AI evidence and warnings remain available through review. A collector must explicitly confirm details; returned products retain the reviewer's current correction reason. Submission, return and approval serialize on the capture row. Duplicate catalogue identities cannot overwrite an existing reviewed record. Both originals remain private; publication uses the reviewed identity and cleaned image.

## Verification

The migration was applied to a disposable local PostgreSQL database created from the prior main schema. `integration/product-team.test.ts` covers roles, deactivation, actor isolation, multipart validation, immutable retries, two distinct image payloads, brands/variants/multipacks, dependency failure, required confirmation, duplicate races, return/resubmit and publication without shop inventory changes. Provider boundaries are mocked; no live cloud storage or AI writes are made by these tests.

Run with the existing opt-in local database harness:

```sh
CREDIT_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55991/credit_test npm run test:postgres -- integration/product-team.test.ts integration/product-capture.test.ts integration/barcode-catalogue.test.ts
npm test
npm run build
```

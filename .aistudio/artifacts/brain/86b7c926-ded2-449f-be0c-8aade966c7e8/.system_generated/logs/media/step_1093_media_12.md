# Security Specification & Payload-First TDD — Tarek Hisab

## 1. Data Invariants
1. **Master Gate & Role Isolation**:
   - Only `super_admin`, `tarek`, and `shopkeeper` roles exist.
   - `super_admin` is rooted in the verified bootstrap email (`aspsbazar@gmail.com` with `email_verified == true`) or an active `users/{uid}` document with `role == 'super_admin'`.
   - `shopkeeper` users are strictly bound to their assigned `shopId` (`users/{uid}.shopId`). They can never read, list, create, or modify data belonging to any other `shopId`.
2. **No Self-Assigned Privilege Escalation**:
   - Users cannot create or update their own `users/{uid}` document to set `role: 'super_admin'` or change their `shopId` or `status`.
   - Claiming a `users/{uid}` profile via Google Sign-In requires a valid, unclaimed `invites/{inviteId}` document whose `email`, `role`, and `shopId` match identically, with `request.auth.token.email_verified == true`.
3. **Shop Existence & Active Status**:
   - Every `transactions`, `cash_receipts`, `transaction_requests`, and `payment_submissions` record must reference an existing `shops/{shopId}` document.
4. **Financial & Temporal Integrity**:
   - All `amount` fields must be positive numbers (`> 0`).
   - All `createdAt` and `updatedAt` timestamps must equal `request.time`.
   - `createdAt` and owner/creator IDs (`createdBy`, `submittedBy`, `shopId` on financial records) are immutable after creation.
   - Terminal states on `transaction_requests` (`approved`, `rejected`) cannot be re-opened or approved twice.
   - Cancelled `transactions` and `cash_receipts` cannot be un-cancelled or edited back to active (`soft cancellation` lock).
5. **Audit Log Immutability & PII Isolation**:
   - `audit_logs` are append-only (`create` allowed for authorized actors with `userId == request.auth.uid`, `update` and `delete` strictly forbidden for everyone including Super Admin). Only Super Admin can read `audit_logs`.
   - `users` PII (`email`, `phone`) can only be read by the document owner or Super Admin.
6. **Unique Transaction IDs**:
   - `trx_refs/{trxKey}` enforces unique non-empty `trxId` at the database level via `allow create` (cannot overwrite existing keys).

## 2. The "Dirty Dozen" Attack Payloads (All Must Return `PERMISSION_DENIED`)
1. **Self-Admin Escalation**: Authenticated shopkeeper writes `users/{myUid}` with `{ role: 'super_admin', status: 'active' }`.
2. **Email Spoofing Attack**: Unauthenticated or unverified token (`email_verified: false`, `email: 'aspsbazar@gmail.com'`) attempts to read `shops` or `transactions`.
3. **Cross-Shop Request Injection**: Shopkeeper assigned to `shop_A` submits a `transaction_requests` doc with `shopId: 'shop_B'`.
4. **Cross-Shop Query Scraping**: Shopkeeper assigned to `shop_A` runs `list` on `transactions` without `where('shopId', '==', 'shop_A')` or targeting `shop_B`.
5. **Shopkeeper Direct Transaction Creation**: Shopkeeper tries to write directly to `transactions/{id}` bypassing `transaction_requests`.
6. **Shopkeeper Self-Approval**: Shopkeeper updates `transaction_requests/{id}` setting `status: 'approved'`.
7. **Duplicate Approval / Terminal State Reopen**: Modifying a `transaction_requests` doc whose `status` is already `'approved'`.
8. **Tarek Unauthorized Edit**: Agent Tarek attempts to edit or cancel a finalized `transactions/{id}` doc when `settings/app_config.allowTarekEditTransactions` is `false`.
9. **Shadow Field / Ghost Field Injection**: Creating a `transaction_requests` doc with an extra ghost field `{ isVerified: true }` or `{ approvedBy: 'hacker' }`.
10. **ID Poisoning / Resource Exhaustion**: Writing a `shops/{id}` or `transactions/{id}` doc with a 2KB document ID or invalid characters (`../admin`).
11. **Timestamp Forgery**: Creating a `transactions` or `transaction_requests` doc with a backdated client `createdAt` instead of `serverTimestamp()` (`request.time`).
12. **Audit Log Tampering**: Any user (even Super Admin) attempting to `update` or `delete` an existing `audit_logs/{logId}` entry.

## 3. Verification Checklist (`firestore.rules.test.ts`)
All 12 Dirty Dozen payloads are covered in `firestore.rules.test.ts` along with legitimate RBAC flows for Super Admin, Tarek, and Shopkeepers.

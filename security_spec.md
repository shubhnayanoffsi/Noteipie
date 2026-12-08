# Firestore Security Specification (Phase 0 — Payload-First TDD)

## 1. Data Invariants
1. Every document under `/users/{userId}` belongs strictly to the verified authenticated user whose `request.auth.uid == userId`.
2. Subcollections (`/users/{userId}/settings/{settingId}` and `/users/{userId}/notes/{noteId}`) enforce a Master Gate check verifying that the parent `/users/{userId}` document exists and its `ownerUid == request.auth.uid`.
3. Every write enforces strict key allowlists (`hasAll` + `hasOnly` on create; `affectedKeys().hasOnly(...)` on update), strict types, explicit `.size()` bounds on every string, ID regex guards (`^[a-zA-Z0-9_\-]+$`), immutable `ownerUid` and `createdAt`, and server-enforced timestamps (`request.time`).
4. No PII (`email`, `phone`, `address`) is stored in Firestore documents, and all reads (`get` and `list`) require verified ownership.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated Read**: `GET /users/u1/notes/n1` with `auth = null`.
2. **Unverified Email Write**: `CREATE /users/u1` with `auth.uid = 'u1'`, `email_verified = false`.
3. **Cross-User Spoofed Owner**: `CREATE /users/u1/notes/n1` as `auth.uid = 'u2'` setting `ownerUid: 'u1'`.
4. **Mismatched Owner Field**: `CREATE /users/u1/notes/n1` as `auth.uid = 'u1'` setting `ownerUid: 'u2'`.
5. **Orphan Subcollection Write (No Parent Master Gate)**: `CREATE /users/u1/notes/n1` before `/users/u1` exists.
6. **Shadow / Ghost Field Injection**: `CREATE /users/u1/settings/config` including extra field `isAdmin: true`.
7. **ID Poisoning Attack**: `CREATE /users/u1/notes/../../../evil$id` or 200-char document ID.
8. **Client-Forged Timestamp**: `CREATE /users/u1/notes/n1` with client-supplied past timestamp `createdAt != request.time`.
9. **Immutable Field Mutation**: `UPDATE /users/u1/settings/config` attempting to alter `ownerUid` or `createdAt`.
10. **Value Poisoning / Type Confusion**: `UPDATE /users/u1/settings/config` setting `multimodalAgentMd: 12345` (number instead of string) or exceeding 400,000 chars.
11. **Unauthorized List Scraping**: `LIST /users/u1/notes` executed by `auth.uid = 'u2'`.
12. **Arbitrary Unknown Collection Write**: `CREATE /randomCollection/doc1` (blocked by global default-deny catch-all).

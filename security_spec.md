# Security Specification & Payload-First TDD — Prob QG Firestore

## 1. Data Invariants
1. **Strict Owner Isolation (PII & Workspace)**: Every user document `/users/{userId}` and its subcollections (`/users/{userId}/settings/{settingId}`, `/users/{userId}/simulationBets/{betId}`) may only be read, queried, written, or deleted when `request.auth != null`, `request.auth.token.email_verified == true`, and `request.auth.uid == userId == resource/incoming.ownerId`.
2. **Master Gate Parent Link**: No `settings` or `simulationBets` subcollection document can be created or updated unless the parent `/users/{userId}` profile document exists and is owned by `request.auth.uid`.
3. **Immutable Ownership & Timestamps**: `ownerId`, `betId` (for simulation bets), and `createdAt` cannot be modified after creation. Both `createdAt` (on create) and `updatedAt` (on create and update) MUST equal `request.time`.
4. **Terminal State Locking**: Once a `SimulationBet` transitions from `PENDING` to `WON` or `LOST`, no subsequent update may mutate its settled payout, stake, status, or selection. (Clearing history deletes the document via `allow delete: if isOwner(userId)`.)
5. **Strict Schema & Bounds**: All IDs match `^[a-zA-Z0-9_-]+$` (`<= 128` chars), all strings enforce explicit `.size()` bounds, `enabledFormats` is bounded (`<= 14`), `selection` is bounded (`1..8` numeric entries), `stakeScalePct` is bounded (`0..100`), `bankroll` is bounded (`50..10000000`, default `200`), optional `outcomeReason` / `outcomeLesson` are bounded (`<= 600`), and `hasAll` / `hasOnly` reject any shadow/ghost or retired field (`pmuPool` disallowed in incoming writes).

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Read/Write**: Reading `/users/uid1/simulationBets/b1` with `auth == null` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Creating `/users/uid1` with `email_verified: false` -> `PERMISSION_DENIED`.
3. **Cross-Tenant Read (PII Leak)**: `uid2` reading `/users/uid1` -> `PERMISSION_DENIED`.
4. **Identity Spoofing on Create**: `uid1` creating `/users/uid1/simulationBets/b1` with `ownerId: "uid2"` -> `PERMISSION_DENIED`.
5. **Shadow / Ghost Field Injection**: Creating `UserProfile` with extra field `isAdmin: true` or `role: "admin"` -> `PERMISSION_DENIED`.
6. **ID Poisoning / Path Traversal**: Creating `/users/uid1/simulationBets/bad$id` or 1.5KB ID string -> `PERMISSION_DENIED`.
7. **Timestamp Forgery**: Creating `EngineSettings` with client-forged `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time` -> `PERMISSION_DENIED`.
8. **Immortal Field Mutation**: Updating `SimulationBet` to change `ownerId` or `createdAt` -> `PERMISSION_DENIED`.
9. **Terminal State Tampering**: Updating an already `LOST` bet back to `WON` with `payoutReturn: 9999` -> `PERMISSION_DENIED`.
10. **Type & Value Poisoning**: Setting `stake: -50` or `stake: "100"` or `raceKey: "INVALID"` -> `PERMISSION_DENIED`.
11. **Unbounded Array Exhaustion**: Setting `selection: [1,2,3,4,5,6,7,8,9,10]` (`> 8` elements) or `enabledFormats` with 20 entries -> `PERMISSION_DENIED`.
12. **Blanket List Query Scraping**: Listing `/users` or `/users/uid2/simulationBets` as `uid1` -> `PERMISSION_DENIED`.

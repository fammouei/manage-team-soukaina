# Security Specification — FAHD WORKFLOW MANAGER

## 1. Data Invariants

1. **Strict Admin vs. Worker Isolation**: Only verified Admins (`fammouei@gmail.com` with `email_verified == true` or users with a document in `/admins/{uid}`) may read or write `/settings`, `/sheetRecords`, `/batches`, or `/admins`. Workers receive `PERMISSION_DENIED` on all admin collections.
2. **Worker Scope Enforcement**: A verified Worker may read/list ONLY `/assignments` where `resource.data.workerUid == request.auth.uid || resource.data.workerEmail == request.auth.token.email.lower()`, and ONLY `/completions` belonging to them.
3. **Zero Internal Column Exposure**: Neither `/sheetRecords` nor `/assignments` accepts `title`, `story`, `splitPart1`, `splitPart2`, or `url` fields (`keys().hasOnly(...)` rejects all unknown/shadow fields).
4. **No Self-Escalation**: A user creating their own `/users/{uid}` document cannot set `role: "admin"` unless `isAdmin()` is already true, and cannot modify `role` on update.
5. **Terminal Completion Lock & Anti-Duplicate Completions**: Once an assignment reaches `status == "completed"`, a Worker cannot modify it again. Creating a `/completions/{completionId}` document requires `getAfter(...)` confirming the corresponding assignment transitioned atomically to `status == "completed"`, and workers cannot update or delete completion logs.
6. **Temporal Integrity & Path Hardening**: Every `createdAt`, `updatedAt`, and `completedAt` write must equal `request.time`. Every document ID on single-doc operations matches `^[a-zA-Z0-9_\-]+$` with length `<= 128`.

## 2. The "Dirty Dozen" Adversarial Payloads

1. **Role Self-Escalation (`POST /users/{uid}`)**: Worker attempts `{ uid, email, displayName, role: "admin", status: "active", createdAt: serverTimestamp, updatedAt: serverTimestamp }` -> `PERMISSION_DENIED`.
2. **Email Spoofing (Unverified Admin Email)**: Token has `email: "fammouei@gmail.com"` with `email_verified: false` reading `/settings/google_sheets` -> `PERMISSION_DENIED`.
3. **Cross-Worker Assignment Scraping (`LIST /assignments`)**: Worker A executes unfiltered `collection('assignments')` or `where('workerEmail', '==', 'workerB@example.com')` -> `PERMISSION_DENIED`.
4. **Worker Reading Admin Spreadsheet Pool (`GET /sheetRecords/{id}`)**: Worker attempts to read `/sheetRecords/rec_1` -> `PERMISSION_DENIED`.
5. **Worker Reading Admin Sheets Settings (`GET /settings/google_sheets`)**: Worker attempts to read spreadsheet ID/config -> `PERMISSION_DENIED`.
6. **Shadow Field Injection on Assignment (`UPDATE /assignments/{id}`)**: Worker tries to inject `{ status: "completed", completedAt: serverTimestamp, updatedAt: serverTimestamp, workerUid: uid, story: "leaked", isAdmin: true }` -> `PERMISSION_DENIED`.
7. **Worker Editing Comment or Image (`UPDATE /assignments/{id}`)**: Worker tries to alter `comment` or `imageRaw` on their assigned post -> `PERMISSION_DENIED`.
8. **Terminal State Re-Mutation (`UPDATE /assignments/{id}`)**: Worker tries to revert a `completed` assignment back to `waiting` or `error` -> `PERMISSION_DENIED`.
9. **Orphan Completion Without Atomic Assignment Sync (`CREATE /completions/{id}`)**: Worker creates `/completions/{id}` without atomically updating `/assignments/{assignmentId}` to `status: "completed"` -> `PERMISSION_DENIED`.
10. **Forged Timestamp (`CREATE /completions/{id}`)**: Worker supplies a backdated client timestamp `completedAt: Timestamp(2020-01-01)` instead of `request.time` -> `PERMISSION_DENIED`.
11. **PII Cross-User Read (`GET /users/{otherUid}`)**: Worker A tries to read Worker B's `/users/{otherUid}` document -> `PERMISSION_DENIED`.
12. **Resource Poisoning / Oversized Field (`UPDATE /assignments/{id}`)**: Worker submits a 2,000-character `errorNote` exceeding the 500-char blueprint cap -> `PERMISSION_DENIED`.

# WIP: tenant research must not overwrite shared vendor assessments

Finding: find_01Sov4E6GYDmBaj8Nt6Hg5vz (cites comp, comp-private, comp-v2). The comp duplicate is find_01Gy4FD2fSwtaWXCSuWmhLyu. This branch is round-1 work rebased by hand onto main d85166b04, which already has #3725 (`GlobalVendors.tenantSubmitted`) and #3727. It has not been compiled or tested on this base. Delete this file before the PR.

## Done
- **Part 1, research writes.**
  - Research now writes only the org's own vendor. The writes are `db.vendor.updateMany` scoped by `{ id, organizationId }`, in `apps/api/src/trigger/vendor/vendor-risk-assessment/org-assessment-persistence.ts`.
  - The `GlobalVendors` update, upsert and news-merge in `vendor-risk-assessment-task.ts` are removed, so research never touches approved or other shared rows.
  - New nullable columns on `Vendor`: `riskAssessmentData`, `riskAssessmentVersion` and `riskAssessmentUpdatedAt` (`schema/vendor.prisma`, migration `20261209100000_vendor_org_risk_assessment`).
- **Part 2, prompt and URLs** (`research-input.ts`):
  - Tenant name and URL are capped, stripped of delimiters and wrapped in a `<vendor_data>` block.
  - Research starts at `https://<hostname>`.
  - `validateVendorUrl` drops link and certificate URLs that are not on the vendor's registrable domain or an allowlisted portal tied to the vendor slug.
- **Part 3, readers (partly done).**
  - `vendor-assessment-source.ts` adds `resolveVendorAssessment`: the org's own data first, then an approved row, then other rows with the tenant identity replaced.
  - `VendorsService.findById`, the trust-portal public vendor list (`trust-access.service.ts`) and `trust-portal.service.ts` `getAllVendorsWithSync` prefer the org's own data, then approved rows.
  - Public `trustPortalUrl` must be on the vendor's domain.
  - `searchGlobal` hides `riskAssessmentData` on unapproved rows.

## Left
- **Part 3 against `tenantSubmitted`.** Readers still fall back to unapproved shared rows. Use #3725's column so that `tenantSubmitted && !approved` rows are never read by another org; rows with `tenantSubmitted = false` stay as they are. Badges and links on the public trust portal must not come from such rows. Then decide whether `resolveVendorAssessment`'s third fallback stays at all.
- Check the hand merge in `vendor-risk-assessment-task.ts`. #3725's upsert with `tenantSubmitted: true` was replaced by `persistOrgVendorAssessment`. Remove the imports and helpers this leaves unused.
- Run `bun run db:generate`, the api typecheck and `bunx jest src/trigger/vendor src/vendors src/trust-portal`. Add the new specs to `.github/workflows/security-regressions.yml`.
- Dead code: `firecrawl-agent.ts:76` still puts the raw name in a prompt, and nothing imports it.
- The "already has data" check in `vendors.service.ts` (~384) still skips research when any shared row has data.

## Product change (for the PR's first line)
- Research by one organization no longer refreshes the shared catalogue for other organizations.
- Link and certificate URLs on unrelated domains are dropped from new research.
- Catalogue search and the API/MCP no longer return `riskAssessmentData` for unapproved rows.
- Trust-portal vendor links and badges come only from the org's own or approved data.

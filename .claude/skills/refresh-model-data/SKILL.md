---
name: refresh-model-data
description: Refreshes AWS Bedrock / Azure Foundry / GCP Vertex AI model availability, lifecycle, and retirement data for the cloud-model-support project by re-scraping each vendor's official docs, builds a new index-new.html, then promotes it: the previous index.html is renamed to index-old.html and index-new.html is renamed to index.html. Use this whenever the user asks to refresh, update, sync, or regenerate the model data or the page for this repo, wants to check whether new models were released or old ones retired, or wants the page updated -- even if they just say "check for updates" or "refresh the data" without naming the skill. Only applies inside the cloud-model-support repo (the one with index.html and the *-model-*.json files at its root).
---

> **同步提示**：本项目同时在 `.trae/rules/refresh-model-data.md` 维护了一份面向 Trae IDE 的 rule。若本 SKILL 中的 i18n 约定、脚本路径、刷新流程或安全校验规则发生变更，请同步更新 `.trae/rules/refresh-model-data.md`，确保两者保持一致。

# Refresh cloud-model-support's model data

This produces:

- **`index-new.html`** built next to the existing `index.html`. Every step below scrapes a vendor doc page whose structure could have silently changed since last time, so all edits land in this new file first and get diffed against the original before anything is promoted.
- Once the diff report is generated (see "Final report" below), the skill **promotes it automatically**: the existing `index.html` is renamed to `index-old.html` (overwriting any previous `index-old.html`), then `index-new.html` is renamed to `index.html`. This keeps the previous version around as a one-generation backup while `index.html` always ends the run holding the freshly scraped data.
- Refreshed copies of the per-provider auxiliary files at the repo root (`vertex.json`, `vertex-model-retirement.json`, `aws-model-retirement.json`, `aws-model-runtime&mantle.json`, `azure-model-openai-ava.json`, `azure-model-others-ava.json`, `azure-model-retirement.json`). These ARE overwritten in place -- they're raw scrape outputs, not the deployed page.
- A summary report of what actually changed.

**Read `README.md` at the repo root first** if you haven't already this session. It documents the full pipeline, the exact source URL for every file, and the JSON schema `index.html`'s embedded data uses (`caps`, `s` bitmasks, `lifecycle`/`retirementDate`/`replacement`/`offer`/`api`). This file tells you *the order of operations* and hands you scripts for the risky parts; README.md is *the schema reference* -- don't duplicate its field tables from memory, go read it.

## Tooling in this skill

- `scripts/fetch_doc.sh <url> <out-file>` -- fetches a page via `curl` with a browser User-Agent. Use this instead of WebFetch for every vendor doc page: WebFetch has failed with "Unable to verify if domain is safe" on `docs.aws.amazon.com` and `docs.cloud.google.com` in past runs. curl has no such gate.
- `scripts/extract_tables.js <html-file> [--index N]` -- pulls every `<table>` out of a fetched page into plain-text rows, tagged with the nearest heading. Run without `--index` first to see how many tables there are and what their headers look like; run with `--index N` to dump one table's full rows once you know which one you need.
- `scripts/apply_update.js` -- the only thing allowed to touch `index.html`'s embedded data. See "Applying changes" below.
- `scripts/build_azure_models.js` -- converts `azure-model-openai-ava.json` + `azure-model-others-ava.json` (+ optionally `azure-model-retirement.json`) into the `azure.models[]`/`azure.groups` shape `apply_update.js replace-models` expects. See Phase 3 below -- read its header comment before using it, there are several non-obvious dedup/inference rules baked in.
- `build-gcp-data-residency.js` (repo root) -- parses the saved GCP *Data residency* doc page (Google models / partner model support / open model support tables) into `gcp-data-residency.json`, mapping each doc row to catalog model ids. Throws on an unrecognised column or non-tick cell (= page layout changed). See Phase 1 step 5.
- `update-gcp.js` (repo root) -- a low-token, single-command alternative for the GCP phase's merge+tag+diff steps. Reads `vertex_new.json` + `vertex-model-retirement.json` + `gcp-data-residency.json` + `index.html`, applies the lifecycle heuristic, tags data residency (`dr`/`drScopes`), rewrites the footer `note`, splices the gcp block in place, and writes `diffs/refresh-diff-<date>.txt`, printing only a short summary to stderr (including unmatched residency rows and any missing `drScopeZh` names). See "Token efficiency" below before deciding whether to use it or the standard `apply_update.js` chain.

## Token efficiency (read this before any run -- this skill can burn a lot of tokens)

This skill's token cost is **proportional to how much raw data you pull into the model context, not to the number of HTTP probes** (the ~10000 GCP regional probes cost zero tokens -- they're network calls made by python). The big files are the danger: `vertex_all_models.json` is ~5 MB (**~1.27 M tokens** if read in full), `index.html` is ~250 KB (~64 K tokens), `vertex.json` ~60 KB (~16 K tokens). One careless `Read` of the catalog dump costs more than everything else in the run combined. Practices that keep a run cheap:

1. **Never `Read` `vertex_all_models.json` (or any multi-MB scrape) into context.** Operate on it only through `node -e` / a script that extracts an aggregate (entry count, the *names* of added models) and prints just that. You need the 5-line answer, not the 5 MB file.
2. **Prefer one consolidating script over many inline `node -e` steps.** Every inline step prints intermediate results that the next step then re-reads, and each tool round-trip re-sends the whole conversation. `update-gcp.js` exists precisely to collapse the GCP "tag → splice → diff" sequence into one invocation whose entire output is a 4-line stderr summary. Same for AWS/Azure: batch the scrape→build→apply into as few script calls as you can, and let scripts print summaries, not data.
3. **Don't poll a long-running background probe with repeated `sleep`+`tail`.** The harness notifies you when a background task finishes; each manual poll is a full conversation round-trip. Launch it, then wait for the completion notification (or one long wait) instead of checking every minute.
4. **Write non-trivial JS to a `.js` file and `node file.js`, don't inline it with `node -e`.** Windows quoting/escaping (`\\`, `"`) makes inline one-liners error-prone; a failed `node -e` means rewriting the whole command (and re-sending it) -- a file is written once and re-run cheaply.
5. **Use `--dry-run` / summary output where a script offers it**, and read only the summary unless something looks wrong.

`update-gcp.js` vs the standard `apply_update.js` chain: `update-gcp.js` edits `index.html` **in place** and skips the `index-new.html` → review → promote safety flow (it's intended for a trusted, already-verified `vertex_new.json`). Its output has been verified byte-identical to what the standard flow produces. Use it when token budget matters and you've already sanity-checked the probe output; use `apply_update.js replace-from-provider` + `patch` + `diff` (below) when you want the reviewable `index-new.html` artifact and the structural diff as a separate gated step. The two are interchangeable on data -- pick per run.

**`/tmp` paths and Windows.** The examples below write scratch files to `/tmp/...`. That's fine on macOS/Linux, and on Windows *as long as the file only moves between bash and node* (they agree on `/tmp`). But **never hand a `/tmp` path to `python` on Windows** -- native-Windows python resolves `/tmp` to a different directory than bash/node do, so a file bash/node wrote to `/tmp/x.json` is `FileNotFoundError` when python reads `--catalog-file /tmp/x.json`. Use a relative, repo-local path (e.g. `mini-catalog.json`) for anything python reads. Also: the ~5 MB `vertex_all_models.json` contains non-ASCII that python's default Windows codec (gbk) rejects -- parse it with `node`, or `open(..., encoding="utf-8")` if you must use python.

**The page's i18n / top-nav / presentation code is NOT scraped data -- `apply_update.js` preserves it, don't hand-edit the data line.** `index.html` carries hand-written features that live *outside* the `<script id="data">` blob:

- The English/中文 language toggle (`#langToggle`, the `I18N` dictionary, `t()`/`applyLang()`, all `data-i18n`/`data-i18n-ph`/`data-i18n-aria` attributes on static nodes).
- The top-right floating control bar: a single `.ctlbar` container (rounded, `backdrop-filter` blur) that wraps the three controls -- 首页/Home link to `https://www.cloudproduct.top/`, `#langToggle`, `#themeToggle`. (These used to be three independent `position:fixed` elements; they are now children of `.ctlbar`.)
- The presentation layer in `<style>` and `<head>`: the Google Fonts `<link>` (Sora / Manrope / JetBrains Mono, with `display=swap` + system-stack fallback), the font CSS variables (`--font-display`/`--font-body`/`--font-mono`), and the **semantic status-color palette** (`--c-info`/`--c-warn`/`--c-danger`/`--c-ok`/`--c-accent2`, defined per-theme in `:root` and `html.light`).
- The theme toggle handler calls `render()` after flipping the theme so status colors (offer/lifecycle/API badges, compare-section accents) are re-resolved from the now-current CSS variables via `statusColors()`/`cssVar()`. Those badge colors are **not** hardcoded in the JS anymore -- don't reintroduce `#3fb950`/`#bc8cff`-style literals when editing.
- Models with an empty region matrix (`s: {}`) — emitted by `build_azure_models.js` with a `note` explaining "no data on this page" — are **shown** in the By Model / Full Matrix views (the model filter keeps `Object.keys(mo.s).length===0` entries and `noteTag(mo)` renders the note under the name); they still don't appear in By Region / Compare Regions, which filter on region availability. Keep that split in mind if you ever touch `render()`'s view filters.

Every `apply_update.js` subcommand (`replace-models` / `replace-from-provider` / `patch`) only splices the single data line via `html.slice(0, dataStart) + JSON.stringify(data) + html.slice(dataEnd)` -- it never rewrites the markup, styles, or logic around it, so all of this survives a refresh untouched (verified: `lang-toggle`/`home-link`/`I18N`/`首页`/`t("headTitle")` counts are identical before and after `patch` and `replace-from-provider`, and `validate` passes). Three corollaries:

- **Never fix or translate a UI string by editing the embedded JSON's `subtitle`/`caps[].full`/`note`/`offer.detail` fields.** Those are presentation strings that refresh deliberately leaves alone (they're "hand-tuned presentation data" per `apply_update.js`'s own contract), but they are *data*, re-derived by `build_vertex_matrix.py` and the scrape phases, so editing them in the blob is both the wrong layer and not durable. **Data text stays English in the JSON blob.** Translations for provider-specific data-driven copy live in the inline JS's `PROVIDER_ZH` map:
  - `subtitle` → `providerSubtitle()`
  - `note` → `providerNote()`
  - `caps[].full` tooltip text → `capFullZh(capKey)`
  - `capDefGroups` item descriptions → `capDefFullZh(label, full, title)`
  - `capDefGroups` titles (Azure, GCP) → `capDefTitleZh(title)`
  - `capDefGroups` item labels (optional; GCP translates `Region`/`Data residency` only) → `PROVIDER_ZH[id].capDefLabel["<title>.<label>"]` via `capDefLabelZh(label, title)`; labels without an entry are shown as-is
  - GCP data residency scope names (`drScopes[].name`, e.g. "Singapore") → `PROVIDER_ZH.gcp.drScopeZh` via `drName(code)`; the UI strings (`lblDr`, `optDrAny`, `tagDr`, `drNone`, `tipDr`, `tipDrNone`) live in `I18N`. A newly published scope has no zh name until added -- `update-gcp.js` prints a `[!] drScopeZh` line listing them.
  
  Generic UI text still belongs in the `I18N` dictionary / `data-i18n` attributes. Both dictionaries are preserved by every `apply_update.js` subcommand because they live outside the `<script id="data">` blob.
- **If you add/change a translated UI string or provider copy, edit the appropriate map/dictionary in the inline JS, then run `apply_update.js validate index.html`** (or just `node --check` on the extracted logic script) to confirm the inline JS still parses -- the `validate` subcommand `new Function()`-checks the whole `<script>` and will catch a broken `t()` call, an unterminated template literal, or a syntax error in `PROVIDER_ZH`.
- **When adding a new provider, add a matching `PROVIDER_ZH[id]` entry.** At minimum include `subtitle`, `note`, and `capFull`. If the provider uses `capDefGroups`, also include `capDefFull` and (when titles exist) `capDefTitle`; add `capDefLabel` only if some card labels should read differently in Chinese. Until the entry is added, the page gracefully falls back to the English data text.
- **`build_vertex_matrix.py` only regenerates the GCP provider object (data), not the page.** It writes `vertex.json` (consumed via `replace-from-provider`), so it has no interaction with the i18n/nav code at all -- no need to touch it when changing UI text, and changing UI text never requires re-running it. `replace-from-provider` intentionally copies only `models`/`regions`/`groups`/`generated` from `vertex.json`; `subtitle`/`caps`/`note`/`capDefGroups`/`drScopes` stay as they are in `index.html`. **It swaps the whole `models` array, so each model's per-model `dr` (data residency; `vertex.json` doesn't carry it) is lost** -- re-apply it with Phase 1 step 5. Conversely `update-gcp.js` replaces the *whole* gcp block with `vertex.json`'s, which once silently dropped `note`/`capDefGroups`; it now writes `note` and `capDefGroups` (the Managed API / Self-deploy explanation cards, defined as `GCP_CAPDEF_GROUPS` in `update-gcp.js`) back itself; their zh text lives in `PROVIDER_ZH.gcp.capDefFull` / `capDefTitle`, so change the English in `update-gcp.js` and the zh in `index.html` together.

## Determine this run's scope, before doing anything else

This skill can refresh all three providers, or just one. Read the user's request and decide `scope` = `{gcp, aws, azure}` (full run) or a subset before touching any of the phases below:

- They named a provider ("check if Azure has new models", "refresh AWS's retirement dates", "只刷新一下GCP的数据") -> scope is that provider only.
- They asked generically ("refresh the data", "check for updates", no provider mentioned) -> scope is all three, the default full run.
- **They handed you a GCP service-account key (`sa.json`, the `{"type": "service_account", ...}` shape) — anywhere in the request, even without naming GCP — -> `gcp` is in scope, unconditionally.** Providing the credential *is* the request to refresh GCP; nobody supplies a service-account key for a provider they don't want touched. This holds even if they also named AWS/Azure (then it's those + gcp), and even if the phrasing sounds GCP-agnostic. Never let a provided `sa.json` sit unused while the run reports "GCP not in scope."
- If it's ambiguous which they mean *and no credential was provided*, ask rather than guess -- a wrong guess here means either doing unwanted work (including possibly hitting the GCP credential gate below for a request that had nothing to do with GCP) or silently skipping something they wanted.

Run *only* the phase(s) for providers in scope. Skip the GCP preflight check entirely when GCP isn't in scope -- it exists to unblock Phase 1, not as a mandatory gate for every invocation of this skill. A request to refresh Azure alone should never stop to ask about `gcloud` credentials.

## If GCP is in scope: preflight the GCP credential

The GCP phase needs *either* an authenticated `gcloud` CLI *or* a GCP service-account key file. The service-account path (`--service-account`) removes the gcloud dependency entirely — auth is minted from the key via `google-auth`, and the catalog is listed through the ModelGardenService REST API — so it's the right choice on a machine without gcloud, or for CI. When the user hands you a service-account JSON (the `{"type": "service_account", ...}` shape), use it directly; otherwise fall back to gcloud.

**Path A — service-account key (no gcloud):** skip the interactive login below. Use `--service-account <path>` and, if the key's `project_id` isn't the billing/quota project, also pass `--project`. The key needs the `aiplatform.googleapis.com` API enabled on its project and the `aiplatform.publisherModels.list`/`.get` permission (`roles/aiplatform.user` includes both). Only extra dependency: `pip install google-auth`.

**When the user has provided a service-account key, completing the GCP refresh is mandatory, not optional.** The credential removes every excuse to skip: no `gcloud` install needed, no interactive login, no billing-project prompt (it defaults from the key). So once a valid `sa.json` is in hand:

- **Do NOT skip GCP**, do NOT downgrade the run to "AWS/Azure only," and do NOT treat the GCP phase as best-effort. Run Phase 1 to completion.
- **Verify the credential works before the long probe**, with one cheap call so an auth/permission problem surfaces in seconds, not after 15 minutes of probing. E.g. confirm `google-auth` can mint a token and the catalog list returns: a quick `node`/`python` one-shot, or just launch `build_vertex_matrix.py --service-account sa.json` and watch the first stderr lines -- `[auth] using service account (project ...)` followed by `[catalog] N entries fetched.` means auth + the list call both succeeded. If instead it errors (401/403, `aiplatform.googleapis.com` not enabled, missing permission, invalid key), stop and tell the user the *specific* failure -- don't proceed to burn 10000 probes on a dead credential, and don't silently fall back to gcloud when they explicitly gave you a key.
- **If the GCP phase genuinely cannot complete** (credential rejected, quota exhausted and the merge workaround also fails, etc.), that's a blocker you must *report explicitly* in the final summary -- "GCP was requested (service-account provided) but failed: <reason>" -- never omit GCP from the report as if it were out of scope. A silent skip reads as success and is exactly the failure mode to avoid.

**Path B — gcloud (default):** needs an authenticated `gcloud` and a project ID. Before anything else, have the user run these two prerequisites -- the first opens a browser for interactive login, so you can't run it for them (suggest they type `! gcloud auth login` in the prompt so its output lands here):

```bash
gcloud auth login
gcloud config set project <PROJECT_ID>
```

Then verify the credential is actually live:

```bash
gcloud auth print-access-token >/dev/null 2>&1 && echo AUTHED || echo NOT_AUTHED
```

If `NOT_AUTHED`, or `gcloud` isn't on PATH at all: **stop and ask the user -- don't decide for them.** Tell them plainly what's missing (`gcloud` not installed, or not logged in -- `gcloud auth login`, and possibly `gcloud config set project <id>`), then use AskUserQuestion with options along the lines of "I've fixed it, retry the check" / "Skip the GCP refresh this run, continue with AWS/Azure only" / "Stop entirely." The user has explicitly asked that this pause and wait for their call rather than silently skipping GCP and plowing ahead -- respect that even if skipping would be more convenient.

Take the GCP project ID from whatever the user passed when invoking this skill. If they didn't give one and you're proceeding with the GCP phase, ask for it.

## Chaining multiple updates into one index-new.html

This only matters when more than one provider is in scope. A full run touches the same file three times (GCP, then AWS, then Azure). The **first** `apply_update.js` call in the run reads `index.html` and writes `index-new.html`. **Every call after that** -- including later steps within the same provider's phase, and every subsequent provider's phase -- reads `index-new.html` and writes `index-new.html` again (in place), since it already exists as the working copy at that point. Don't re-read `index.html` partway through or you'll throw away earlier changes.

If only one provider is in scope, there's no chaining to think about: that provider's first `apply_update.js` call reads `index.html` and writes `index-new.html`, and every later call in that same phase reads/writes `index-new.html` (a "run" of one phase still has multiple `apply_update.js` calls -- e.g. AWS's model matrix, lifecycle, and runtime/mantle steps -- so the same "first call reads index.html, rest read index-new.html" rule still applies *within* that one phase).

## Phase 1 -- GCP Vertex AI

*(Skip this whole phase if `gcp` isn't in this run's scope.)*

1. Rebuild the model x region matrix. Reuse the cached catalog dump by default -- it's much faster and the catalog (which publishers/models exist at all) changes far less often than region availability:

   ```bash
   python build_vertex_matrix.py --project <PROJECT_ID> --catalog-file vertex_all_models.json --output vertex.json
   # no-gcloud variant: authenticate with a service-account key instead
   python build_vertex_matrix.py --service-account <sa.json> [--project <PROJECT_ID>] --catalog-file vertex_all_models.json --output vertex.json
   ```

   With `--service-account`, `--project` is optional (defaults to the key's `project_id`). The catalog dump still feeds in via `--catalog-file` exactly as before; `--service-account` only changes *auth + the catalog re-fetch path* (see below), not the region-probing loop.

   This overwrites `vertex.json` in place -- expected, it's a build artifact.

   **The cached catalog can be stale and silently drop brand-new models.** `vertex_all_models.json` is a snapshot from whenever it was last refreshed; models released since won't be in it, won't be probed, and won't appear in `vertex.json` -- and you can't tell from the matrix build alone. One signal (checked after step 3, once you have the retirement doc): cross-check the doc's *active* model IDs (everywhere except the "Retired models" section) against `vertex.json`'s `models[]`; if the doc lists a model `vertex.json` lacks, the cache predates that model's release. Once you suspect staleness, don't reach for a full re-fetch -- use the targeted probe below. It also catches new models the retirement doc *doesn't* cover (e.g. Anthropic, NVIDIA), because it diffs the catalog itself rather than relying on the doc.

   **A full re-probe stalls on GCP quota -- probe only the new entries and merge instead.** Running `build_vertex_matrix.py` with no `--catalog-file` (the "full refresh" path) shortly after a prior build frequently stalls at ~20%: GCP rate-limits the burst of ~10000 regional probes and all 30 workers back off at once; the process stays alive (~185 MB) but progress stops for minutes, and killing + re-running hits the same wall. Instead, refresh just the catalog, diff it against the prior cache to find newly-added entries, probe *only those*, and merge into the matrix you already built today (whose region data is fresh -- no need to re-probe existing models):

   ```bash
   # 1. refresh the catalog cache (overwrites vertex_all_models.json in place):
   gcloud ai model-garden models list --billing-project <PROJECT_ID> --format=json --limit=unlimited > vertex_all_models.json
   ```

   Under `--service-account`, catalog re-fetching is cheap (a few paginated REST calls against `publishers/*/models`), so there's no separate catalog snapshot to maintain -- just omit `--catalog-file` and let the script re-list the catalog on that run. The targeted mini-catalog merge below is still the right move for re-probing *newly added* models, regardless of auth path.
   # 2. diff old vs new catalog to get the ADDED entry objects. Parse with node, NOT python --
   #    the ~5MB JSON has non-ASCII that python's default Windows codec (gbk) rejects; node reads utf-8 fine:
   #      added = newCatalog.filter(e => !oldNames.has(e.name))   // oldNames = Set of old entry .name
   # 3. write those added entries to a mini-catalog. Use a RELATIVE path, never /tmp on Windows
   #    (see "/tmp paths and Windows" in Tooling below):
   #      fs.writeFileSync("mini-catalog.json", JSON.stringify(added))
   # 4. probe only the new models:
   python build_vertex_matrix.py --project <PROJECT_ID> --catalog-file mini-catalog.json --output vertex-newonly.json --workers 8
   # 5. merge vertex-newonly.json into vertex.json (dedupe by g+n+v, union groups, assert caps match):
   node -e 'const fs=require("fs");const v=JSON.parse(fs.readFileSync("vertex.json"));const n=JSON.parse(fs.readFileSync("vertex-newonly.json"));if(JSON.stringify(v.caps)!==JSON.stringify(n.caps))throw Error("caps differ -- do not merge");const ex=new Set(v.models.map(m=>m.g+"|"+m.n+"|"+m.v));for(const m of n.models){const k=m.g+"|"+m.n+"|"+m.v;if(!ex.has(k)){v.models.push(m);ex.add(k);}}for(const g of n.groups){if(!v.groups.includes(g))v.groups.push(g);}fs.writeFileSync("vertex.json",JSON.stringify(v,null,2));'
   ```

   This yields the same matrix a full re-fetch would, minus re-probing the models you already probed today -- faster, and it doesn't stall. `mini-catalog.json` and `vertex-newonly.json` are scratch (not tracked); delete them after the merge.

2. Splice it into the page. Two interchangeable options -- see "Token efficiency" above for the trade-off:

   - **Standard (reviewable artifact):**
     ```bash
     node .claude/skills/refresh-model-data/scripts/apply_update.js replace-from-provider \
       index.html gcp vertex.json --out index-new.html --generated $(date +%Y-%m-%d)
     ```
   - **Low-token single command:** `node update-gcp.js vertex.json` splices the gcp block into `index.html` in place, applies the lifecycle tags (step 4 below) and writes the dated diff in one go, printing only a summary. Use `--dry-run` to preview. It reads the retirement JSON itself, so with this option you skip the separate `patch` step (step 4) -- but it edits `index.html` directly, so only use it when you've already sanity-checked `vertex.json`. (When GCP is refreshed alongside AWS/Azure in one chained `index-new.html`, use the standard `apply_update.js` path instead so the chaining rule still holds, then run step 5 with `--html index-new.html`.)

   Data residency (`dr`/`drScopes`) is a separate input -- see step 5. With the standard route it is *not* carried by `replace-from-provider`, so step 5 is mandatory there.

   Read the printed added/removed list. If a large chunk of models suddenly vanished, that's more likely a `gcloud` auth/quota hiccup than a real product change -- sanity-check by probing a couple of the vanished models directly before trusting it. The script sends an `x-goog-user-project: <PROJECT_ID>` header on every probe; your manual curl must too, or *every* region returns `403` and looks like EULA-gating when it's really just a missing billing-project header:

   ```bash
   TOKEN=$(gcloud auth print-access-token)
   curl -s -o /dev/null -w "%{http_code}\n" \
     -H "Authorization: Bearer $TOKEN" -H "x-goog-user-project: <PROJECT_ID>" \
     "https://<region>-aiplatform.googleapis.com/v1/publishers/<publisher>/models/<model_id>"
   # 200 = available in that region | 404 = not deployed there | 403 = exists but EULA-gated
   # (region-independent; the script counts these as "restricted", NOT available)
   ```

3. Refresh the Gemini/Veo/Embeddings retirement data:

   ```bash
   bash .claude/skills/refresh-model-data/scripts/fetch_doc.sh \
     "https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/model-versions" /tmp/gcp-versions.html
   node .claude/skills/refresh-model-data/scripts/extract_tables.js /tmp/gcp-versions.html
   ```

   This prints each table's heading and header row -- compare against `vertex-model-retirement.json`'s existing `sections[]` to see if anything's shaped differently now. Dump the tables you need (`--index N`) and rebuild `vertex-model-retirement.json` in its current shape (`release_date`/`retirement_date` as ISO dates when exact, `*_note` holding the raw text otherwise, `replacement`).

4. Turn the new retirement data into a `patch.json` (see "Writing a patch.json" below) and apply it. *(Skip this step entirely if you used `node update-gcp.js` in step 2 -- it already applied these same lifecycle tags via its built-in heuristic, including the `textembedding-gecko` exception noted below.)*

   ```bash
   node .claude/skills/refresh-model-data/scripts/apply_update.js patch \
     index-new.html gcp /tmp/gcp-retirement-patch.json --out index-new.html
   ```

   `vertex-model-retirement.json` carries `release_date`/`retirement_date`/`retirement_date_note`/`replacement` but **no `lifecycle` field** -- you derive it for the patch. The existing `index.html` data follows one consistent rule (an observed convention, not an authoritative source): an exact `retirement_date` (a real ISO date, not a `*_note`) **and** a non-empty `replacement` -> `"Deprecated"`; everything else -> `"Legacy"`. Set `retirementDate` to `retirement_date` when it's an exact date, otherwise to `retirement_date_note` (e.g. `"May 19, 2027 or later"`, `"No retirement date announced"`, `"No sooner than May 20, 2028"`). Edge case: a model whose retirement date has already passed but is still in the catalog (e.g. the Veo 3.0/2.0 series, retired 2026-06-30) still takes `"Deprecated"` under this rule -- leave it; don't invent `"Retired"`/`"EOL"`, the existing data never uses them.

   Match with `matchKeys: ["n"]`. A few doc IDs carry an `@version` suffix (e.g. `multimodalembedding@001`); `build_vertex_matrix.py` stores those **split** -- `n="multimodalembedding"`, `v="001"` -- so `apply_update.js`'s `match.n` must be the **bare name with the `@version` stripped** (`"multimodalembedding"`), not the suffixed form, or it won't match. (Leave "Retired models"-section entries out of the patch entirely -- those models are already out of the catalog, so there's nothing to patch onto; `apply_update.js` would just report them unmatched. **Exception:** `textembedding-gecko` still appears in the live catalog as `n="textembedding-gecko" v="latest"` even though the doc lists its `@001/@002/@003` versions under "Retired models" (retired 2025-05-24, replacement `gemini-embedding-001`). Because it's still in the catalog it *does* get a patch: `lifecycle: "Deprecated"`, `retirementDate: "2025-05-24"`, `replacement: "gemini-embedding-001"` -- confirmed with the user 2026-08-23. `update-gcp.js` hardcodes this exception in its `RETIRED_BUT_TAGGED` map.)

5. Refresh data residency -- per-model `dr` (list of scope codes) and provider `drScopes`, shown on the page as the **Data residency** filter, the "Residency: US · EU" tag and a line in the By Model cards. *(Part of every GCP refresh; it doesn't depend on the region probe.)*

   ```bash
   bash .claude/skills/refresh-model-data/scripts/fetch_doc.sh \
     "https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/data-residency" dr.html
   node build-gcp-data-residency.js dr.html gcp-data-residency.json
   node update-gcp.js vertex.json                         # low-token route
   node update-gcp.js vertex.json --html index-new.html   # after the standard replace-from-provider route
   ```

   Use `docs.cloud.google.com` -- the `.cn` host answers 302. Delete `dr.html` afterwards (scratch); `gcp-data-residency.json` is tracked. In the `--html index-new.html` mode the diff `update-gcp.js` prints/writes is not meaningful (no HEAD baseline); the final `apply_update.js diff --out diffs/refresh-diff-<date>.txt` overwrites it. The command is idempotent.

   - **Semantics (don't paraphrase them away):** a tick = ML processing for that model is guaranteed to stay inside that geographic boundary. The EU multi-region excludes the UK and Switzerland; a US/EU multi-region tick also covers calls to single-region endpoints inside it. Models the page doesn't list get **no** `dr` field ("no published commitment"); `dr: []` = listed but nothing ticked.
   - **Matching:** Google rows use the `<code>` ids (`_` -> `-`); Anthropic rows become `claude-<version>`; everything else goes through the `ALIAS` table in `build-gcp-data-residency.js`. `update-gcp.js` prints the doc rows that match nothing in the page catalog -- normal for models Google documents but the catalog doesn't carry (last run, 12 rows: three `*cyber*` Gemini variants, `text-embedding-004`, Claude Opus/Sonnet 4.5 and 3.x, Chirp 3 HD / Instant Custom Voice, Llama 4 Scout). **Don't add catalog models just to make a doc row match.** Only add an `ALIAS` line when a row's model *is* in the catalog under a different id (check ids with a `node -e` probe, never read the big JSON).
   - If `gcp-data-residency.json` is absent, `update-gcp.js` carries the existing `dr`/`drScopes` over unchanged, so skipping this step never wipes them.
   - **i18n:** a newly published scope needs a zh name in `PROVIDER_ZH.gcp.drScopeZh` (the `[!] drScopeZh` line lists them). The footer text lives in two places that must stay in step: `prov.note` in `update-gcp.js` (English, data) and `PROVIDER_ZH.gcp.note` (zh, inline JS). The same split applies to the two GCP definition-card groups -- "Deployment type" (Managed API / Self-deploy) and "Region vs data residency" (Region / Data residency; it exists because the Region filter is catalog presence while data residency is Google's processing-boundary commitment, and users conflate them): `GCP_CAPDEF_GROUPS` in `update-gcp.js` (English; written to `prov.capDefGroups` on every run) and `PROVIDER_ZH.gcp.capDefFull` (keys `"<title>.<label>"`, e.g. `"Deployment type.Managed API"`, `"Region vs data residency.Region"`) + `capDefTitle` (zh). Card **labels** are shown as-is unless `PROVIDER_ZH[id].capDefLabel` has a `"<title>.<label>"` entry (via `capDefLabelZh`) -- GCP translates `Region` / `Data residency` ("区域" / "数据驻留") but deliberately leaves product terms `Managed API` / `Self-deploy` in English. A new group title also needs an icon in `CAPDEF_ICON` (lower-cased title), else it falls back to the generic info icon. The card keys are `title.label`, so renaming a label or the title in one place without the other silently falls back to English.
   - If the parser throws (unknown column / non-tick cell / unrecognised table), the page layout changed -- follow "When a doc page doesn't match what's documented here" instead of loosening the parser.

## Phase 2 -- AWS Bedrock

*(Skip this whole phase if `aws` isn't in this run's scope.)*

1. Main model x inference-mode matrix (no intermediate file -- scraped straight into the page):

   ```bash
   bash .claude/skills/refresh-model-data/scripts/fetch_doc.sh \
     "https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.html" /tmp/aws-region.html
   node .claude/skills/refresh-model-data/scripts/extract_tables.js /tmp/aws-region.html
   ```

   Each publisher (AI21 Labs, Amazon, Anthropic, ...) is its own table. Build a `models.json` array in the `{g, n, v, card, s}` shape (README.md has the field reference; `s`'s bitmask is keyed by AWS's three `caps` -- `in`=1, `geo`=2, `global`=4), then:

   ```bash
   node .claude/skills/refresh-model-data/scripts/apply_update.js replace-models \
     index-new.html aws /tmp/aws-models.json --out index-new.html --generated $(date +%Y-%m-%d)
   ```

   (First call of the run instead reads `index.html` -- see "Chaining" above.)

2. Lifecycle data:

   ```bash
   bash .claude/skills/refresh-model-data/scripts/fetch_doc.sh \
     "https://docs.aws.amazon.com/bedrock/latest/userguide/model-lifecycle-legacy.html" /tmp/aws-lifecycle.html
   node .claude/skills/refresh-model-data/scripts/extract_tables.js /tmp/aws-lifecycle.html
   ```

   The Legacy/EOL table moved off `model-lifecycle.html` (that page now only links to it); <https://docs.aws.amazon.com/bedrock/latest/userguide/model-lifecycle.html> has no `<table>` any more. Rebuild `aws-model-retirement.json` in its existing shape, write a `patch.json` (`lifecycle: "Legacy"`/`"EOL"`, `retirementDate`, matched on `g`+`n`), apply it. Continuation rows (one model, several region groups) omit the leading provider/name/id cells via `rowspan` — carry them down from the previous row rather than dropping the row.

3. Runtime/Mantle API support:

   ```bash
   bash .claude/skills/refresh-model-data/scripts/fetch_doc.sh \
     "https://docs.aws.amazon.com/bedrock/latest/userguide/models-endpoint-availability.html" /tmp/aws-endpoints.html
   node .claude/skills/refresh-model-data/scripts/extract_tables.js /tmp/aws-endpoints.html
   ```

   Rebuild `aws-model-runtime&mantle.json`, patch each matched model's `api: {rt, mt}`.

## Phase 3 -- Azure Foundry

*(Skip this whole phase if `azure` isn't in this run's scope.)*

Same shape as AWS, three fetches -- each row below is one supplementary file and the exact page it's scraped from (also mirrored in README.md's "Azure Foundry" pipeline section under Data Pipelines, not the Repository Layout table, which only says "scraped from official docs" and doesn't repeat the URLs):

| File | Source URL | Feeds |
|---|---|---|
| `azure-model-openai-ava.json` | <https://learn.microsoft.com/en-us/azure/foundry-classic/foundry-models/concepts/models-sold-directly-by-azure-region-availability> | most of `azure` provider's `models[]` -- see note below, it's not just OpenAI |
| `azure-model-others-ava.json` | <https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-from-partners> | rest of `azure` provider's `models[]` (third-party/community models) |
| `azure-model-retirement.json` | <https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/model-retirement-schedule> | patch `lifecycle`/`retirementDate`/`replacement` |

`azure-model-retirement.json` already carries this as a top-level `"source"` field you can read directly from the file. `azure-model-openai-ava.json` and `azure-model-others-ava.json` don't (a pre-existing inconsistency) -- their source is only documented here and in README.md, so don't rely on the files being self-describing the way the other supplementary JSON files (`aws-model-retirement.json`, `aws-model-runtime&mantle.json`, `vertex-model-retirement.json`) are.

**`azure-model-others-ava.json`'s source URL changes over time -- verify it before trusting it.** The "classic" doc tree (`foundry-classic/...`) and the current one (`foundry/...`) are parallel, independently-edited branches for two different Foundry portal experiences; Microsoft periodically retires a classic URL and 301-redirects it into the current tree. Before re-fetching, `curl -sIL` the URL above and confirm it still resolves to itself (no redirect) and its `<meta name="ms.date">` looks recent -- if it 301s somewhere else, or the classic and current versions of the page have diverged (compare their `ms.date` and table row counts), update this table and README.md's copy of it, don't just silently follow the redirect.

**`azure-model-openai-ava.json` is not limited to OpenAI models.** Its `standard`/`provisioned`/`batch` trees each have an `openai` category *and* an `other_sold_by_azure` (sometimes also `other_model_collections`) category. Those "other" categories are models Azure sells **directly** (not via third-party marketplace billing) from other publishers -- observed so far: DeepSeek, Cohere (rerank v4 / command-a), Black Forest Labs (FLUX), Moonshot AI (Kimi), xAI (grok), Meta (Llama-3.3 / Llama-4-Maverick), Microsoft (MAI-Image, Phi-4 family), Mistral (Mistral-Large-3, mistral-medium-3-5). This is a large chunk of `azure.models` and easy to miss if you only look at the file's name.

**Converting both files into `azure.models[]` shape is now scripted** -- `scripts/build_azure_models.js` handles the bitmask construction (`gs/dzs/std/gpm/dzpm/rpm/gb/dzb`, 8 positions, see `index.html`'s `azure.caps` or README.md), publisher (`g`) inference for the "other_sold_by_azure" models (by name prefix -- read the script's header comment before adding a new provider, since an unrecognized prefix gets tagged `UNKNOWN:<name>` and printed to stderr instead of silently misfiled), `offer` badge construction, and de-duplication when a model appears in both files (prefer `azure-model-openai-ava.json`'s data -- it has real region support, `azure-model-others-ava.json`'s entry for the same model is often just a capability-table placeholder with no matrix data, e.g. the Phi-4 family):

```bash
node .claude/skills/refresh-model-data/scripts/build_azure_models.js \
  --openai azure-model-openai-ava.json \
  --others azure-model-others-ava.json \
  --retirement azure-model-retirement.json \
  --out-models azure-models-built.json \
  --out-groups azure-groups-built.json

node .claude/skills/refresh-model-data/scripts/apply_update.js replace-models \
  index-new.html azure azure-models-built.json --out index-new.html \
  --groups azure-groups-built.json --generated $(date +%Y-%m-%d)
```

Read the script's stderr output: it reports OA/others counts, which (g,n) pairs were skipped as duplicates, and any `UNKNOWN:` group it couldn't infer. A provider present in `index.html` today but absent from both source files (observed: Nixtla, Stability AI) will legitimately disappear from the output -- `replace-models`/`diff` will report it as "removed," which is expected until a 3rd source covers it, not a bug in the script.

What's still NOT automated: turning the raw HTML of `models-sold-directly-by-azure-region-availability` into the structured `azure-model-openai-ava.json` shape in the first place. See [Known Limitations](#known-limitations) -- that page's tabbed UI hides 41 separate `<table>` elements in the DOM, and mis-mapping which deployment-type/region category each belongs to produces wrong-but-plausible data. `build_azure_models.js` trusts that `azure-model-openai-ava.json`/`azure-model-others-ava.json` are already correctly structured; it doesn't re-derive that structure from HTML.

## Writing a patch.json

All the "lifecycle/retirement" merges (AWS x2, Azure, GCP) share one shape:

```json
{
  "matchKeys": ["g", "n"],
  "updates": [
    { "match": {"g": "Anthropic", "n": "Claude Sonnet 5"}, "set": {"lifecycle": "Deprecated", "retirementDate": "2026-10-16", "replacement": "Claude Sonnet 6"} }
  ]
}
```

`match` locates the model by whatever fields `matchKeys` names (default `g`+`n`); `set` is merged onto that model object as-is -- whatever keys you put there get overwritten, nothing else on the model is touched. If a model in the doc no longer exists in the page's model list (already fully retired and removed from the catalog), there's nothing to patch it onto -- `apply_update.js` will report it as unmatched rather than erroring, which is the expected, harmless case.

## Final report

Once every phase has written its last `index-new.html`, run one authoritative structural diff against the original -- don't rely on recalling each `apply_update.js` call's own printed output from earlier in the run, that only shows added/removed models and aggregate field-change *counts*. It never shows a model that kept its `(g,n,v)` key but had its region support, lifecycle, or dates actually change, which is the most common kind of real update:

```bash
node .claude/skills/refresh-model-data/scripts/apply_update.js diff index.html index-new.html \
  --out "diffs/refresh-diff-$(date +%Y-%m-%d).txt"
```

This re-parses both files fresh and prints, per provider: regions/groups added or removed, model count before -> after, added/removed model names, and a field-by-field diff for every model present on both sides (region-bitmask changes decoded into cap badges, not raw numbers). A plain text/line diff (`diff`, `git diff`) is useless here -- the whole data blob is one line -- so this command is the only way to see a real diff. `--out` is optional but recommended -- it writes the same report to a dated text file under `diffs/` (tracked, since these reports are part of the refresh history) so the human reviewer has something to open and read alongside `index-new.html` instead of only your paraphrase of it.

Running `diff` needs no adjustment for a scoped (single-provider) run -- providers outside scope were never touched, so they'll simply show no changes. `apply_update.js diff` still works the same way.

Build the final report from this output:

- State the scope up front: which provider(s) this run actually touched, so a scoped run is never mistaken for a full one (e.g. "This was an Azure-only refresh, per your request -- AWS and GCP were not touched.").
- **If the user provided a GCP service-account key this run, the report MUST account for GCP.** Either it shows GCP's deltas like any other in-scope provider, or it carries an explicit line "GCP was requested (service-account provided) but failed: <reason>." A report that lists AWS/Azure results and says nothing about GCP -- when a key was handed over -- is a failed run, not a scoped one. Double-check before sending: did a `sa.json` arrive this run? If yes, is GCP in the report?
- Per provider in scope: the regions/groups/model-count deltas and the changed-model list this command printed.
- Anything left out and *why*, distinguishing the two different reasons: out of scope (the user didn't ask for it this run) vs. skipped due to a blocker (e.g. GCP creds unavailable at the preflight step, mid-run). Note: a *provided, working* service-account key is never a valid "blocker" for skipping GCP -- the blocker reasons apply to credentials that were needed but absent/rejected, not to one the user supplied.
- **GCP data residency (when GCP was in scope):** state how many models carry `dr` (last run: 49) and list the doc rows that matched nothing. A drop in the tagged count, a scope vanishing from `drScopes`, or a model going from some scopes to `[]` is a regression signal -- check the doc page before reporting it as an upstream change.
- Flag anything that looks like a regression rather than a genuine upstream update -- e.g. a `lifecycle`/`retirementDate` that went from a real value to `null`, or a model that lost most of its regions -- and call it out explicitly rather than reporting it as routine.

## Promoting index-new.html

After the diff report above is written, promote the result -- this is a standard, automatic step of every run, not something to ask permission for:

```bash
mv index.html index-old.html
mv index-new.html index.html
```

Do this for every run regardless of scope (full or single-provider) as long as at least one phase actually ran and produced an `index-new.html`. `index-old.html` is overwritten each run -- it only ever holds the immediately-prior version, not a history. Mention the swap in the final report (e.g. "Promoted index-new.html to index.html; the previous version is saved as index-old.html.") so the human still knows to spot-check `index.html` and can recover the prior version from `index-old.html` if the diff turns out to hide a problem.

If a run is aborted mid-way (e.g. a doc page didn't match what's documented, see below) and no usable `index-new.html` was produced, skip the promotion entirely -- don't rename a partial or non-existent file.

## When a doc page doesn't match what's documented here

Vendor docs restructure without notice. If `extract_tables.js`'s output for a page looks different from what README.md or this file describes -- different column count, a missing heading, an extra table that wasn't there before -- stop and tell the user what changed rather than guessing at a mapping and silently producing wrong data. A wrong `index-new.html` that looks plausible is worse than an incomplete run that flags the problem.

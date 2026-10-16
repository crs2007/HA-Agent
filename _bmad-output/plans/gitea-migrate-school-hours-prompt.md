Migrate my private GitHub repo **crs2007/School_Hours_Schedule** to my self-hosted Gitea and make the repo work **with the local Gitea only**. That means the git remote, CI, docs, agent instructions and tooling must no longer depend on GitHub. Work in `E:\GitHub\School_Hours_Schedule`.

## Context
- **Gitea:** http://192.168.68.11:3000 on Proxmox LXC 106.
  - Git over SSH: `ssh://git@192.168.68.11:2222/<owner>/<repo>.git`.
  - Actions are enabled with one act_runner. Its labels are `ubuntu-latest` and `ubuntu-24.04`, backed by `catthehacker/ubuntu:act-*` images. It has capacity 1 and runs on a small LXC with 2 cores and 2 GB RAM.
  - Admin user `sharon`, password = `GITEA_PASSWORD` in `E:\GitHub\HA_Agent\.env`.
  - Infra background: `E:\GitHub\HA_Agent\_bmad\bmm\knowledge\gitea-infrastructure.md`.
- **GitHub PAT:** `GITHUB_PERSONAL_ACCESS_TOKEN` in `E:\GitHub\HA_Agent\.claude\settings.local.json`.
- **Local clone:** `E:\GitHub\School_Hours_Schedule`, on branch `main` with `origin` pointing at GitHub. It has **many worktrees** (see `git worktree list`: `.claude/worktrees/agent-*` and the sibling `E:\GitHub\School_Hours_Schedule-track-*` folders), and they all share this repo's `.git/config`.
- **Shell:** Git Bash on Windows. `jq` is NOT installed, so parse JSON with PowerShell `ConvertFrom-Json` or grep/sed.
- **Secrets:** never print, echo, commit or paste either secret, or any Gitea token you create. Read them into variables and use them only in headers or request bodies. Redact them in anything you show me.

## Phase 1: Preflight (stop and report on any failure)
1. `GET http://192.168.68.11:3000/api/healthz` returns pass, and `GET /api/v1/version` answers.
2. GitHub MCP can read `crs2007/School_Hours_Schedule` (for example `list_commits`), which proves the PAT reaches the private repo.
3. Record the **GitHub baseline**:
   - default branch
   - branch count and tag count
   - HEAD SHA of `main`
   - open and closed issue counts
   - open and closed PR counts
   - release count
   - the highest issue/PR number
4. In the local clone, run `git status` (it must be clean on `main`; if not, stop and ask). Then `git fetch origin` and list **local branches that are ahead of GitHub or not on it at all**. Save that list for Phase 3.

## Phase 2: Migrate (full history, issues, PRs, labels, milestones, releases, wiki)
1. Create a **long-lived** Gitea token for day-to-day use:
   - `POST /api/v1/users/sharon/tokens` with basic auth `sharon:$GITEA_PASSWORD`.
   - Name: `workstation-cli`.
   - Scopes: `write:repository`, `write:issue`, `write:user`, `read:organization`, `write:misc`.
   - If a token with that name already exists, delete it and recreate it.
   - Store it in a variable only.
2. `GET /api/v1/repos/sharon/School_Hours_Schedule`. If it already exists, **stop and ask me** whether to delete it and re-migrate or skip.
3. `POST /api/v1/repos/migrate` with `Authorization: token <gitea token>` and a curl timeout of `-m 1200`:
   ```json
   {"clone_addr":"https://github.com/crs2007/School_Hours_Schedule.git","service":"github",
    "auth_token":"<GitHub PAT>","repo_owner":"sharon","repo_name":"School_Hours_Schedule",
    "private":true,"mirror":false,"wiki":true,"issues":true,"pull_requests":true,
    "labels":true,"milestones":true,"releases":true,"lfs":true}
   ```
   If the only failure is that the repo has no wiki or LFS, retry once with that flag set to false and tell me.
4. **Verify against the baseline.** Show me a table with the columns GitHub | Gitea | ✅/❌ and one row per metric. It must include:
   - `main` HEAD SHA
   - branch, tag and release counts
   - issue and PR counts
   - **the issue numbers are preserved** (spot-check #4, #6, #16, #17 and #22, and that the titles match)
   - private = true

   If anything doesn't match, stop.

## Phase 3: Re-point the local clone (all worktrees at once)
1. Configure git credentials for Gitea using **Git Credential Manager**, not a token embedded in the URL:
   ```bash
   printf 'protocol=http\nhost=192.168.68.11:3000\nusername=sharon\npassword=%s\n\n' "$GITEA_TOKEN" | git credential approve
   ```
2. In `E:\GitHub\School_Hours_Schedule`:
   ```bash
   git remote rename origin github
   git remote add origin http://192.168.68.11:3000/sharon/School_Hours_Schedule.git
   git fetch origin
   git branch -u origin/main main
   ```
   Then point every other local branch that tracked `github/<x>` at `origin/<x>` wherever that branch exists on Gitea.
3. Show me the Phase 1 list of local-only or ahead branches and **ask** which to push to Gitea. Never force-push.
4. Run `git worktree list` and confirm that a worktree (for example `-track-03`) now sees the new `origin`.
5. Then remove the old remote with `git remote remove github`, so nothing can push to GitHub by accident.
6. Install and configure **`tea`**, the Gitea CLI (`winget install Gitea.tea`, or the release binary):
   ```bash
   tea login add --name home --url http://192.168.68.11:3000 --token "$GITEA_TOKEN"
   tea login default home
   ```
   Check it with `tea repos ls` and `tea issues ls --repo sharon/School_Hours_Schedule`.

## Phase 4: Make the repo Gitea-only
Work on a new branch `chore/migrate-to-gitea` created from `main`. First grep the whole repo, excluding `node_modules`, `pnpm-lock.yaml` and `.turbo`, for `github`, `gh `, `ghcr`, `GITHUB_` and `.github/`. Then classify every hit:

**A. CI: `.github/workflows/` becomes `.gitea/workflows/`.** Use `git mv` for `ci.yml`, `deploy.yml` and `release.yml`, then adapt them for Gitea Actions and act_runner:
- `actions/upload-artifact@v4` and `download-artifact@v4` are **not supported by Gitea**. Switch them to `@v3`.
- Keep `runs-on: ubuntu-latest`, which matches the runner label.
- `github.*` contexts and `secrets.GITHUB_TOKEN` work on Gitea. Keep them unless something breaks.
- In `release.yml`, change the bot identity (`github-actions[bot]@users.noreply.github.com`) to a Gitea one, and change `secrets.RELEASE_BOT_TOKEN` guidance to "a Gitea access token stored as the repo Actions secret".
- `deploy.yml` needs the Fly and Cloudflare secrets (`FLY_API_TOKEN`, `CLOUDFLARE_API_TOKEN`, …). Don't invent values. Document that they belong in **Gitea → repo Settings → Actions → Secrets**.
- The runner has capacity 1 and 2 GB RAM. If a job looks too heavy for it (Playwright e2e, the Python solver, several service containers), flag it. Don't silently delete jobs; I may add RAM to LXC 106.

**B. Workflow and process docs:** rewrite them for Gitea with the same intent.
- **`docs/bugfix-workflow.md`:** replace every `gh issue …`, `gh pr …` and `gh run …` with the `tea` equivalent. Check each one with `tea <cmd> --help` before writing it; don't guess flags. Where `tea` has no equivalent (for example `gh pr checks --watch` or `gh run watch`), say so and give the Gitea web UI path or the API call (`/repos/{owner}/{repo}/actions/runs`). `Fixes #123` auto-close works on Gitea too, so keep it.
- **`docs/branch-protection.md`:** rewrite for Gitea branch protection.
  - Use the UI path Settings → Branches → Add rule, or `POST /api/v1/repos/sharon/School_Hours_Schedule/branch_protections`.
  - Set required status checks to the CI job names in the migrated workflow, keep the scoped bypass list, and block direct pushes to `main`.
  - Replace the `gh api …/protection` snippet with the Gitea API call.
  - Then **ask me** before applying the protection rule for real.
- **`docs/deployment.md`, `docs/secrets-management.md`:** change "GitHub Actions secrets/variables" to "Gitea Actions secrets/variables", with the correct Gitea UI path.
- **`docs/tasks/*.md`:** update living instructions and paths (`.github/workflows` becomes `.gitea/workflows`). In dated historical records (`docs/status/*`, completed task logs), **don't rewrite history**. Add a one-line note at the top instead: `> Repo moved from GitHub to self-hosted Gitea on <date>; GitHub references below are historical.`
- **`README.md`:**
  - Add a short "Source & CI" section: Gitea URL, clone URLs (HTTP and SSH on port 2222), where CI runs, how to use `tea`.
  - Remove or redirect any github.com links that point to *this* repo.
  - Leave third-party links alone, for example `alibaba/open-code-review` and the font `OFL.txt`.
- **`CLAUDE.md`, plus `.claude/` agents, skills, commands and settings, plus `.mcp.json`:**
  - State that the repo is hosted on Gitea, that agents must use `tea` or the Gitea API and **never `gh` or GitHub MCP** for this repo, and how to authenticate (`tea login default home`).
  - Replace `gh` permission allowlist entries with `tea` ones.
  - If any GitHub MCP server is configured for this repo, replace it with the official `gitea-mcp` server (URL `http://192.168.68.11:3000`, token via an env var, never inline) or remove it. Show me that diff separately.
- **`package.json`** (root and packages): if `repository`, `bugs` or `homepage` fields point at GitHub, point them at Gitea.

**C. Code comments "GitHub issue #N"** (about 30 files, such as `.env.example`, `docker-compose.yml`, `apps/**`, `packages/**`, `infra/fly/*.toml`):
- Only if Phase 2 proved the issue numbers are preserved, change `GitHub issue #N` to `issue #N` (and `GitHub issues #A and #B` to `issues #A and #B`).
- **Change comments only.** No code, string, or behavior change. Check the diff to make sure no non-comment line changed.

**D. Leave alone:** third-party github.com URLs, `pnpm-lock.yaml`, `node_modules`, and GitHub OAuth or login features, if any exist in app code. Those are product functionality, not repo hosting. List anything like that for me instead of changing it.

## Phase 5: Validate, commit and open the PR on Gitea
1. Run the repo's own checks: lint, build and unit tests via the root `package.json` / turbo scripts, plus the Python tests for `apps/scheduling-service` if CI runs them. Everything must pass as well as it did on `main` before your change; report any pre-existing failures separately.
2. Re-run the Phase 4 grep. Every remaining `github` hit must be in category D, or be a historical note. Show me the leftover list.
3. Commit in logical commits:
   - `ci: move workflows to .gitea/workflows for Gitea Actions`
   - `docs: switch workflow docs from gh/GitHub to tea/Gitea`
   - `chore: drop "GitHub" from issue references in comments`
   - `chore: agent/tooling config for Gitea`
4. `git push -u origin chore/migrate-to-gitea`, then open a PR with `tea pr create --base main --title "Migrate repo to self-hosted Gitea" --description "<summary + leftover list>"`.
5. **Watch the CI run on the Gitea runner** (Actions tab or the API) and report each job's result. If a failure comes from the Gitea/act_runner environment (an unsupported action, missing tooling in the runner image, OOM), fix it on the branch and push again, up to 3 attempts. If a failure is a real test failure, report it and don't paper over it.
6. **Don't merge.** Give me the PR link and a summary.

## Hard rules
- Don't archive, delete or modify anything on the GitHub repo. At the end, **ask** me whether to archive it or set up a push-mirror from Gitea to GitHub as an off-site backup.
- No force-pushes anywhere. Don't touch other worktrees' uncommitted work.
- Don't apply branch protection or create repo secrets without asking.
- If something is ambiguous (is a `github` hit hosting-related or product-related?), ask; don't guess.

## Done when
- Phase 2 table all ✅.
- Local `origin` = Gitea for the clone and all worktrees, the old `github` remote is removed, and `tea` works.
- The PR is open on Gitea, CI has run on the Gitea runner, and every job's status is reported.
- The leftover-`github` list contains only third-party, product or historical items.

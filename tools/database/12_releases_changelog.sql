-- =============================================================================
-- 12_releases_changelog.sql  —  Release history powering the :3001 site footer
--                               and the hidden /changelog page.
--
-- Two dbo tables (app-level, like dbo.Tasks):
--   dbo.Releases       — one row per shipped version (CalVer YYYY.MM.DD.Minor),
--                        its release date and a one-line summary. The newest row
--                        feeds the footer's "version + release date".
--   dbo.ReleaseChanges — the individual changes of a release, grouped by `scope`
--                        (agents / board / dashboard / config / database / docs)
--                        so the changelog page can expand a release into its
--                        per-component detail.
--
-- RELEASE PROCESS NOTE: when cutting a new version, bump README.md (Version +
-- Release Date) AND insert a matching dbo.Releases row here so the footer and
-- README stay in lockstep. CalVer rules: YYYY.MM.DD.Minor, Minor from 0.
--
-- Run against: localhost\SQLSERVER2022 / TaskManager (after 11_agent_runs_handoffs.sql).
-- Idempotent: tables guarded; procedures use CREATE OR ALTER; seed guarded by version.
-- =============================================================================
USE TaskManager;
GO

-- =============================================================================
-- dbo.Releases — one row per shipped version
-- =============================================================================
IF OBJECT_ID('dbo.Releases', 'U') IS NULL
CREATE TABLE dbo.Releases (
    id           INT           NOT NULL IDENTITY(1,1),
    version      NVARCHAR(20)  NOT NULL,          -- CalVer, e.g. '2026.06.26.0'
    release_date DATE          NOT NULL,
    summary      NVARCHAR(500) NULL,
    created_at   DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_Releases        PRIMARY KEY (id),
    CONSTRAINT UQ_Releases_version UNIQUE (version)
);
GO

-- =============================================================================
-- dbo.ReleaseChanges — the changes of a release, grouped by component scope
-- =============================================================================
IF OBJECT_ID('dbo.ReleaseChanges', 'U') IS NULL
CREATE TABLE dbo.ReleaseChanges (
    id         INT           NOT NULL IDENTITY(1,1),
    release_id INT           NOT NULL,
    scope      NVARCHAR(40)  NOT NULL,            -- agents|board|dashboard|config|database|docs
    summary    NVARCHAR(500) NOT NULL,
    detail     NVARCHAR(MAX) NULL,
    sort_order INT           NOT NULL DEFAULT 0,
    CONSTRAINT PK_ReleaseChanges PRIMARY KEY (id),
    CONSTRAINT FK_ReleaseChanges_release FOREIGN KEY (release_id)
        REFERENCES dbo.Releases(id) ON DELETE CASCADE
);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_ReleaseChanges_release')
    CREATE NONCLUSTERED INDEX IX_ReleaseChanges_release
        ON dbo.ReleaseChanges(release_id, sort_order);
GO

-- =============================================================================
-- Stored procedures
-- =============================================================================

-- Newest release — drives the footer's version + release date.
CREATE OR ALTER PROCEDURE dbo.usp_Release_GetLatest
AS
BEGIN
    SET NOCOUNT ON;
    SELECT TOP (1) id, version, release_date, summary
    FROM dbo.Releases
    ORDER BY release_date DESC, version DESC, id DESC;
END
GO

-- All releases (newest first) + all their changes, as two result sets.
-- The board groups recordset[1] (changes) under recordset[0] (releases) by id.
CREATE OR ALTER PROCEDURE dbo.usp_Release_GetAll
AS
BEGIN
    SET NOCOUNT ON;
    SELECT id, version, release_date, summary
    FROM dbo.Releases
    ORDER BY release_date DESC, version DESC, id DESC;

    SELECT release_id, scope, summary, detail, sort_order
    FROM dbo.ReleaseChanges
    ORDER BY release_id DESC, sort_order, id;
END
GO

-- =============================================================================
-- Seed — recent release history reconstructed from git, grouped by scope.
-- Guarded per-version so re-running the migration does not duplicate rows.
-- =============================================================================

-- ── 2026.03.23.0 — PR-driven pipeline + docs/versioning ──────────────────────
IF NOT EXISTS (SELECT 1 FROM dbo.Releases WHERE version = '2026.03.23.0')
BEGIN
    INSERT INTO dbo.Releases (version, release_date, summary)
    VALUES ('2026.03.23.0', '2026-03-23', 'PR-driven Watchman pipeline, Tix task manager, CalVer versioning.');
    DECLARE @r1 INT = SCOPE_IDENTITY();
    INSERT INTO dbo.ReleaseChanges (release_id, scope, summary, detail, sort_order) VALUES
        (@r1, 'agents', 'PR-driven pipeline for Watchman findings',
         'Reviver creates draft PRs/Issues, Developer implements, Reviewer validates, Sharon merges.', 1),
        (@r1, 'agents', 'Add ha-task-manager (Tix) agent + task-management knowledge', NULL, 2),
        (@r1, 'dashboard', 'Comprehensive Mushroom dashboard review & improvements', NULL, 3),
        (@r1, 'docs', 'Add CalVer versioning to CLAUDE.md and README; README + system overview', NULL, 4);
END
GO

-- ── 2026.05.20.0 — provider-agnostic orchestrator + observability console ─────
IF NOT EXISTS (SELECT 1 FROM dbo.Releases WHERE version = '2026.05.20.0')
BEGIN
    INSERT INTO dbo.Releases (version, release_date, summary)
    VALUES ('2026.05.20.0', '2026-05-20', 'Provider-agnostic agent orchestrator, observability console, DB-backed memory.');
    DECLARE @r2 INT = SCOPE_IDENTITY();
    INSERT INTO dbo.ReleaseChanges (release_id, scope, summary, detail, sort_order) VALUES
        (@r2, 'agents', 'Provider-agnostic agent orchestrator (Claude/OpenAI/Ollama)',
         'New :3002 host service runs agents across providers with a shared MCP tool surface.', 1),
        (@r2, 'agents', 'Agent observability console in the task portal',
         'Read-only /agents page: roster, health strip, pipeline & handoff lanes, scheduled triggers.', 2),
        (@r2, 'agents', 'DB-backed conversation memory; console defaults to Ollama', NULL, 3),
        (@r2, 'config', 'Task-board SQL Server backend, service stacks, and DB tooling', NULL, 4);
END
GO

-- ── 2026.06.26.0 — site footer, changelog, report-a-bug, orchestrator hardening
IF NOT EXISTS (SELECT 1 FROM dbo.Releases WHERE version = '2026.06.26.0')
BEGIN
    INSERT INTO dbo.Releases (version, release_date, summary)
    VALUES ('2026.06.26.0', '2026-06-26', 'Site footer with release info, hidden changelog page, Report-a-bug, orchestrator safety hardening.');
    DECLARE @r3 INT = SCOPE_IDENTITY();
    INSERT INTO dbo.ReleaseChanges (release_id, scope, summary, detail, sort_order) VALUES
        (@r3, 'board', 'Add a site footer to the task board and agent console',
         'Footer shows the release date, the version (linking to the changelog), the GitHub repo, and a Report-a-bug action.', 1),
        (@r3, 'board', 'Add a hidden /changelog page',
         'Latest release expanded; older releases collapse below and expand on click, grouped by component.', 2),
        (@r3, 'database', 'Add dbo.Releases + dbo.ReleaseChanges tables and read procedures',
         'Release history now lives in TaskManager and is served via usp_Release_GetLatest / usp_Release_GetAll.', 3),
        (@r3, 'agents', 'Report a bug -> GitHub issue -> fix-plan GitHub Action',
         'The footer files a labelled GitHub issue (auto-fix-plan); a workflow acknowledges it and will draft a fix plan.', 4),
        (@r3, 'agents', 'Orchestrator safety hardening',
         'Handoff cycle detection, eval harness with golden tasks, hardened scheduled-loop launchers.', 5);
END
GO

-- =============================================================================
-- Permissions — ownership-chained model, identical to the dbo.Tasks tables.
-- =============================================================================
GRANT EXECUTE ON dbo.usp_Release_GetLatest TO TaskAppRole;
GRANT EXECUTE ON dbo.usp_Release_GetAll    TO TaskAppRole;
GO

GRANT SELECT ON dbo.Releases       TO TaskAppRole;
GRANT SELECT ON dbo.ReleaseChanges TO TaskAppRole;
GO

PRINT 'dbo Releases / ReleaseChanges tables, procedures, seed, and permissions ready.';
GO

-- =============================================================================
-- 15_deprivilege_app_login.sql  —  Make the TaskAppRole model real (task T108)
-- =============================================================================
-- BEFORE (verified live 2026-11-28): login HA_Task_DBAccess is a sysadmin (so it
--   enters TaskManager as dbo), its database user is also in db_owner, and it is
--   NOT in TaskAppRole. Every GRANT/DENY on TaskAppRole is therefore inert.
-- AFTER: no server role, not db_owner, member of TaskAppRole only.
--
-- ROLLBACK: 15_deprivilege_app_login_rollback.sql
--
-- WHO RUNS THIS (and every later migration)
--   A sysadmin that is NOT HA_Task_DBAccess: the Windows login of the person who
--   administers this SQL instance, with Windows auth. From the repo root in
--   PowerShell (sqlcmd is not on PATH on this machine):
--
--     & "C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE" -S localhost\SQLSERVER2022 -E -C -I -b -i tools\database\15_deprivilege_app_login.sql
--
--   SSMS with Windows auth also works. Avoid these for migrations afterwards:
--     * MCP run_sql_file / execute_statement: they connect as the app login,
--       which can no longer run DDL (intended).
--     * run-sql.js: with MSSQL_USER set it is the app login; without it, the
--       default mssql (tedious) driver has no Windows integrated auth.
--     * run-sql.ps1 uses Windows auth and works, but does not show PRINT output
--       or the result grid, so it hides the verification below.
--   Do NOT put admin credentials into .mcp.json or any .env file.
--   Every later migration that adds an object must GRANT it to TaskAppRole
--   (EXECUTE for procedures; SELECT plus DENY INSERT, UPDATE, DELETE for tables).
--
-- PRE-APPLY CHECKLIST
--   [ ] Confirm nothing outside this repo logs in as HA_Task_DBAccess and needs
--       DDL, direct DML, msdb or server-level views (other projects, SSMS, jobs).
--   [ ] Confirm the admin command above connects: same exe, ... -E -C -Q "SELECT
--       SUSER_SNAME(), IS_SRVROLEMEMBER('sysadmin')"   -> not the app login, 1
--   [ ] Baseline: run the smoke tests below BEFORE applying, so failures that
--       already exist are not blamed on this change.
--   [ ] Take a backup of TaskManager (and keep an admin window open for rollback).
--   [ ] Pick a quiet moment: not during a scheduled sweep or an agent run.
--
-- POST-APPLY CHECKLIST (nothing here restarts anything by itself)
--   [ ] Script ends with "VERIFICATION PASSED".
--   [ ] Recycle pooled connections: restart the ha-task-server container, the
--       orchestrator (:3002), the Hermes container if running, and open new
--       Claude Code / VS Code sessions (new mssql MCP process).
--   [ ] From a NEW MCP session:
--         SELECT USER_NAME(), IS_MEMBER('TaskAppRole'), IS_MEMBER('db_owner'),
--                IS_SRVROLEMEMBER('sysadmin');
--       expect: HA_Task_DBAccess, 1, 0, 0
--   [ ] MCP: task_list, task_get, task_stats, task_audit, task_archive_list,
--       list_tables, list_stored_procedures, execute_query joining dbo._Status;
--       on one throwaway task: task_create, task_update, task_archive; on a
--       second one: task_create, task_delete. (Skip task_bulk_import on the
--       live board: it replaces the whole active set.)
--   [ ] Negative: execute_statement "UPDATE dbo.Tasks SET title = title WHERE 1=0"
--       must fail with a permission error.
--   [ ] :3001 board: load, edit a task, save review, save solution + keywords,
--       solution search, releases/changelog, restore an archived task.
--   [ ] :3002: one agent run -> new rows in chat.Conversations, chat.AgentRuns,
--       chat.McpToolCalls; rate it; open the telemetry view. These writes are
--       best-effort and fail quietly, so check the rows and the log.
--   [ ] After the next full hour: job "TaskManager: Archive Done Tasks (24h)"
--       shows success in its history.
--
-- WHAT STOPS WORKING FOR THE APP LOGIN (intended)
--   DDL, direct DML, run_sql_file, msdb queries, server DMVs, procedure source
--   text (no VIEW DEFINITION), and Job.usp_Task_Archive / Job.usp_Telemetry_Purge
--   (no caller in this repo).
--
-- Idempotent. One batch after USE, so a failed pre-flight stops everything even
-- in a client that keeps going after errors. The sysadmin removal is the LAST
-- change: if anything earlier fails, the app keeps working as before.
-- =============================================================================
USE TaskManager;
GO

SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @app SYSNAME = N'HA_Task_DBAccess';
DECLARE @job SYSNAME = N'TaskManager: Archive Done Tasks (24h)';
DECLARE @sa  SYSNAME = SUSER_SNAME(0x01);          -- 'sa', even if renamed

-- -----------------------------------------------------------------------------
-- 0. Pre-flight
-- -----------------------------------------------------------------------------
IF DB_NAME() <> N'TaskManager'
    THROW 51500, 'Wrong database: expected TaskManager.', 1;
IF ISNULL(IS_SRVROLEMEMBER('sysadmin'), 0) <> 1
    THROW 51501, 'Run this as a sysadmin (Windows auth).', 1;
IF ORIGINAL_LOGIN() = @app OR SUSER_SNAME() = @app
    THROW 51502, 'Do not run this as HA_Task_DBAccess: use a separate admin login.', 1;
IF DATABASE_PRINCIPAL_ID(N'TaskAppRole') IS NULL
    THROW 51503, 'TaskAppRole is missing: run 04_permissions.sql first.', 1;
IF NOT EXISTS (SELECT 1 FROM sys.database_principals
               WHERE name = @app AND type = 'S' AND sid = SUSER_SID(@app))
    THROW 51504, 'Database user HA_Task_DBAccess is missing or orphaned.', 1;

-- Ownership chaining only covers objects with the same owner as the procedure.
IF EXISTS (SELECT 1 FROM sys.objects WHERE is_ms_shipped = 0 AND principal_id IS NOT NULL)
   OR EXISTS (SELECT 1 FROM sys.schemas
              WHERE name IN (N'dbo', N'chat', N'Job') AND principal_id <> DATABASE_PRINCIPAL_ID(N'dbo'))
    THROW 51505, 'Ownership chain broken: an object or schema is not owned by dbo.', 1;

-- Every dbo/chat procedure must already be executable by the role.
IF EXISTS (
    SELECT 1 FROM sys.procedures p
    WHERE SCHEMA_NAME(p.schema_id) IN (N'dbo', N'chat')
      AND NOT EXISTS (SELECT 1 FROM sys.database_permissions dp
                      WHERE dp.class = 1 AND dp.major_id = p.object_id
                        AND dp.grantee_principal_id = DATABASE_PRINCIPAL_ID(N'TaskAppRole')
                        AND dp.permission_name = 'EXECUTE' AND dp.state IN ('G', 'W')))
    THROW 51506, 'A dbo/chat procedure has no EXECUTE grant to TaskAppRole (added after this script?).', 1;

-- -----------------------------------------------------------------------------
-- 1. Database permissions (harmless while the login is still sysadmin)
-- -----------------------------------------------------------------------------
BEGIN TRANSACTION;

    -- Gap: procedures reach these through ownership chaining, but ad hoc reads
    -- (execute_query) would lose them.
    GRANT SELECT ON dbo._Severity    TO TaskAppRole;
    GRANT SELECT ON dbo._Status      TO TaskAppRole;
    GRANT SELECT ON dbo.TaskKeywords TO TaskAppRole;

    -- Same explicit DML deny as every other table.
    DENY INSERT, UPDATE, DELETE ON dbo._Severity      TO TaskAppRole;
    DENY INSERT, UPDATE, DELETE ON dbo._Status        TO TaskAppRole;
    DENY INSERT, UPDATE, DELETE ON dbo.TaskKeywords   TO TaskAppRole;
    DENY INSERT, UPDATE, DELETE ON dbo.Releases       TO TaskAppRole;
    DENY INSERT, UPDATE, DELETE ON dbo.ReleaseChanges TO TaskAppRole;

    IF ISNULL(IS_ROLEMEMBER(N'TaskAppRole', @app), 0) = 0
        ALTER ROLE TaskAppRole ADD MEMBER [HA_Task_DBAccess];

    IF IS_ROLEMEMBER(N'db_owner', @app) = 1
        ALTER ROLE db_owner DROP MEMBER [HA_Task_DBAccess];

COMMIT TRANSACTION;
PRINT 'Database permissions set.';

-- -----------------------------------------------------------------------------
-- 2. SQL Agent job owned by the app login: hand it to sa, so the hourly archive
--    does not depend on the application's privileges.
-- -----------------------------------------------------------------------------
IF EXISTS (SELECT 1 FROM msdb.dbo.sysjobs WHERE name = @job AND owner_sid = SUSER_SID(@app))
BEGIN
    EXEC msdb.dbo.sp_update_job @job_name = @job, @owner_login_name = @sa;
    PRINT 'Archive job owner changed to sa.';
END

IF EXISTS (SELECT 1 FROM msdb.dbo.sysjobs WHERE owner_sid = SUSER_SID(@app))
    THROW 51507, 'Another Agent job is owned by HA_Task_DBAccess. Reassign it, then re-run. sysadmin NOT yet removed.', 1;

-- -----------------------------------------------------------------------------
-- 3. The actual switch
-- -----------------------------------------------------------------------------
IF IS_SRVROLEMEMBER('sysadmin', @app) = 1
    ALTER SERVER ROLE sysadmin DROP MEMBER [HA_Task_DBAccess];
PRINT 'sysadmin removed.';

-- -----------------------------------------------------------------------------
-- 4. Verification, evaluated as the app login (no password needed)
-- -----------------------------------------------------------------------------
DECLARE @fail TABLE (check_name NVARCHAR(300));

EXECUTE AS LOGIN = N'HA_Task_DBAccess';

    INSERT INTO @fail
    SELECT v.check_name
    FROM (VALUES
        (N'not sysadmin',          ISNULL(IS_SRVROLEMEMBER('sysadmin'), 0), 0),
        (N'not db_owner',          ISNULL(IS_MEMBER('db_owner'), 0),        0),
        (N'in TaskAppRole',        ISNULL(IS_MEMBER('TaskAppRole'), 0),     1),
        (N'not mapped to dbo',     CASE WHEN USER_NAME() = N'dbo' THEN 1 ELSE 0 END, 0),
        (N'no CREATE TABLE',       HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'CREATE TABLE'), 0),
        (N'no ALTER on dbo.Tasks', ISNULL(HAS_PERMS_BY_NAME('dbo.Tasks', 'OBJECT', 'ALTER'), 0), 0)
    ) AS v(check_name, actual, expected)
    WHERE v.actual <> v.expected;

    -- A table without SELECT is invisible in sys.tables here, so the expected
    -- list is spelled out.
    INSERT INTO @fail
    SELECT N'table ' + t.name + N': expected SELECT only'
    FROM (VALUES
        (N'dbo.Tasks'), (N'dbo.TasksArchive'), (N'dbo.TasksAudit'), (N'dbo.TaskKeywords'),
        (N'dbo._Severity'), (N'dbo._Status'), (N'dbo.Releases'), (N'dbo.ReleaseChanges'),
        (N'chat.Conversations'), (N'chat.Messages'), (N'chat.AgentRuns'), (N'chat.Handoffs'),
        (N'chat.McpToolCalls'), (N'chat.McpServerStarts')
    ) AS t(name)
    WHERE ISNULL(HAS_PERMS_BY_NAME(t.name, 'OBJECT', 'SELECT'), 0) <> 1
       OR ISNULL(HAS_PERMS_BY_NAME(t.name, 'OBJECT', 'INSERT'), 0) <> 0
       OR ISNULL(HAS_PERMS_BY_NAME(t.name, 'OBJECT', 'UPDATE'), 0) <> 0
       OR ISNULL(HAS_PERMS_BY_NAME(t.name, 'OBJECT', 'DELETE'), 0) <> 0;

    INSERT INTO @fail
    SELECT N'procedure ' + p.name + N': expected EXECUTE'
    FROM (VALUES
        (N'dbo.usp_Task_GetNextId'), (N'dbo.usp_Task_Insert'), (N'dbo.usp_Task_Update'),
        (N'dbo.usp_Task_Delete'), (N'dbo.usp_Task_Archive'), (N'dbo.usp_Task_GetAll'),
        (N'dbo.usp_Task_GetById'), (N'dbo.usp_Task_GetStats'), (N'dbo.usp_Task_BulkImport'),
        (N'dbo.usp_Task_SaveReview'), (N'dbo.usp_Task_SaveSolution'),
        (N'dbo.usp_TaskKeywords_Replace'), (N'dbo.usp_TaskKeywords_GetByTask'),
        (N'dbo.usp_Solution_Search'), (N'dbo.usp_Archive_GetAll'), (N'dbo.usp_Audit_GetByTaskId'),
        (N'dbo.usp_Release_GetLatest'), (N'dbo.usp_Release_GetAll'),
        (N'chat.usp_Conversation_Create'), (N'chat.usp_Message_Add'),
        (N'chat.usp_Conversation_GetMessages'), (N'chat.usp_Conversation_List'),
        (N'chat.usp_Conversation_Delete'), (N'chat.usp_Run_Record'),
        (N'chat.usp_Run_SetVerdict'), (N'chat.usp_Run_List'), (N'chat.usp_Handoff_Record'),
        (N'chat.usp_Handoff_GetChain'), (N'chat.usp_McpToolCall_Record'),
        (N'chat.usp_McpServerStart_Record'), (N'chat.usp_Telemetry_ToolLatency'),
        (N'chat.usp_Telemetry_RunLatency'), (N'chat.usp_Telemetry_ServerStarts')
    ) AS p(name)
    WHERE ISNULL(HAS_PERMS_BY_NAME(p.name, 'OBJECT', 'EXECUTE'), 0) <> 1;

REVERT;

IF EXISTS (SELECT 1 FROM @fail)
BEGIN
    SELECT check_name AS failed_check FROM @fail;
    THROW 51510, 'VERIFICATION FAILED (changes are applied). Review the list; run the rollback if the board is broken.', 1;
END

PRINT 'VERIFICATION PASSED. Now work through the post-apply checklist.';
GO

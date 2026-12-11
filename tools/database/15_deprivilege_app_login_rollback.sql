-- =============================================================================
-- 15_deprivilege_app_login_rollback.sql  —  Undo 15_deprivilege_app_login.sql
-- =============================================================================
-- Restores the state verified on 2026-11-28: HA_Task_DBAccess is sysadmin and
-- db_owner, not in TaskAppRole, and owns the hourly archive job. This brings the
-- over-privilege back, so use it to recover, then fix the gap and re-apply.
--
-- Run from the repo root in PowerShell as a sysadmin with Windows auth (the app
-- login cannot restore itself):
--
--     & "C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE" -S localhost\SQLSERVER2022 -E -C -I -b -i tools\database\15_deprivilege_app_login_rollback.sql
--
-- EMERGENCY one-liner (restores service on its own):
--     ALTER SERVER ROLE sysadmin ADD MEMBER [HA_Task_DBAccess];
--
-- VERIFY
--   [ ] Script prints "ROLLBACK COMPLETE".
--   [ ] Recycle connections (ha-task-server, orchestrator, Hermes, new MCP
--       session), then:
--         SELECT USER_NAME(), IS_MEMBER('TaskAppRole'), IS_MEMBER('db_owner'),
--                IS_SRVROLEMEMBER('sysadmin');       -- expect: dbo, 0, 1, 1
--   [ ] task_list works from MCP and the :3001 board loads.
--
-- Idempotent.
-- =============================================================================
USE TaskManager;
GO

SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @app SYSNAME = N'HA_Task_DBAccess';
DECLARE @job SYSNAME = N'TaskManager: Archive Done Tasks (24h)';

IF DB_NAME() <> N'TaskManager'
    THROW 51520, 'Wrong database: expected TaskManager.', 1;
IF ISNULL(IS_SRVROLEMEMBER('sysadmin'), 0) <> 1
    THROW 51521, 'Run this as a sysadmin (Windows auth).', 1;

-- 1. Service first.
IF IS_SRVROLEMEMBER('sysadmin', @app) = 0
    ALTER SERVER ROLE sysadmin ADD MEMBER [HA_Task_DBAccess];

-- 2. Database memberships and the permissions script 15 added. TaskKeywords and
--    the lookup tables had no TaskAppRole permissions before; Releases and
--    ReleaseChanges keep their earlier SELECT grant (script 12).
BEGIN TRANSACTION;

    IF ISNULL(IS_ROLEMEMBER(N'db_owner', @app), 0) = 0
        ALTER ROLE db_owner ADD MEMBER [HA_Task_DBAccess];

    IF IS_ROLEMEMBER(N'TaskAppRole', @app) = 1
        ALTER ROLE TaskAppRole DROP MEMBER [HA_Task_DBAccess];

    REVOKE SELECT, INSERT, UPDATE, DELETE ON dbo._Severity      FROM TaskAppRole;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON dbo._Status        FROM TaskAppRole;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON dbo.TaskKeywords   FROM TaskAppRole;
    REVOKE INSERT, UPDATE, DELETE         ON dbo.Releases       FROM TaskAppRole;
    REVOKE INSERT, UPDATE, DELETE         ON dbo.ReleaseChanges FROM TaskAppRole;

COMMIT TRANSACTION;

-- 3. Job owner as it was.
IF EXISTS (SELECT 1 FROM msdb.dbo.sysjobs WHERE name = @job)
    EXEC msdb.dbo.sp_update_job @job_name = @job, @owner_login_name = @app;

PRINT 'ROLLBACK COMPLETE.';
GO

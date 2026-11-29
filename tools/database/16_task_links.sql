-- =============================================================================
-- 16_task_links.sql  —  Task dependencies ("blocked by")
-- =============================================================================
-- Adds dbo.TaskLinks, view dbo.vw_TaskLinks, proc dbo.usp_TaskLinks_Replace, and
-- makes usp_Task_Delete drop a deleted task's links.
-- A blocker is OPEN while it is an active task with a non-terminal status.
-- Run with Windows auth (see the header of 15_deprivilege_app_login.sql):
--   SQLCMD -S localhost\SQLSERVER2022 -E -C -I -b -i tools\database\16_task_links.sql
-- ROLLBACK: 16_task_links_rollback.sql. Idempotent.
-- =============================================================================
USE TaskManager;
GO

IF OBJECT_ID('dbo.TaskLinks') IS NULL
    CREATE TABLE dbo.TaskLinks (
        task_id       VARCHAR(8)   NOT NULL,   -- the blocked task
        depends_on_id VARCHAR(8)   NOT NULL,   -- the blocker
        created_at    DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
        -- No FKs: tasks move between Tasks and TasksArchive.
        CONSTRAINT PK_TaskLinks      PRIMARY KEY (task_id, depends_on_id),
        CONSTRAINT CK_TaskLinks_self CHECK (task_id <> depends_on_id)
    );
GO

CREATE OR ALTER VIEW dbo.vw_TaskLinks AS
    SELECT l.task_id, l.depends_on_id,
           CAST(CASE WHEN s.is_terminal = 0 THEN 1 ELSE 0 END AS BIT) AS is_open
    FROM dbo.TaskLinks l
    LEFT JOIN dbo.Tasks   t ON t.id = l.depends_on_id
    LEFT JOIN dbo._Status s ON s.id = t.status_id;
GO

-- Replaces the full blocker list of one task. @depends_on is a JSON array of IDs.
CREATE OR ALTER PROCEDURE dbo.usp_TaskLinks_Replace
    @task_id    VARCHAR(8),
    @depends_on NVARCHAR(MAX)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    IF ISNULL(ISJSON(@depends_on), 0) <> 1 OR LEFT(LTRIM(@depends_on), 1) <> N'['
        THROW 50010, 'depends_on must be a JSON array of task IDs.', 1;

    DECLARE @raw TABLE (id NVARCHAR(4000) NULL);
    INSERT INTO @raw SELECT UPPER(TRIM([value])) FROM OPENJSON(@depends_on);

    IF EXISTS (SELECT 1 FROM @raw r
               WHERE r.id IS NULL
                  OR NOT EXISTS (SELECT 1 FROM dbo.Tasks        t WHERE t.id = r.id)
                 AND NOT EXISTS (SELECT 1 FROM dbo.TasksArchive a WHERE a.id = r.id))
        THROW 50012, 'Unknown blocker task ID.', 1;

    DECLARE @new TABLE (id VARCHAR(8) PRIMARY KEY);
    INSERT INTO @new SELECT DISTINCT CAST(id AS VARCHAR(8)) FROM @raw;

    IF EXISTS (SELECT 1 FROM @new WHERE id = @task_id)
        THROW 50011, 'A task cannot block itself.', 1;

    BEGIN TRANSACTION;

    -- Serialize writers so two concurrent saves cannot create a cycle.
    DECLARE @lock INT = (SELECT COUNT(*) FROM dbo.TaskLinks WITH (TABLOCKX, HOLDLOCK));

    IF NOT EXISTS (SELECT 1 FROM dbo.Tasks WHERE id = @task_id)
        THROW 50002, 'Task not found.', 1;

    -- Cycle check: walk upwards from the new blockers, ignoring the links being replaced.
    ;WITH reach AS (
        SELECT id FROM @new
        UNION ALL
        SELECT l.depends_on_id
        FROM reach r
        JOIN dbo.TaskLinks l ON l.task_id = r.id AND l.task_id <> @task_id
    )
    SELECT @lock = COUNT(*) FROM reach WHERE id = @task_id;
    IF @lock > 0
        THROW 50013, 'Circular dependency: a blocker already depends on this task.', 1;

    DECLARE @old NVARCHAR(MAX) =
        (SELECT STRING_AGG(depends_on_id, ',') WITHIN GROUP (ORDER BY depends_on_id)
         FROM dbo.TaskLinks WHERE task_id = @task_id);
    DECLARE @now NVARCHAR(MAX) =
        (SELECT STRING_AGG(id, ',') WITHIN GROUP (ORDER BY id) FROM @new);

    IF ISNULL(@old, N'') <> ISNULL(@now, N'')
    BEGIN
        DELETE FROM dbo.TaskLinks WHERE task_id = @task_id;
        INSERT INTO dbo.TaskLinks (task_id, depends_on_id) SELECT @task_id, id FROM @new;
        INSERT INTO dbo.TasksAudit (task_id, action, field_name, old_value, new_value)
        VALUES (@task_id, 'UPDATE', 'blocked_by', @old, @now);
    END

    COMMIT TRANSACTION;

    SELECT task_id, depends_on_id, is_open FROM dbo.vw_TaskLinks
    WHERE task_id = @task_id ORDER BY depends_on_id;
END
GO

CREATE OR ALTER PROCEDURE dbo.usp_Task_Delete
    @id VARCHAR(8)
AS
BEGIN
    SET NOCOUNT ON;
    BEGIN TRY
        DECLARE @ctx VARBINARY(128) =
            CAST('SP' AS VARBINARY(2)) + CAST(REPLICATE(CHAR(0), 126) AS VARBINARY(126));
        SET CONTEXT_INFO @ctx;

        BEGIN TRANSACTION;

        IF NOT EXISTS (SELECT 1 FROM dbo.Tasks WHERE id = @id)
            THROW 50002, 'Task not found.', 1;

        INSERT INTO dbo.TasksAudit (task_id, action, field_name, old_value, new_value)
        VALUES (@id, 'DELETE', NULL, NULL, NULL);

        DELETE FROM dbo.Tasks WHERE id = @id;
        DELETE FROM dbo.TaskLinks WHERE task_id = @id OR depends_on_id = @id;

        COMMIT TRANSACTION;
        SET CONTEXT_INFO 0x00;

    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK;
        SET CONTEXT_INFO 0x00;
        THROW;
    END CATCH
END
GO

GRANT SELECT  ON dbo.TaskLinks             TO TaskAppRole;
DENY  INSERT, UPDATE, DELETE ON dbo.TaskLinks TO TaskAppRole;
GRANT SELECT  ON dbo.vw_TaskLinks          TO TaskAppRole;
GRANT EXECUTE ON dbo.usp_TaskLinks_Replace TO TaskAppRole;
GO

PRINT '16_task_links applied.';
GO

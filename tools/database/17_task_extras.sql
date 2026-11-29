-- =============================================================================
-- 17_task_extras.sql  —  Due dates, templates + recurrence, saved views,
--                        soft delete and proper restore
-- =============================================================================
-- Run with Windows auth:
--   SQLCMD -S localhost\SQLSERVER2022 -E -C -I -b -i tools\database\17_task_extras.sql
-- ROLLBACK: 17_task_extras_rollback.sql. Idempotent.
-- =============================================================================
USE TaskManager;
GO

IF OBJECT_ID('dbo.TaskDue') IS NULL
    CREATE TABLE dbo.TaskDue (
        task_id  VARCHAR(8) NOT NULL CONSTRAINT PK_TaskDue PRIMARY KEY,
        due_date DATE       NOT NULL
    );

-- A template with repeat_every set is a recurring task.
IF OBJECT_ID('dbo.TaskTemplates') IS NULL
    CREATE TABLE dbo.TaskTemplates (
        template_id  INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TaskTemplates PRIMARY KEY,
        title        NVARCHAR(500) NOT NULL,
        description  NVARCHAR(MAX) NULL,
        severity_id  SMALLINT      NOT NULL CONSTRAINT FK_TaskTemplates_sev REFERENCES dbo._Severity(id),
        category     NVARCHAR(50)  NOT NULL
            CONSTRAINT CK_TaskTemplates_category CHECK (category IN ('automation','script','fix','dashboard','config','feature')),
        agent        NVARCHAR(60)  NOT NULL
            CONSTRAINT CK_TaskTemplates_agent CHECK (agent IN ('unassigned','ha-developer','ha-reviewer','ha-reviver','ha-dashboard-designer','ha-task-manager')),
        [plan]       NVARCHAR(MAX) NULL,
        repeat_every VARCHAR(7)    NULL
            CONSTRAINT CK_TaskTemplates_every CHECK (repeat_every IN ('daily','weekly','monthly')),
        next_run     DATE          NULL,
        last_task_id VARCHAR(8)    NULL,
        CONSTRAINT CK_TaskTemplates_schedule CHECK (repeat_every IS NULL OR next_run IS NOT NULL)
    );

IF OBJECT_ID('dbo.SavedViews') IS NULL
    CREATE TABLE dbo.SavedViews (
        name    NVARCHAR(60)  NOT NULL CONSTRAINT PK_SavedViews PRIMARY KEY,
        filters NVARCHAR(MAX) NOT NULL CONSTRAINT CK_SavedViews_json CHECK (ISJSON(filters) = 1)
    );
GO

CREATE OR ALTER PROCEDURE dbo.usp_TaskDue_Set
    @task_id  VARCHAR(8),
    @due_date DATE = NULL          -- NULL clears
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    BEGIN TRANSACTION;
    IF NOT EXISTS (SELECT 1 FROM dbo.Tasks WHERE id = @task_id)
        THROW 50002, 'Task not found.', 1;
    DECLARE @old DATE = (SELECT due_date FROM dbo.TaskDue WITH (UPDLOCK, HOLDLOCK) WHERE task_id = @task_id);
    IF ISNULL(@old, '19000101') <> ISNULL(@due_date, '19000101')
    BEGIN
        DELETE FROM dbo.TaskDue WHERE task_id = @task_id;
        IF @due_date IS NOT NULL
            INSERT INTO dbo.TaskDue (task_id, due_date) VALUES (@task_id, @due_date);
        INSERT INTO dbo.TasksAudit (task_id, action, field_name, old_value, new_value)
        VALUES (@task_id, 'UPDATE', 'due_date', CONVERT(NVARCHAR(10), @old, 23), CONVERT(NVARCHAR(10), @due_date, 23));
    END
    COMMIT TRANSACTION;
END
GO

CREATE OR ALTER PROCEDURE dbo.usp_Template_Save
    @template_id  INT           = NULL,   -- NULL inserts
    @title        NVARCHAR(500),
    @description  NVARCHAR(MAX) = NULL,
    @severity_id  SMALLINT      = 2,
    @category     NVARCHAR(50)  = 'automation',
    @agent        NVARCHAR(60)  = 'unassigned',
    @plan         NVARCHAR(MAX) = NULL,
    @repeat_every VARCHAR(7)    = NULL,
    @next_run     DATE          = NULL
AS
BEGIN
    SET NOCOUNT ON;
    IF NULLIF(TRIM(@title), N'') IS NULL THROW 50014, 'Template title is required.', 1;
    IF @repeat_every IS NULL SET @next_run = NULL;
    ELSE IF @next_run IS NULL SET @next_run = CAST(SYSDATETIME() AS DATE);

    IF @template_id IS NULL
    BEGIN
        INSERT INTO dbo.TaskTemplates (title, description, severity_id, category, agent, [plan], repeat_every, next_run)
        VALUES (@title, @description, @severity_id, @category, @agent, @plan, @repeat_every, @next_run);
        SELECT CAST(SCOPE_IDENTITY() AS INT) AS template_id;
    END
    ELSE
    BEGIN
        UPDATE dbo.TaskTemplates
        SET title = @title, description = @description, severity_id = @severity_id, category = @category,
            agent = @agent, [plan] = @plan, repeat_every = @repeat_every, next_run = @next_run
        WHERE template_id = @template_id;
        IF @@ROWCOUNT = 0 THROW 50002, 'Template not found.', 1;
        SELECT @template_id AS template_id;
    END
END
GO

CREATE OR ALTER PROCEDURE dbo.usp_Template_Delete
    @template_id INT
AS
BEGIN
    SET NOCOUNT ON;
    DELETE FROM dbo.TaskTemplates WHERE template_id = @template_id;
END
GO

-- Files one task for every due recurring template. Missed periods are skipped,
-- not back-filled. Safe to call at any frequency.
CREATE OR ALTER PROCEDURE dbo.usp_Recurrence_RunDue
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    DECLARE @today DATE = CAST(SYSDATETIME() AS DATE);
    DECLARE @id INT = 0;

    WHILE 1 = 1
    BEGIN
        BEGIN TRANSACTION;
        SET @id = (SELECT TOP (1) template_id FROM dbo.TaskTemplates WITH (UPDLOCK, HOLDLOCK)
                   WHERE repeat_every IS NOT NULL AND next_run <= @today AND template_id > @id
                   ORDER BY template_id);
        IF @id IS NULL BEGIN COMMIT TRANSACTION; BREAK; END

        DECLARE @title NVARCHAR(500), @description NVARCHAR(MAX), @severity_id SMALLINT, @category NVARCHAR(50),
                @agent NVARCHAR(60), @plan NVARCHAR(MAX), @every VARCHAR(7), @next DATE,
                @source NVARCHAR(500), @task_id VARCHAR(8), @step INT = 0;
        SELECT @title = title, @description = description, @severity_id = severity_id, @category = category,
               @agent = agent, @plan = [plan], @every = repeat_every, @next = next_run
        FROM dbo.TaskTemplates WHERE template_id = @id;

        DECLARE @from DATE = @next;
        WHILE @next <= @today
        BEGIN
            SET @step += 1;
            SET @next = CASE @every
                WHEN 'daily'  THEN DATEADD(DAY,   @step, @from)
                WHEN 'weekly' THEN DATEADD(WEEK,  @step, @from)
                ELSE               DATEADD(MONTH, @step, @from) END;
        END

        EXEC dbo.usp_Task_GetNextId @next_id = @task_id OUTPUT;
        SET @source = CONCAT(N'recurring:', @id);
        EXEC dbo.usp_Task_Insert @id = @task_id, @title = @title, @description = @description,
             @severity_id = @severity_id, @category = @category, @agent = @agent,
             @source = @source, @plan = @plan;

        UPDATE dbo.TaskTemplates SET next_run = @next, last_task_id = @task_id WHERE template_id = @id;
        COMMIT TRANSACTION;
    END
END
GO

CREATE OR ALTER PROCEDURE dbo.usp_SavedView_Save
    @name    NVARCHAR(60),
    @filters NVARCHAR(MAX) = NULL       -- NULL deletes
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    BEGIN TRANSACTION;
    DELETE FROM dbo.SavedViews WHERE name = @name;
    IF @filters IS NOT NULL INSERT INTO dbo.SavedViews (name, filters) VALUES (@name, @filters);
    COMMIT TRANSACTION;
END
GO

-- Delete is now a soft delete: the task moves to TasksArchive and can be restored.
CREATE OR ALTER PROCEDURE dbo.usp_Task_Delete
    @id VARCHAR(8)
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    BEGIN TRANSACTION;
    IF NOT EXISTS (SELECT 1 FROM dbo.Tasks WHERE id = @id)
        THROW 50002, 'Task not found.', 1;
    -- Copies left behind by the old restore path would collide on the primary key.
    DECLARE @ctx VARBINARY(128) =
        CAST('SP' AS VARBINARY(2)) + CAST(REPLICATE(CHAR(0), 126) AS VARBINARY(126));
    SET CONTEXT_INFO @ctx;
    DELETE FROM dbo.TasksArchive WHERE id = @id;
    EXEC dbo.usp_Task_Archive @id = @id, @archived_reason = N'deleted';
    SET CONTEXT_INFO 0x00;
    COMMIT TRANSACTION;
END
GO

-- Moves an archived task back, keeping its review and solution.
CREATE OR ALTER PROCEDURE dbo.usp_Task_Restore
    @id VARCHAR(8)
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    BEGIN TRY
        BEGIN TRANSACTION;
        IF NOT EXISTS (SELECT 1 FROM dbo.TasksArchive WHERE id = @id)
            THROW 50002, 'Archive record not found.', 1;
        IF EXISTS (SELECT 1 FROM dbo.Tasks WHERE id = @id)
            THROW 50015, 'Task already exists in active set.', 1;

        DECLARE @ctx VARBINARY(128) =
            CAST('SP' AS VARBINARY(2)) + CAST(REPLICATE(CHAR(0), 126) AS VARBINARY(126));
        SET CONTEXT_INFO @ctx;

        INSERT INTO dbo.Tasks
            (id, title, description, severity_id, category, status_id, agent, model,
             [source], [plan], log_count, notes, created_at, updated_at,
             plan_review, plan_review_at, plan_review_provider, plan_review_model, plan_review_type,
             solution, solution_at, solution_provider, solution_model, solution_status)
        SELECT
            id, title, description, severity_id, category, status_id, agent, model,
            [source], [plan], log_count, notes, created_at, SYSUTCDATETIME(),
            plan_review, plan_review_at, plan_review_provider, plan_review_model, plan_review_type,
            solution, solution_at, solution_provider, solution_model, solution_status
        FROM dbo.TasksArchive WHERE id = @id;

        DELETE FROM dbo.TasksArchive WHERE id = @id;
        INSERT INTO dbo.TasksAudit (task_id, action, field_name, old_value, new_value)
        VALUES (@id, 'INSERT', NULL, NULL, N'restored');

        SET CONTEXT_INFO 0x00;
        COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK;
        SET CONTEXT_INFO 0x00;
        THROW;
    END CATCH
END
GO

GRANT SELECT ON dbo.TaskDue       TO TaskAppRole;
GRANT SELECT ON dbo.TaskTemplates TO TaskAppRole;
GRANT SELECT ON dbo.SavedViews    TO TaskAppRole;
DENY INSERT, UPDATE, DELETE ON dbo.TaskDue       TO TaskAppRole;
DENY INSERT, UPDATE, DELETE ON dbo.TaskTemplates TO TaskAppRole;
DENY INSERT, UPDATE, DELETE ON dbo.SavedViews    TO TaskAppRole;
GRANT EXECUTE ON dbo.usp_TaskDue_Set       TO TaskAppRole;
GRANT EXECUTE ON dbo.usp_Template_Save     TO TaskAppRole;
GRANT EXECUTE ON dbo.usp_Template_Delete   TO TaskAppRole;
GRANT EXECUTE ON dbo.usp_Recurrence_RunDue TO TaskAppRole;
GRANT EXECUTE ON dbo.usp_SavedView_Save    TO TaskAppRole;
GRANT EXECUTE ON dbo.usp_Task_Restore      TO TaskAppRole;
GO

PRINT '17_task_extras applied.';
GO

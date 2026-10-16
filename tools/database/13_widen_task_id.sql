-- =============================================================================
-- 13_widen_task_id.sql  —  Widen task IDs from CHAR(4) (T000-T999) to
--                          VARCHAR(8), allowing T1000..T99999.
--
-- WHY: usp_Task_GetNextId THROWS 50001 ('Task ID space T001-T999 exhausted')
-- once the highest suffix reaches 999, and IDs are never reused — the generator
-- takes MAX over Tasks UNION TasksArchive. Recurring jobs that file tasks
-- forever (the scheduled watchman + upgrade-check sweeps) consume the space
-- permanently, so the ceiling is a real deadline, not a theoretical one.
--
-- APPROACH: variable-width IDs, NO renumbering. Existing T001-T999 rows are left
-- byte-for-byte untouched — they are referenced from commit messages, task
-- notes and descriptions, so renumbering them to T0001 would invalidate live
-- references for no gain. Zero-padding continues below 1000, so the successor of
-- T999 is T1000.
--
-- Four columns hold a task ID (verified against sys.columns, not just the
-- migration files):
--   dbo.Tasks.id, dbo.TasksArchive.id, dbo.TasksAudit.task_id,
--   dbo.TaskKeywords.task_id
--
-- ALTER COLUMN is blocked while a column participates in an index — as a key OR
-- as an INCLUDE column — so every such index is dropped and recreated here
-- exactly as it was found.
--
-- NOTE: no data UPDATE is performed. CHAR(4) values are exactly 4 characters
-- ('T086'), so the widening carries no trailing whitespace, and dbo.Tasks has a
-- trigger that blocks direct DML anyway (see 03_trigger.sql).
--
-- Run against: localhost\SQLSERVER2022 / TaskManager (after 12_releases_changelog.sql).
-- Idempotent: the whole body is guarded on Tasks.id still being CHAR.
-- =============================================================================
USE TaskManager;
GO

IF EXISTS (
    SELECT 1 FROM sys.columns c
    JOIN sys.types ty ON ty.user_type_id = c.user_type_id
    WHERE c.object_id = OBJECT_ID('dbo.Tasks') AND c.name = 'id' AND ty.name = 'char'
)
BEGIN
    PRINT 'Widening task ID columns CHAR(4) -> VARCHAR(8)...';

    -- --- 1. Drop the blocking indexes / constraints --------------------------
    ALTER TABLE dbo.Tasks        DROP CONSTRAINT CK_Tasks_id_fmt;
    ALTER TABLE dbo.Tasks        DROP CONSTRAINT PK_Tasks;
    ALTER TABLE dbo.TasksArchive DROP CONSTRAINT PK_TasksArchive;
    ALTER TABLE dbo.TaskKeywords DROP CONSTRAINT UQ_TaskKeywords_task_kw;

    DROP INDEX IX_Audit_task_id ON dbo.TasksAudit;
    DROP INDEX IX_TKW_task_id   ON dbo.TaskKeywords;
    DROP INDEX IX_TKW_keyword   ON dbo.TaskKeywords;   -- INCLUDEs task_id
    DROP INDEX IX_TKW_cat_kw    ON dbo.TaskKeywords;   -- INCLUDEs task_id

    -- --- 2. Widen the columns ------------------------------------------------
    ALTER TABLE dbo.Tasks        ALTER COLUMN id      VARCHAR(8) NOT NULL;
    ALTER TABLE dbo.TasksArchive ALTER COLUMN id      VARCHAR(8) NOT NULL;
    ALTER TABLE dbo.TasksAudit   ALTER COLUMN task_id VARCHAR(8) NOT NULL;
    ALTER TABLE dbo.TaskKeywords ALTER COLUMN task_id VARCHAR(8) NOT NULL;

    -- --- 3. Recreate constraints / indexes -----------------------------------
    ALTER TABLE dbo.Tasks        ADD CONSTRAINT PK_Tasks        PRIMARY KEY CLUSTERED (id);
    ALTER TABLE dbo.TasksArchive ADD CONSTRAINT PK_TasksArchive PRIMARY KEY CLUSTERED (id);

    -- T-SQL LIKE has no quantifiers, so the widths are spelled out.
    -- 3 digits keeps every historical ID valid; 4-5 give headroom to T99999.
    ALTER TABLE dbo.Tasks ADD CONSTRAINT CK_Tasks_id_fmt CHECK (
           id LIKE 'T[0-9][0-9][0-9]'
        OR id LIKE 'T[0-9][0-9][0-9][0-9]'
        OR id LIKE 'T[0-9][0-9][0-9][0-9][0-9]'
    );

    ALTER TABLE dbo.TaskKeywords
        ADD CONSTRAINT UQ_TaskKeywords_task_kw UNIQUE NONCLUSTERED (task_id, keyword);

    CREATE NONCLUSTERED INDEX IX_Audit_task_id ON dbo.TasksAudit (task_id);

    CREATE NONCLUSTERED INDEX IX_TKW_task_id ON dbo.TaskKeywords (task_id)
        INCLUDE (keyword, kw_category);
    CREATE NONCLUSTERED INDEX IX_TKW_keyword ON dbo.TaskKeywords (keyword)
        INCLUDE (task_id, kw_category);
    CREATE NONCLUSTERED INDEX IX_TKW_cat_kw  ON dbo.TaskKeywords (kw_category, keyword)
        INCLUDE (task_id);

    PRINT 'Task ID columns widened to VARCHAR(8).';
END
ELSE
    PRINT 'Task ID columns already widened — nothing to do.';
GO

-- =============================================================================
-- usp_Task_GetNextId — rewritten for variable-width IDs.
--
-- The old body hardcoded SUBSTRING(id, 2, 3), which reads 'T1000' as 100. That
-- would compute a LOWER max than reality and hand back an already-issued ID,
-- failing on the primary key. LEN(id) - 1 takes the whole numeric suffix
-- whatever its width.
-- =============================================================================
CREATE OR ALTER PROCEDURE dbo.usp_Task_GetNextId
    @next_id VARCHAR(8) OUTPUT
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @max_num INT;

    SELECT @max_num = MAX(CAST(SUBSTRING(id, 2, LEN(id) - 1) AS INT))
    FROM (
        SELECT id FROM dbo.Tasks
        UNION ALL
        SELECT id FROM dbo.TasksArchive
    ) combined;

    SET @max_num = ISNULL(@max_num, 0);

    IF @max_num >= 99999
        THROW 50001, 'Task ID space T001-T99999 exhausted. Extend the schema to support wider IDs.', 1;

    -- Keep 3-digit zero-padding below 1000 so historical IDs stay well-formed
    -- (T087, not T87); above it, let the number run at its natural width.
    SET @next_id = 'T' + CASE
        WHEN @max_num + 1 <= 999 THEN RIGHT('000' + CAST(@max_num + 1 AS VARCHAR(5)), 3)
        ELSE CAST(@max_num + 1 AS VARCHAR(5))
    END;
END
GO

GRANT EXECUTE ON dbo.usp_Task_GetNextId TO TaskAppRole;
GO

-- =============================================================================
-- 18_run_cost_columns.sql  —  Cost telemetry for chat.AgentRuns
-- =============================================================================
-- Why: cost-per-finished-task (loop-engineering.md § Context & cost discipline).
-- AgentRuns recorded only plain input/output tokens; with prompt caching almost
-- all input is cache reads, so the real cost driver was invisible. Adds:
--   cache_read_tokens, cache_write_tokens, cost_usd (CLI client-side estimate),
--   task_id (board task the run worked on, e.g. T344; NULL when unknown).
--
-- ⚠️ Schema migration = explicitly approved DBA action (CLAUDE.md board rules).
-- Run with Windows auth only after Sharon approves:
--   SQLCMD -S localhost\SQLSERVER2022 -E -C -I -b -i tools\database\18_run_cost_columns.sql
-- Then set RUN_COST_COLUMNS=1 in services/ha-agent-orchestrator/.env and restart
-- the orchestrator (:3002) so db.js starts sending the new parameters.
-- ROLLBACK: 18_run_cost_columns_rollback.sql. Idempotent.
-- =============================================================================
USE TaskManager;
GO

IF COL_LENGTH('chat.AgentRuns', 'cache_read_tokens') IS NULL
    ALTER TABLE chat.AgentRuns ADD cache_read_tokens INT NULL;
IF COL_LENGTH('chat.AgentRuns', 'cache_write_tokens') IS NULL
    ALTER TABLE chat.AgentRuns ADD cache_write_tokens INT NULL;
IF COL_LENGTH('chat.AgentRuns', 'cost_usd') IS NULL
    ALTER TABLE chat.AgentRuns ADD cost_usd DECIMAL(10,4) NULL;
IF COL_LENGTH('chat.AgentRuns', 'task_id') IS NULL
    ALTER TABLE chat.AgentRuns ADD task_id VARCHAR(8) NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_AgentRuns_task_id' AND object_id = OBJECT_ID('chat.AgentRuns'))
    CREATE INDEX IX_AgentRuns_task_id ON chat.AgentRuns (task_id) WHERE task_id IS NOT NULL;
GO

-- Body mirrors 14_telemetry.sql; new parameters are optional with defaults.
CREATE OR ALTER PROCEDURE chat.usp_Run_Record
    @conversation_id UNIQUEIDENTIFIER = NULL,
    @chain_id        UNIQUEIDENTIFIER = NULL,
    @agent           NVARCHAR(60),
    @provider        NVARCHAR(20),
    @model           NVARCHAR(80),
    @mode            NVARCHAR(10)  = 'read-only',
    @servers         NVARCHAR(400) = NULL,
    @prompt          NVARCHAR(MAX) = NULL,
    @tool_calls      INT = 0,
    @tool_errors     INT = 0,
    @hit_max_turns   BIT = 0,
    @fabricated      BIT = 0,
    @input_tokens    INT = NULL,
    @output_tokens   INT = NULL,
    @note            NVARCHAR(200) = NULL,
    @started_at          DATETIME2(3) = NULL,
    @duration_ms         INT = NULL,
    @cli_duration_ms     INT = NULL,
    @cli_api_duration_ms INT = NULL,
    @cache_read_tokens   INT = NULL,
    @cache_write_tokens  INT = NULL,
    @cost_usd            DECIMAL(10,4) = NULL,
    @task_id             VARCHAR(8) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @id UNIQUEIDENTIFIER = NEWID();
    INSERT INTO chat.AgentRuns
        (run_id, conversation_id, chain_id, agent, provider, model, mode, servers,
         prompt, tool_calls, tool_errors, hit_max_turns, fabricated,
         input_tokens, output_tokens, note,
         started_at, duration_ms, cli_duration_ms, cli_api_duration_ms,
         cache_read_tokens, cache_write_tokens, cost_usd, task_id)
    VALUES
        (@id, @conversation_id, @chain_id, @agent, @provider, @model, @mode, @servers,
         @prompt, @tool_calls, @tool_errors, @hit_max_turns, @fabricated,
         @input_tokens, @output_tokens, @note,
         @started_at, @duration_ms, @cli_duration_ms, @cli_api_duration_ms,
         @cache_read_tokens, @cache_write_tokens, @cost_usd, @task_id);
    SELECT @id AS run_id;
END
GO

-- Expose the new columns through GET /api/runs (read side of cost-per-task).
-- Body mirrors 11_agent_runs_handoffs.sql plus the four new columns.
CREATE OR ALTER PROCEDURE chat.usp_Run_List
    @limit INT = 50
AS
BEGIN
    SET NOCOUNT ON;
    SELECT TOP (@limit)
        run_id, conversation_id, chain_id, agent, provider, model, mode,
        servers, tool_calls, tool_errors, hit_max_turns, fabricated,
        input_tokens, output_tokens, verdict, note, created_at,
        cache_read_tokens, cache_write_tokens, cost_usd, task_id
    FROM chat.AgentRuns
    ORDER BY created_at DESC;
END
GO

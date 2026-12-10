-- =============================================================================
-- 18_run_cost_columns_rollback.sql  —  Undo 18_run_cost_columns.sql
-- =============================================================================
-- First unset RUN_COST_COLUMNS in services/ha-agent-orchestrator/.env and
-- restart the orchestrator, otherwise recordRun calls fail (too many arguments).
--   SQLCMD -S localhost\SQLSERVER2022 -E -C -I -b -i tools\database\18_run_cost_columns_rollback.sql
-- =============================================================================
USE TaskManager;
GO

-- Restore the 11_agent_runs_handoffs.sql run-list columns.
CREATE OR ALTER PROCEDURE chat.usp_Run_List
    @limit INT = 50
AS
BEGIN
    SET NOCOUNT ON;
    SELECT TOP (@limit)
        run_id, conversation_id, chain_id, agent, provider, model, mode,
        servers, tool_calls, tool_errors, hit_max_turns, fabricated,
        input_tokens, output_tokens, verdict, note, created_at
    FROM chat.AgentRuns
    ORDER BY created_at DESC;
END
GO

-- Restore the 14_telemetry.sql procedure signature.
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
    @cli_api_duration_ms INT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @id UNIQUEIDENTIFIER = NEWID();
    INSERT INTO chat.AgentRuns
        (run_id, conversation_id, chain_id, agent, provider, model, mode, servers,
         prompt, tool_calls, tool_errors, hit_max_turns, fabricated,
         input_tokens, output_tokens, note,
         started_at, duration_ms, cli_duration_ms, cli_api_duration_ms)
    VALUES
        (@id, @conversation_id, @chain_id, @agent, @provider, @model, @mode, @servers,
         @prompt, @tool_calls, @tool_errors, @hit_max_turns, @fabricated,
         @input_tokens, @output_tokens, @note,
         @started_at, @duration_ms, @cli_duration_ms, @cli_api_duration_ms);
    SELECT @id AS run_id;
END
GO

IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_AgentRuns_task_id' AND object_id = OBJECT_ID('chat.AgentRuns'))
    DROP INDEX IX_AgentRuns_task_id ON chat.AgentRuns;
IF COL_LENGTH('chat.AgentRuns', 'task_id') IS NOT NULL
    ALTER TABLE chat.AgentRuns DROP COLUMN task_id;
IF COL_LENGTH('chat.AgentRuns', 'cost_usd') IS NOT NULL
    ALTER TABLE chat.AgentRuns DROP COLUMN cost_usd;
IF COL_LENGTH('chat.AgentRuns', 'cache_write_tokens') IS NOT NULL
    ALTER TABLE chat.AgentRuns DROP COLUMN cache_write_tokens;
IF COL_LENGTH('chat.AgentRuns', 'cache_read_tokens') IS NOT NULL
    ALTER TABLE chat.AgentRuns DROP COLUMN cache_read_tokens;
GO

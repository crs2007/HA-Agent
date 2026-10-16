-- =============================================================================
-- 14_telemetry.sql  —  MCP latency telemetry: what is actually slow, over time
--
-- Nothing in this project measured time. chat.AgentRuns (10/11) records what a
-- run DID — tool calls, errors, tokens — but not how long any of it took, and
-- its created_at is the INSERT time (i.e. run end), so elapsed time is not even
-- derivable after the fact. The ha-mcp cold-start problem could therefore be
-- complained about but never trended.
--
-- Three additions, all feeding the weekly telemetry audit:
--   chat.AgentRuns.started_at / duration_ms — how long a whole agent run took.
--   chat.McpToolCalls   — one row per MCP tool call: which server, which tool,
--                         how long, did it error. This is the table that answers
--                         "what is slow".
--   chat.McpServerStarts— one row per server spawn, with the negotiated protocol
--                         version. This is what makes a >30s cold start a
--                         measured fact instead of an anecdote, and it doubles
--                         as the record of when a server goes MCP 2026-07-28.
--
-- Run against: localhost\SQLSERVER2022 / TaskManager (after 11_agent_runs_handoffs.sql).
-- Idempotent: tables + columns guarded; procedures use CREATE OR ALTER.
--
-- Permissions follow the same ownership-chained model as chat.* (see 11, L174+):
-- TaskAppRole gets EXECUTE on the procs and SELECT on the tables, and is DENIED
-- direct DML. Every write goes through a proc.
-- =============================================================================
USE TaskManager;
GO

-- =============================================================================
-- chat.AgentRuns — add run timing
-- Guarded per-column so this is safe to re-run and safe on a DB that already
-- got a partial apply.
-- =============================================================================
IF COL_LENGTH('chat.AgentRuns', 'started_at') IS NULL
    ALTER TABLE chat.AgentRuns ADD started_at DATETIME2(3) NULL;
GO
IF COL_LENGTH('chat.AgentRuns', 'duration_ms') IS NULL
    ALTER TABLE chat.AgentRuns ADD duration_ms INT NULL;
GO
-- The claude-code CLI reports its own wall clock and its model-API time. Keeping
-- both next to ours separates "the model was slow" from "the tools were slow" —
-- the gap between them is roughly local + MCP time.
IF COL_LENGTH('chat.AgentRuns', 'cli_duration_ms') IS NULL
    ALTER TABLE chat.AgentRuns ADD cli_duration_ms INT NULL;
GO
IF COL_LENGTH('chat.AgentRuns', 'cli_api_duration_ms') IS NULL
    ALTER TABLE chat.AgentRuns ADD cli_api_duration_ms INT NULL;
GO

-- =============================================================================
-- chat.McpToolCalls — one row per MCP tool call
-- =============================================================================
IF OBJECT_ID('chat.McpToolCalls', 'U') IS NULL
CREATE TABLE chat.McpToolCalls (
    call_id       BIGINT           NOT NULL IDENTITY(1,1),
    run_id        UNIQUEIDENTIFIER NULL,   -- NULL: call outside a recorded run
    server        NVARCHAR(40)     NOT NULL,   -- mcp.json id: ha-mcp, mssql, …
    tool          NVARCHAR(120)    NOT NULL,   -- un-namespaced tool name
    started_at    DATETIME2(3)     NULL,
    duration_ms   INT              NOT NULL,
    ok            BIT              NOT NULL DEFAULT 1,   -- transport succeeded
    is_error      BIT              NOT NULL DEFAULT 0,   -- MCP isError result
    error         NVARCHAR(400)    NULL,
    arg_bytes     INT              NULL,
    result_bytes  INT              NULL,
    created_at    DATETIME2(3)     NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_chat_McpToolCalls PRIMARY KEY (call_id)
);
GO

-- The audit's main query is "per server+tool over the last N days", so lead with
-- the grouping keys and keep created_at descending for the window scan.
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_chat_McpToolCalls_tool')
    CREATE NONCLUSTERED INDEX IX_chat_McpToolCalls_tool
        ON chat.McpToolCalls(server, tool, created_at DESC)
        INCLUDE (duration_ms, is_error);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_chat_McpToolCalls_run')
    CREATE NONCLUSTERED INDEX IX_chat_McpToolCalls_run ON chat.McpToolCalls(run_id);
GO

-- =============================================================================
-- chat.McpServerStarts — one row per server spawn (the cold-start record)
-- =============================================================================
IF OBJECT_ID('chat.McpServerStarts', 'U') IS NULL
CREATE TABLE chat.McpServerStarts (
    start_id         BIGINT        NOT NULL IDENTITY(1,1),
    server           NVARCHAR(40)  NOT NULL,
    ok               BIT           NOT NULL DEFAULT 1,   -- 0 = failed or timed out
    duration_ms      INT           NOT NULL,
    tool_count       INT           NULL,
    -- Negotiated MCP revision, e.g. '2024-11-05' / '2026-07-28'. Turns "is
    -- ha-mcp modern yet?" into a trend rather than a guess.
    protocol_version NVARCHAR(20)  NULL,
    error            NVARCHAR(400) NULL,
    created_at       DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_chat_McpServerStarts PRIMARY KEY (start_id)
);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_chat_McpServerStarts_server')
    CREATE NONCLUSTERED INDEX IX_chat_McpServerStarts_server
        ON chat.McpServerStarts(server, created_at DESC);
GO

-- =============================================================================
-- Write procedures
-- =============================================================================

-- Best-effort recorder: the orchestrator calls this fire-and-forget on every
-- tool call, so it must be cheap and must never be the reason a run fails.
CREATE OR ALTER PROCEDURE chat.usp_McpToolCall_Record
    @run_id       UNIQUEIDENTIFIER = NULL,
    @server       NVARCHAR(40),
    @tool         NVARCHAR(120),
    @started_at   DATETIME2(3)  = NULL,
    @duration_ms  INT,
    @ok           BIT = 1,
    @is_error     BIT = 0,
    @error        NVARCHAR(400) = NULL,
    @arg_bytes    INT = NULL,
    @result_bytes INT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    INSERT INTO chat.McpToolCalls
        (run_id, server, tool, started_at, duration_ms, ok, is_error, error,
         arg_bytes, result_bytes)
    VALUES
        (@run_id, @server, @tool, @started_at, @duration_ms, @ok, @is_error,
         LEFT(@error, 400), @arg_bytes, @result_bytes);
END
GO

CREATE OR ALTER PROCEDURE chat.usp_McpServerStart_Record
    @server           NVARCHAR(40),
    @ok               BIT = 1,
    @duration_ms      INT,
    @tool_count       INT = NULL,
    @protocol_version NVARCHAR(20)  = NULL,
    @error            NVARCHAR(400) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    INSERT INTO chat.McpServerStarts
        (server, ok, duration_ms, tool_count, protocol_version, error)
    VALUES (@server, @ok, @duration_ms, @tool_count, @protocol_version, LEFT(@error, 400));
END
GO

-- =============================================================================
-- Read procedures — consumed by tools/scheduled/mcp-telemetry-report.js
-- The percentiles are computed HERE, in SQL, on purpose: the weekly audit's LLM
-- triages the numbers, it never derives them.
-- =============================================================================

-- Per server+tool latency over a trailing window.
-- PERCENTILE_CONT is a window function in T-SQL (no GROUP BY form), hence the
-- DISTINCT-over-partition pattern rather than a plain aggregate.
CREATE OR ALTER PROCEDURE chat.usp_Telemetry_ToolLatency
    @days INT = 7
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @since DATETIME2(3) = DATEADD(DAY, -@days, SYSUTCDATETIME());

    SELECT DISTINCT
        server,
        tool,
        COUNT(*)      OVER (PARTITION BY server, tool) AS calls,
        SUM(CAST(is_error AS INT))
                      OVER (PARTITION BY server, tool) AS errors,
        CAST(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY duration_ms)
             OVER (PARTITION BY server, tool) AS INT)  AS p50_ms,
        CAST(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms)
             OVER (PARTITION BY server, tool) AS INT)  AS p95_ms,
        MAX(duration_ms) OVER (PARTITION BY server, tool) AS max_ms,
        SUM(CAST(duration_ms AS BIGINT))
                         OVER (PARTITION BY server, tool) AS total_ms
    FROM chat.McpToolCalls
    WHERE created_at >= @since
    ORDER BY p95_ms DESC;
END
GO

-- Per agent+provider run latency over the same window.
CREATE OR ALTER PROCEDURE chat.usp_Telemetry_RunLatency
    @days INT = 7
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @since DATETIME2(3) = DATEADD(DAY, -@days, SYSUTCDATETIME());

    SELECT DISTINCT
        agent,
        provider,
        model,
        COUNT(*) OVER (PARTITION BY agent, provider, model) AS runs,
        CAST(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY duration_ms)
             OVER (PARTITION BY agent, provider, model) AS INT) AS p50_ms,
        CAST(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms)
             OVER (PARTITION BY agent, provider, model) AS INT) AS p95_ms,
        MAX(duration_ms) OVER (PARTITION BY agent, provider, model) AS max_ms,
        SUM(CAST(tool_calls  AS INT)) OVER (PARTITION BY agent, provider, model) AS tool_calls,
        SUM(CAST(tool_errors AS INT)) OVER (PARTITION BY agent, provider, model) AS tool_errors
    FROM chat.AgentRuns
    WHERE created_at >= @since AND duration_ms IS NOT NULL
    ORDER BY p95_ms DESC;
END
GO

-- Cold starts per server. `slow_starts` uses the 30s threshold the weekly audit
-- flags on, so the report and the alert can't drift apart.
CREATE OR ALTER PROCEDURE chat.usp_Telemetry_ServerStarts
    @days INT = 7
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @since DATETIME2(3) = DATEADD(DAY, -@days, SYSUTCDATETIME());

    SELECT DISTINCT
        server,
        COUNT(*) OVER (PARTITION BY server) AS starts,
        SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) OVER (PARTITION BY server) AS failures,
        SUM(CASE WHEN duration_ms > 30000 THEN 1 ELSE 0 END)
                 OVER (PARTITION BY server) AS slow_starts,
        CAST(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY duration_ms)
             OVER (PARTITION BY server) AS INT) AS p50_ms,
        CAST(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms)
             OVER (PARTITION BY server) AS INT) AS p95_ms,
        MAX(duration_ms) OVER (PARTITION BY server) AS max_ms,
        MAX(protocol_version) OVER (PARTITION BY server) AS protocol_version
    FROM chat.McpServerStarts
    WHERE created_at >= @since
    ORDER BY p95_ms DESC;
END
GO

-- =============================================================================
-- Extend chat.usp_Run_Record with timing.
-- New parameters are optional WITH DEFAULTS so an orchestrator running against a
-- DB that has not had this migration applied keeps working unchanged — the
-- best-effort contract documented in services/ha-agent-orchestrator/db.js.
-- Body mirrors 11_agent_runs_handoffs.sql; keep the two in sync.
-- =============================================================================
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

-- =============================================================================
-- Retention — raw per-call rows are high volume and only the trend matters
-- after a few weeks. Mirrors Job.usp_TasksAudit_Purge (07_audit_purge.sql):
-- batched deletes to keep the transaction log lean.
-- =============================================================================
CREATE OR ALTER PROCEDURE Job.usp_Telemetry_Purge
    @retention_days INT = 90
AS
BEGIN
    SET NOCOUNT ON;

    IF @retention_days < 1
        THROW 50021, 'retention_days must be >= 1.', 1;

    DECLARE @cutoff  DATETIME2(3) = DATEADD(DAY, -@retention_days, SYSUTCDATETIME());
    DECLARE @batch   INT = 5000;
    DECLARE @deleted INT = 1;
    DECLARE @total   INT = 0;

    WHILE @deleted > 0
    BEGIN
        DELETE TOP (@batch) FROM chat.McpToolCalls WHERE created_at < @cutoff;
        SET @deleted = @@ROWCOUNT;
        SET @total  += @deleted;
    END

    SET @deleted = 1;
    WHILE @deleted > 0
    BEGIN
        DELETE TOP (@batch) FROM chat.McpServerStarts WHERE created_at < @cutoff;
        SET @deleted = @@ROWCOUNT;
        SET @total  += @deleted;
    END

    PRINT CONCAT('Job.usp_Telemetry_Purge: deleted ', @total, ' row(s) older than ', @retention_days, ' day(s).');
    RETURN @total;
END
GO

-- =============================================================================
-- Permissions
-- =============================================================================
GRANT EXECUTE ON chat.usp_McpToolCall_Record     TO TaskAppRole;
GRANT EXECUTE ON chat.usp_McpServerStart_Record  TO TaskAppRole;
GRANT EXECUTE ON chat.usp_Telemetry_ToolLatency  TO TaskAppRole;
GRANT EXECUTE ON chat.usp_Telemetry_RunLatency   TO TaskAppRole;
GRANT EXECUTE ON chat.usp_Telemetry_ServerStarts TO TaskAppRole;
GO

GRANT SELECT ON chat.McpToolCalls     TO TaskAppRole;
GRANT SELECT ON chat.McpServerStarts  TO TaskAppRole;
GO

DENY INSERT, UPDATE, DELETE ON chat.McpToolCalls    TO TaskAppRole;
DENY INSERT, UPDATE, DELETE ON chat.McpServerStarts TO TaskAppRole;
GO

PRINT 'chat telemetry (McpToolCalls, McpServerStarts, AgentRuns timing, procedures, permissions) ready.';
GO

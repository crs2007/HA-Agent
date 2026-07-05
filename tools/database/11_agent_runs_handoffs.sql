-- =============================================================================
-- 11_agent_runs_handoffs.sql  —  Agent improvement loop: run outcomes + handoffs
--
-- Two additions to the `chat` schema (see 10_chat_memory.sql):
--   chat.AgentRuns — one row per agent-stream run with the outcome metrics the
--                    orchestrator already sees in its event stream (tool calls,
--                    errors, max-turns, fabricated tool-calls, tokens) plus a
--                    human 👍/👎 verdict. This turns the transcript store into a
--                    learning signal (which agent/provider/prompt actually works).
--   chat.Handoffs  — the agent-to-agent handoff chain. Each hop records from→to,
--                    the task text, and whether it was flagged as a LOOP by the
--                    orchestrator's cycle detector (handoff.js). Lets us audit
--                    routing and catch ping-pong loops.
--
-- Run against: localhost\SQLSERVER2022 / TaskManager (after 10_chat_memory.sql).
-- Idempotent: tables guarded; procedures use CREATE OR ALTER.
-- =============================================================================
USE TaskManager;
GO

-- =============================================================================
-- chat.AgentRuns — one row per agent run (outcome capture for the improve loop)
-- =============================================================================
IF OBJECT_ID('chat.AgentRuns', 'U') IS NULL
CREATE TABLE chat.AgentRuns (
    run_id          UNIQUEIDENTIFIER NOT NULL DEFAULT NEWID(),
    conversation_id UNIQUEIDENTIFIER NULL,   -- NULL when memory was off
    chain_id        UNIQUEIDENTIFIER NULL,   -- groups a handoff thread of runs
    agent           NVARCHAR(60)  NOT NULL,
    provider        NVARCHAR(20)  NOT NULL,
    model           NVARCHAR(80)  NOT NULL,
    mode            NVARCHAR(10)  NOT NULL DEFAULT 'read-only',  -- read-only|write
    servers         NVARCHAR(400) NULL,
    prompt          NVARCHAR(MAX) NULL,
    tool_calls      INT  NOT NULL DEFAULT 0,
    tool_errors     INT  NOT NULL DEFAULT 0,
    hit_max_turns   BIT  NOT NULL DEFAULT 0,
    fabricated      BIT  NOT NULL DEFAULT 0,  -- model printed a tool-call as text
    input_tokens    INT  NULL,
    output_tokens   INT  NULL,
    verdict         NVARCHAR(10)  NULL,       -- up | down | NULL (unrated)
    note            NVARCHAR(200) NULL,       -- e.g. 'eval', 'max turns reached'
    created_at      DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_chat_AgentRuns        PRIMARY KEY (run_id),
    CONSTRAINT CK_chat_AgentRuns_verdict CHECK (verdict IN ('up','down')),
    CONSTRAINT FK_chat_AgentRuns_conv   FOREIGN KEY (conversation_id)
        REFERENCES chat.Conversations(conversation_id) ON DELETE SET NULL
);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_chat_AgentRuns_created')
    CREATE NONCLUSTERED INDEX IX_chat_AgentRuns_created ON chat.AgentRuns(created_at DESC);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_chat_AgentRuns_chain')
    CREATE NONCLUSTERED INDEX IX_chat_AgentRuns_chain ON chat.AgentRuns(chain_id);
GO

-- =============================================================================
-- chat.Handoffs — ordered hops within a handoff chain (agent → agent routing)
-- =============================================================================
IF OBJECT_ID('chat.Handoffs', 'U') IS NULL
CREATE TABLE chat.Handoffs (
    handoff_id  BIGINT           NOT NULL IDENTITY(1,1),
    chain_id    UNIQUEIDENTIFIER NOT NULL,
    seq         INT              NOT NULL,
    from_agent  NVARCHAR(60)     NOT NULL,
    to_agent    NVARCHAR(60)     NOT NULL,
    task        NVARCHAR(MAX)    NULL,
    looped      BIT              NOT NULL DEFAULT 0,  -- flagged by cycle detector
    reason      NVARCHAR(300)    NULL,                -- why blocked (if looped)
    run_id      UNIQUEIDENTIFIER NULL,                -- run that emitted the handoff
    created_at  DATETIME2(3)     NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_chat_Handoffs PRIMARY KEY (handoff_id)
);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_chat_Handoffs_chain')
    CREATE NONCLUSTERED INDEX IX_chat_Handoffs_chain ON chat.Handoffs(chain_id, seq);
GO

-- =============================================================================
-- Stored procedures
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
    @note            NVARCHAR(200) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @id UNIQUEIDENTIFIER = NEWID();
    INSERT INTO chat.AgentRuns
        (run_id, conversation_id, chain_id, agent, provider, model, mode, servers,
         prompt, tool_calls, tool_errors, hit_max_turns, fabricated,
         input_tokens, output_tokens, note)
    VALUES
        (@id, @conversation_id, @chain_id, @agent, @provider, @model, @mode, @servers,
         @prompt, @tool_calls, @tool_errors, @hit_max_turns, @fabricated,
         @input_tokens, @output_tokens, @note);
    SELECT @id AS run_id;
END
GO

CREATE OR ALTER PROCEDURE chat.usp_Run_SetVerdict
    @run_id  UNIQUEIDENTIFIER,
    @verdict NVARCHAR(10)   -- 'up' | 'down' (NULL clears)
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE chat.AgentRuns SET verdict = NULLIF(@verdict, '') WHERE run_id = @run_id;
    SELECT @@ROWCOUNT AS updated;
END
GO

-- Recent runs for the console "runs" view and the eval harness summary.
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

CREATE OR ALTER PROCEDURE chat.usp_Handoff_Record
    @chain_id   UNIQUEIDENTIFIER,
    @from_agent NVARCHAR(60),
    @to_agent   NVARCHAR(60),
    @task       NVARCHAR(MAX) = NULL,
    @looped     BIT = 0,
    @reason     NVARCHAR(300) = NULL,
    @run_id     UNIQUEIDENTIFIER = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @seq INT =
        (SELECT ISNULL(MAX(seq), 0) + 1 FROM chat.Handoffs WHERE chain_id = @chain_id);
    INSERT INTO chat.Handoffs (chain_id, seq, from_agent, to_agent, task, looped, reason, run_id)
    VALUES (@chain_id, @seq, @from_agent, @to_agent, @task, @looped, @reason, @run_id);
    SELECT @seq AS seq;
END
GO

-- The ordered hops of a chain (for auditing / rebuilding the agent path).
CREATE OR ALTER PROCEDURE chat.usp_Handoff_GetChain
    @chain_id UNIQUEIDENTIFIER
AS
BEGIN
    SET NOCOUNT ON;
    SELECT seq, from_agent, to_agent, task, looped, reason, run_id, created_at
    FROM chat.Handoffs
    WHERE chain_id = @chain_id
    ORDER BY seq;
END
GO

-- =============================================================================
-- Permissions — ownership-chained model, identical to the chat.* tables.
-- =============================================================================
GRANT EXECUTE ON chat.usp_Run_Record       TO TaskAppRole;
GRANT EXECUTE ON chat.usp_Run_SetVerdict    TO TaskAppRole;
GRANT EXECUTE ON chat.usp_Run_List          TO TaskAppRole;
GRANT EXECUTE ON chat.usp_Handoff_Record    TO TaskAppRole;
GRANT EXECUTE ON chat.usp_Handoff_GetChain  TO TaskAppRole;
GO

GRANT SELECT ON chat.AgentRuns TO TaskAppRole;
GRANT SELECT ON chat.Handoffs  TO TaskAppRole;
GO

DENY INSERT, UPDATE, DELETE ON chat.AgentRuns TO TaskAppRole;
DENY INSERT, UPDATE, DELETE ON chat.Handoffs  TO TaskAppRole;
GO

PRINT 'chat schema (AgentRuns, Handoffs, procedures, permissions) ready.';
GO

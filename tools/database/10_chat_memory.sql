-- =============================================================================
-- 10_chat_memory.sql  —  Conversation memory for the Agent Console
-- Dedicated `chat` schema so agent-chat history is isolated from the task tables.
-- Run against: localhost\SQLSERVER2022 / TaskManager (after 04_permissions.sql).
-- Idempotent: schema/tables are guarded; procedures use CREATE OR ALTER.
-- =============================================================================
USE TaskManager;
GO

-- ── Dedicated schema (owned by dbo so SP ownership-chaining covers its tables) ─
IF NOT EXISTS (SELECT 1 FROM sys.schemas WHERE name = 'chat')
    EXEC('CREATE SCHEMA chat AUTHORIZATION dbo');
GO

-- =============================================================================
-- chat.Conversations — one row per agent chat session
-- =============================================================================
IF OBJECT_ID('chat.Conversations', 'U') IS NULL
CREATE TABLE chat.Conversations (
    conversation_id UNIQUEIDENTIFIER NOT NULL DEFAULT NEWID(),
    agent      NVARCHAR(60)  NOT NULL DEFAULT 'ha-task-manager',
    provider   NVARCHAR(20)  NOT NULL,
    model      NVARCHAR(80)  NOT NULL,
    title      NVARCHAR(200) NULL,
    created_at DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME(),
    updated_at DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_chat_Conversations PRIMARY KEY (conversation_id)
);
GO

-- =============================================================================
-- chat.Messages — ordered turns within a conversation
-- Only user/assistant text is persisted for replay; tool rows are optional
-- bookkeeping and are not sent back to the model as history.
-- =============================================================================
IF OBJECT_ID('chat.Messages', 'U') IS NULL
CREATE TABLE chat.Messages (
    message_id      BIGINT           NOT NULL IDENTITY(1,1),
    conversation_id UNIQUEIDENTIFIER NOT NULL,
    seq             INT              NOT NULL,
    role            NVARCHAR(20)     NOT NULL,
    content         NVARCHAR(MAX)    NULL,
    tool_name       NVARCHAR(100)    NULL,
    provider        NVARCHAR(20)     NULL,
    model           NVARCHAR(80)     NULL,
    created_at      DATETIME2(3)     NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_chat_Messages       PRIMARY KEY (message_id),
    CONSTRAINT CK_chat_Messages_role  CHECK (role IN ('system','user','assistant','tool')),
    CONSTRAINT FK_chat_Messages_conv  FOREIGN KEY (conversation_id)
        REFERENCES chat.Conversations(conversation_id) ON DELETE CASCADE
);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_chat_Messages_conv')
    CREATE NONCLUSTERED INDEX IX_chat_Messages_conv
        ON chat.Messages(conversation_id, seq);
GO

-- =============================================================================
-- Stored procedures
-- =============================================================================
CREATE OR ALTER PROCEDURE chat.usp_Conversation_Create
    @agent    NVARCHAR(60),
    @provider NVARCHAR(20),
    @model    NVARCHAR(80),
    @title    NVARCHAR(200) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @id UNIQUEIDENTIFIER = NEWID();
    INSERT INTO chat.Conversations (conversation_id, agent, provider, model, title)
    VALUES (@id, @agent, @provider, @model, @title);
    SELECT conversation_id, agent, provider, model, title, created_at, updated_at
    FROM chat.Conversations WHERE conversation_id = @id;
END
GO

CREATE OR ALTER PROCEDURE chat.usp_Message_Add
    @conversation_id UNIQUEIDENTIFIER,
    @role     NVARCHAR(20),
    @content  NVARCHAR(MAX),
    @tool_name NVARCHAR(100) = NULL,
    @provider NVARCHAR(20)  = NULL,
    @model    NVARCHAR(80)  = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @seq INT =
        (SELECT ISNULL(MAX(seq), 0) + 1 FROM chat.Messages WHERE conversation_id = @conversation_id);
    INSERT INTO chat.Messages (conversation_id, seq, role, content, tool_name, provider, model)
    VALUES (@conversation_id, @seq, @role, @content, @tool_name, @provider, @model);
    UPDATE chat.Conversations SET updated_at = SYSUTCDATETIME() WHERE conversation_id = @conversation_id;
    SELECT @seq AS seq;
END
GO

CREATE OR ALTER PROCEDURE chat.usp_Conversation_GetMessages
    @conversation_id UNIQUEIDENTIFIER
AS
BEGIN
    SET NOCOUNT ON;
    SELECT seq, role, content, tool_name, provider, model, created_at
    FROM chat.Messages
    WHERE conversation_id = @conversation_id
    ORDER BY seq;
END
GO

CREATE OR ALTER PROCEDURE chat.usp_Conversation_List
    @limit INT = 50
AS
BEGIN
    SET NOCOUNT ON;
    SELECT TOP (@limit)
        c.conversation_id, c.agent, c.provider, c.model, c.title,
        c.created_at, c.updated_at,
        (SELECT COUNT(*) FROM chat.Messages m WHERE m.conversation_id = c.conversation_id) AS message_count
    FROM chat.Conversations c
    ORDER BY c.updated_at DESC;
END
GO

CREATE OR ALTER PROCEDURE chat.usp_Conversation_Delete
    @conversation_id UNIQUEIDENTIFIER
AS
BEGIN
    SET NOCOUNT ON;
    DELETE FROM chat.Conversations WHERE conversation_id = @conversation_id;  -- cascades to Messages
END
GO

-- =============================================================================
-- Permissions — same ownership-chained model as the task tables.
-- Writes go through procedures; direct DML is denied. HA_Task_DBAccess is a
-- TaskAppRole member, so the orchestrator inherits these grants.
-- =============================================================================
GRANT EXECUTE ON chat.usp_Conversation_Create      TO TaskAppRole;
GRANT EXECUTE ON chat.usp_Message_Add              TO TaskAppRole;
GRANT EXECUTE ON chat.usp_Conversation_GetMessages TO TaskAppRole;
GRANT EXECUTE ON chat.usp_Conversation_List        TO TaskAppRole;
GRANT EXECUTE ON chat.usp_Conversation_Delete      TO TaskAppRole;
GO

GRANT SELECT ON chat.Conversations TO TaskAppRole;
GRANT SELECT ON chat.Messages      TO TaskAppRole;
GO

DENY INSERT, UPDATE, DELETE ON chat.Conversations TO TaskAppRole;
DENY INSERT, UPDATE, DELETE ON chat.Messages      TO TaskAppRole;
GO

PRINT 'chat schema (Conversations, Messages, procedures, permissions) ready.';
GO

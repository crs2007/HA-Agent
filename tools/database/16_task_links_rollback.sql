-- Rollback for 16_task_links.sql. Drops all stored dependencies.
USE TaskManager;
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

DROP PROCEDURE IF EXISTS dbo.usp_TaskLinks_Replace;
DROP VIEW      IF EXISTS dbo.vw_TaskLinks;
DROP TABLE     IF EXISTS dbo.TaskLinks;
GO

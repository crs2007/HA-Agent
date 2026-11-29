-- Rollback for 17_task_extras.sql. Drops due dates, templates and saved views.
-- Soft-deleted tasks stay in TasksArchive with archived_reason = 'deleted'.
USE TaskManager;
GO

-- Restores the 16_task_links version (hard delete).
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

DROP PROCEDURE IF EXISTS dbo.usp_TaskDue_Set, dbo.usp_Template_Save, dbo.usp_Template_Delete,
                         dbo.usp_Recurrence_RunDue, dbo.usp_SavedView_Save, dbo.usp_Task_Restore;
DROP TABLE IF EXISTS dbo.TaskDue, dbo.TaskTemplates, dbo.SavedViews;
GO

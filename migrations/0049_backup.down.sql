DROP TRIGGER backup_removal ON wf.sales_leads;
DROP TRIGGER backup_removal ON wf.sales_do_not_contact;
DROP TRIGGER backup_removal ON wf.diag_deletions;
DROP FUNCTION wf.backup_note_removal();
DROP TABLE wf.removals;

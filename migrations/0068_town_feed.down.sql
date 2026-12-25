-- Rollback of 0068. The town page then shows that it cannot read how things stand.
DROP FUNCTION wf.ws_town(text);
DROP FUNCTION wf._tw_line(wf.ws_asks);
DROP INDEX wf.ws_parcels_company_recent, wf.ws_results_company_new, wf.ws_asks_company_state;

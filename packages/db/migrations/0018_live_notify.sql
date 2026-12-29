-- Live updates (Phase 5 · M20): every change to work the owner follows sends a small notice
-- (owner, table, id) on the acc_live channel. The server forwards it to that owner's open screens.
CREATE OR REPLACE FUNCTION acc_live_notify() RETURNS trigger AS $$
DECLARE
  rec record;
  owner uuid;
  ref uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN rec := OLD; ELSE rec := NEW; END IF;
  IF TG_TABLE_NAME = 'agent_run_events' THEN
    SELECT owner_id INTO owner FROM agent_runs WHERE id = rec.run_id;
    ref := rec.run_id;
  ELSIF TG_TABLE_NAME = 'plan_steps' THEN
    SELECT owner_id INTO owner FROM plans WHERE id = rec.plan_id;
    ref := rec.plan_id;
  ELSE
    owner := rec.owner_id;
    ref := rec.id;
  END IF;
  IF owner IS NOT NULL THEN
    PERFORM pg_notify(
      'acc_live',
      json_build_object('owner', owner, 'topic', TG_TABLE_NAME, 'id', ref)::text
    );
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER agent_runs_live AFTER INSERT OR UPDATE OR DELETE ON agent_runs FOR EACH ROW EXECUTE FUNCTION acc_live_notify();
--> statement-breakpoint
CREATE TRIGGER agent_run_events_live AFTER INSERT ON agent_run_events FOR EACH ROW EXECUTE FUNCTION acc_live_notify();
--> statement-breakpoint
CREATE TRIGGER plans_live AFTER INSERT OR UPDATE OR DELETE ON plans FOR EACH ROW EXECUTE FUNCTION acc_live_notify();
--> statement-breakpoint
CREATE TRIGGER plan_steps_live AFTER INSERT OR UPDATE ON plan_steps FOR EACH ROW EXECUTE FUNCTION acc_live_notify();
--> statement-breakpoint
CREATE TRIGGER reviews_live AFTER INSERT OR UPDATE ON reviews FOR EACH ROW EXECUTE FUNCTION acc_live_notify();
--> statement-breakpoint
CREATE TRIGGER approvals_live AFTER INSERT OR UPDATE ON approvals FOR EACH ROW EXECUTE FUNCTION acc_live_notify();
--> statement-breakpoint
CREATE TRIGGER workflow_runs_live AFTER INSERT OR UPDATE ON workflow_runs FOR EACH ROW EXECUTE FUNCTION acc_live_notify();

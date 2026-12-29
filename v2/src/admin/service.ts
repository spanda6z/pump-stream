import type { Pool } from "pg";

export type AdminActor = { id: string; type: "telegram_admin" | "system" };
export type AdminAuthorizer = (actor: AdminActor) => Promise<boolean>;

/** Authorization is deliberately injected; callers must use a trusted server-side admin allowlist. */
async function requireAdmin(actor: AdminActor, authorize: AdminAuthorizer) {
  if (!actor.id || !(await authorize(actor))) throw new Error("Admin access denied");
}

export async function getAdminOverview(pool: Pool, actor: AdminActor, authorize: AdminAuthorizer) {
  await requireAdmin(actor, authorize);
  const [orders, streams, control] = await Promise.all([
    pool.query(`SELECT status,count(*)::int AS count FROM orders GROUP BY status ORDER BY status`),
    pool.query(`SELECT status,count(*)::int AS count,
                       COALESCE(sum(live_seconds),0)::bigint AS live_seconds,
                       COALESCE(sum(downtime_seconds),0)::bigint AS downtime_seconds
                  FROM streams GROUP BY status ORDER BY status`),
    pool.query("SELECT enabled,reason,changed_by,changed_at FROM system_controls WHERE control_key='streaming_enabled'")
  ]);
  return { orders: orders.rows, streams: streams.rows, streaming: control.rows[0] ?? { enabled: false, reason: "Control row missing" } };
}

export async function setStreamingEnabled(
  pool: Pool, actor: AdminActor, authorize: AdminAuthorizer,
  input: { enabled: boolean; reason: string }
) {
  await requireAdmin(actor, authorize);
  if (typeof input.enabled !== "boolean") throw new Error("enabled must be boolean");
  const reason = input.reason.trim();
  if (!reason || reason.length > 500) throw new Error("reason must contain 1 to 500 characters");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const updated = await client.query(
      `INSERT INTO system_controls(control_key,enabled,reason,changed_by,changed_at)
       VALUES('streaming_enabled',$1,$2,$3,now())
       ON CONFLICT(control_key) DO UPDATE
         SET enabled=EXCLUDED.enabled,reason=EXCLUDED.reason,changed_by=EXCLUDED.changed_by,changed_at=now()
       RETURNING enabled,reason,changed_by,changed_at`,
      [input.enabled, reason, actor.id]
    );
    await client.query(
      `INSERT INTO audit_logs(actor_type,actor_id,action,entity_type,details)
       VALUES($1,$2,$3,'system_control',$4::jsonb)`,
      [actor.type, actor.id, input.enabled ? "streaming_enabled" : "streaming_disabled",
       JSON.stringify({ controlKey: "streaming_enabled", enabled: input.enabled, reason })]
    );
    await client.query("COMMIT");
    return updated.rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listRecentAuditEvents(
  pool: Pool, actor: AdminActor, authorize: AdminAuthorizer, limit = 50
) {
  await requireAdmin(actor, authorize);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("limit must be from 1 to 100");
  const result = await pool.query(
    `SELECT actor_type,actor_id,action,entity_type,entity_id,details,occurred_at
       FROM audit_logs ORDER BY occurred_at DESC LIMIT $1`, [limit]
  );
  return result.rows;
}

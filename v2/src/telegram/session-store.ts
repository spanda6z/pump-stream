import type { Pool } from "pg";
export type WizardStep = "idle"|"token_mint"|"token_confirm"|"creator_signature"|"rtmp_url"|"content"|"overlay"|"duration"|"quote_confirm"|"payment_wait";
export type TelegramSession = { step: WizardStep; activeOrderId: string|null; data: Record<string,unknown>; version: number };
const EMPTY: Omit<TelegramSession,"version"> = { step:"idle",activeOrderId:null,data:{} };
export class PostgresTelegramSessionStore {
  constructor(private readonly pool:Pool, private readonly ttlSeconds=86400) {}
  async load(userId:string):Promise<TelegramSession> {
    const r=await this.pool.query("SELECT state,context,version FROM fsm_sessions WHERE user_id=$1 AND expires_at>now()",[userId]);
    if(!r.rowCount) return {...EMPTY,data:{},version:0};
    const row=r.rows[0], c=row.context&&typeof row.context==="object"?row.context:{};
    const step=String(row.state) as WizardStep;
    if(!["idle","token_mint","token_confirm","creator_signature","rtmp_url","content","overlay","duration","quote_confirm","payment_wait"].includes(step))
      return {...EMPTY,data:{},version:Number(row.version)};
    return {step,activeOrderId:typeof c.activeOrderId==="string"?c.activeOrderId:null,
      data:c.data&&typeof c.data==="object"?c.data:{},version:Number(row.version)};
  }
  async save(userId:string, session:TelegramSession, expectedVersion:number):Promise<TelegramSession> {
    const client=await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [userId]);
      const found=await client.query("SELECT version FROM fsm_sessions WHERE user_id=$1 FOR UPDATE",[userId]);
      const current=found.rowCount?Number(found.rows[0].version):0;
      if(current!==expectedVersion) throw new Error("Session changed concurrently; reload and retry");
      const context=JSON.stringify({activeOrderId:session.activeOrderId,data:session.data});
      const r=await client.query(`INSERT INTO fsm_sessions(user_id,state,context,version,expires_at)
        VALUES($1,$2,$3::jsonb,1,now()+($4::text || ' seconds')::interval)
        ON CONFLICT(user_id) DO UPDATE SET state=EXCLUDED.state,context=EXCLUDED.context,
        version=fsm_sessions.version+1,expires_at=EXCLUDED.expires_at,updated_at=now() RETURNING version`,
        [userId,session.step,context,this.ttlSeconds]);
      await client.query("COMMIT"); return {...session,version:Number(r.rows[0].version)};
    } catch(e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
  }
  async clear(userId:string):Promise<void> { await this.pool.query("DELETE FROM fsm_sessions WHERE user_id=$1",[userId]); }
}

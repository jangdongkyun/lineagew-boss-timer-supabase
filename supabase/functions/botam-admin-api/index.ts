import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false }
});

async function requireSupabaseAdmin(req: Request): Promise<string> {
 const authorization=req.headers.get("Authorization")||"";if(!authorization.startsWith("Bearer "))throw new Error("관리자 로그인이 필요합니다.");
 const token=authorization.slice(7).trim();const {data,error}=await db.auth.getUser(token);
 if(error||!data?.user?.id)throw new Error("유효하지 않은 Supabase 로그인입니다.");
 const uid=String(data.user.id);const {data:profile,error:profileError}=await db.from("profiles").select("id,role,account_status").eq("id",uid).maybeSingle();
 if(profileError)throw profileError;if(!profile||profile.role!=="admin"||profile.account_status!=="active")throw new Error("관리자만 실행할 수 있습니다.");
 return uid;
}
function multiplierValue(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0.1 || n > 100) throw new Error("배율은 0.1부터 100 사이여야 합니다.");
  return n;
}
function cleanBossPayload(payload: Record<string, any>) {
  const name = String(payload.name || "").trim();
  const base = Number(payload.base_respawn_hours);
  const multiplier = multiplierValue(payload.respawn_multiplier || 1);
  if (!name || name.length > 80 || !Number.isFinite(base) || base <= 0 || base > 10000) {
    throw new Error("보스 이름 또는 재출현 시간이 올바르지 않습니다.");
  }
  return {
    name,
    aliases: Array.isArray(payload.aliases) ? payload.aliases.map((x: unknown) => String(x).trim()).filter(Boolean).slice(0, 30) : [],
    base_respawn_hours: base,
    respawn_hours: Number((base * multiplier).toFixed(2)),
    respawn_multiplier: multiplier,
    initial_spawn_at: payload.initial_spawn_at || null,
    is_active: payload.is_active !== false,
    updated_at: new Date().toISOString()
  };
}

async function handleAction(uid: string, body: Record<string, any>) {
  const action = String(body.action || "");
  if (action === "get_profile") {
    const { data, error } = await db.from("profiles").select("*").eq("id", uid).single();
    if (error) throw error;
    return data;
  }
  if (action === "get_alert_settings") {
    const { data, error } = await db.from("user_alert_settings").select("*").eq("user_id", uid).maybeSingle();
    if (error) throw error;
    return data;
  }
  if (action === "save_profile") {
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (Object.hasOwn(body.changes || {}, "nickname")) patch.nickname = String(body.changes.nickname || "").trim().slice(0, 60);
    if (Object.hasOwn(body.changes || {}, "character_class")) patch.character_class = body.changes.character_class || null;
    const { error } = await db.from("profiles").update(patch).eq("id", uid);
    if (error) throw error;
    return { ok: true };
  }
  if (action === "save_alert_settings") {
    const allowed = [
      "voice_enabled","push_enabled","voice_alert_5m","voice_alert_3m","voice_alert_1m",
      "voice_alert_30s","voice_alert_10s","voice_alert_spawn","push_alert_5m","push_alert_3m",
      "push_alert_1m","push_alert_30s","push_alert_spawn","push_boss_settings","boss_settings",
      "voice_quiet_hours_enabled","voice_quiet_hours_start","voice_quiet_hours_end",
      "push_quiet_hours_enabled","push_quiet_hours_start","push_quiet_hours_end","timezone","voice_name"
    ];
    const changes = Object.fromEntries(Object.entries(body.settings || {}).filter(([key]) => allowed.includes(key)));
    const { data: existing, error: findError } = await db.from("user_alert_settings")
      .select("*").eq("user_id", uid).maybeSingle();
    if (findError) throw findError;
    if (existing) {
      const { error } = await db.from("user_alert_settings")
        .update({ ...changes, updated_at: new Date().toISOString() }).eq("user_id", uid);
      if (error) throw error;
    } else {
      const { error } = await db.from("user_alert_settings")
        .insert({ ...changes, user_id: uid, updated_at: new Date().toISOString() });
      if (error) throw error;
    }
    return { ok: true };
  }
  if (action === "admin_save_boss") {
    const data = cleanBossPayload(body.payload || {});
    const bossId = String(body.payload?.bossId || "");
    if (bossId) {
      const { data: existing, error: findError } = await db.from("bosses").select("id").eq("id", bossId).maybeSingle();
      if (findError) throw findError;
      if (!existing) throw new Error("수정할 보스를 찾을 수 없습니다.");
      const { error } = await db.from("bosses").update(data).eq("id", bossId);
      if (error) throw error;
      return { id: bossId };
    }
    const { data: created, error } = await db.from("bosses").insert(data).select("id").single();
    if (error) throw error;
    return { id: created.id };
  }
  if (action === "admin_set_boss_active") {
    const bossId = String(body.bossId || "");
    if (!bossId) throw new Error("보스 ID가 없습니다.");
    const { error } = await db.from("bosses").update({
      is_active: body.isActive === true, updated_at: new Date().toISOString()
    }).eq("id", bossId);
    if (error) throw error;
    return { success: true };
  }
  if (action === "admin_set_multiplier") {
    const multiplier = multiplierValue(body.multiplier);
    const { data: rows, error } = await db.from("bosses")
      .select("id,base_respawn_hours,respawn_hours,respawn_multiplier");
    if (error) throw error;
    let count = 0;
    for (const row of rows || []) {
      const storedBase = Number(row.base_respawn_hours);
      const current = Number(row.respawn_hours);
      const oldMultiplier = Number(row.respawn_multiplier || 1);
      const base = Number.isFinite(storedBase) && storedBase > 0
        ? storedBase
        : current / (oldMultiplier > 0 ? oldMultiplier : 1);
      if (!Number.isFinite(base) || base <= 0) continue;
      const { error: updateError } = await db.from("bosses").update({
        base_respawn_hours: base, respawn_multiplier: multiplier,
        respawn_hours: Number((base * multiplier).toFixed(2)), updated_at: new Date().toISOString()
      }).eq("id", row.id);
      if (updateError) throw updateError;
      count++;
    }
    return { count };
  }
  if (action === "admin_set_selected_multipliers") {
    const updates = Array.isArray(body.updates) ? body.updates : [];
    if (updates.length > 5000) throw new Error("저장 목록이 너무 많습니다.");
    let count = 0;
    for (const item of updates) {
      const id = String(item.id || ""), multiplier = multiplierValue(item.multiplier);
      if (!id) throw new Error("보스 ID가 없습니다.");
      const { data: row, error } = await db.from("bosses")
        .select("base_respawn_hours,respawn_hours,respawn_multiplier").eq("id", id).single();
      if (error) throw error;
      const storedBase = Number(row.base_respawn_hours), current = Number(row.respawn_hours);
      const oldMultiplier = Number(row.respawn_multiplier || 1);
      const base = Number.isFinite(storedBase) && storedBase > 0 ? storedBase : current / (oldMultiplier > 0 ? oldMultiplier : 1);
      if (!Number.isFinite(base) || base <= 0) throw new Error("기준 재출현 시간이 올바르지 않습니다.");
      const { error: updateError } = await db.from("bosses").update({
        base_respawn_hours: base, respawn_multiplier: multiplier,
        respawn_hours: Number((base * multiplier).toFixed(2)), updated_at: new Date().toISOString()
      }).eq("id", id);
      if (updateError) throw updateError;
      count++;
    }
    return { count };
  }
  if (action === "admin_save_base_times") {
    const updates = Array.isArray(body.updates) ? body.updates : [];
    if (updates.length > 5000) throw new Error("저장 목록이 너무 많습니다.");
    let count = 0;
    for (const item of updates) {
      const id = String(item.id || ""), base = Number(item.base_respawn_hours);
      if (!id || !Number.isFinite(base) || base <= 0 || base > 10000) throw new Error("기준 시간 입력이 올바르지 않습니다.");
      const { data: row, error } = await db.from("bosses").select("respawn_multiplier").eq("id", id).single();
      if (error) throw error;
      const multiplier = Number(row.respawn_multiplier || 1);
      const { error: updateError } = await db.from("bosses").update({
        base_respawn_hours: base, respawn_hours: Number((base * multiplier).toFixed(2)),
        updated_at: new Date().toISOString()
      }).eq("id", id);
      if (updateError) throw updateError;
      count++;
    }
    return { count };
  }
  if (action === "admin_reset_all_boss_times") {
    const { count, error: countError } = await db.from("bosses")
      .select("id", { count: "exact", head: true });
    if (countError) throw countError;
    const now = new Date().toISOString();
    const { error } = await db.from("bosses").update({
      timer_reset_at: now, initial_spawn_at: null, updated_at: now
    }).not("id", "is", null);
    if (error) throw error;
    return { count: Number(count || 0) };
  }
  if (action === "admin_save_weekly_schedule") {
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (rows.length > 200) throw new Error("시간표 항목이 너무 많습니다.");
    const clean = rows.map((row: any) => {
      const day = Number(row.day_of_week), time = String(row.spawn_time || ""), name = String(row.boss_name || "").trim();
      if (!Number.isInteger(day) || day < 0 || day > 6 || !name ||
          !/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(time)) throw new Error("요일, 보스 이름 또는 시각이 올바르지 않습니다.");
      return { day_of_week: day, boss_name: name.slice(0,80), spawn_time: time, sort_order: Number(row.sort_order || 0) };
    });
    const { error: deleteError } = await db.from("weekly_loot_schedule").delete().not("id","is",null);
    if (deleteError) throw deleteError;
    if (clean.length) {
      const { error } = await db.from("weekly_loot_schedule").insert(clean);
      if (error) throw error;
    }
    return { count: clean.length };
  }
  if (action === "admin_save_fixed_schedule") {
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (rows.length > 200) throw new Error("고정보스 시간표 항목이 너무 많습니다.");
    const clean = rows.map((row: any) => {
      const time = String(row.time || "").trim();
      if (!/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(time)) throw new Error("고정보스 출현 시각이 올바르지 않습니다.");
      return {
        time,
        days: Array.from({length:7},(_,i)=>String(row.days?.[i] || "").slice(0,2000)),
        defaultLocation: String(row.defaultLocation || "").slice(0,500),
        locations: Array.from({length:7},(_,i)=>String(row.locations?.[i] || "").slice(0,500)),
        merges: Array.isArray(row.merges) ? row.merges.slice(0,7).map((m:any)=>({
          start:Math.max(0,Math.min(6,Number(m.start)||0)),end:Math.max(0,Math.min(6,Number(m.end)||0))
        })) : []
      };
    });
    const { error } = await db.from("fixed_boss_schedule").upsert({
      id:1,schedule:clean,updated_at:new Date().toISOString(),updated_by:uid
    },{onConflict:"id"});
    if (error) throw error;
    return { success:true,count:clean.length };
  }
  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  try {
    const body = await req.json();
    const uid = await requireSupabaseAdmin(req);
    const data = await handleAction(uid, body);
    return json({ ok: true, data });
  } catch (error) {
    console.error("botam-admin-api error", error);
    return json({ ok: false, error: String(error) }, 400);
  }
});

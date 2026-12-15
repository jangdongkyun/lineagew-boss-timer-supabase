import * as webpush from "jsr:@negrel/webpush@0.5.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const cronSecret = Deno.env.get("PUSH_CRON_SECRET")!;
const vapidContact = Deno.env.get("VAPID_CONTACT")!;
const vapidKeysJson = Deno.env.get("VAPID_KEYS_JSON")!;
const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

let appServerPromise: Promise<webpush.ApplicationServer> | null = null;
async function getAppServer() {
  if (!appServerPromise) {
    const vapidKeys = await webpush.importVapidKeys(JSON.parse(vapidKeysJson), { extractable: false });
    appServerPromise = webpush.ApplicationServer.new({
      contactInformation: vapidContact.startsWith("mailto:") ? vapidContact : `mailto:${vapidContact}`,
      vapidKeys,
    });
  }
  return await appServerPromise;
}

async function verifySupabaseAdmin(req: Request): Promise<string> {
 const authorization=req.headers.get("Authorization")||"";if(!authorization.startsWith("Bearer "))throw new Error("관리자 로그인이 필요합니다.");
 const token=authorization.slice(7).trim();const {data,error}=await db.auth.getUser(token);
 if(error||!data?.user?.id)throw new Error("유효하지 않은 Supabase 로그인입니다.");
 const uid=String(data.user.id);const {data:profile,error:profileError}=await db.from("profiles").select("id,role,account_status").eq("id",uid).maybeSingle();
 if(profileError)throw profileError;if(!profile||profile.role!=="admin"||profile.account_status!=="active")throw new Error("관리자만 푸시 기기를 등록할 수 있습니다.");
 return uid;
}
async function registerAdminDevice(req: Request, body: Record<string, any>) {
  const uid = await verifySupabaseAdmin(req);
  const subscription = body.subscription;
  const endpoint = String(subscription?.endpoint || "");
  if (!endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    return json({ ok: false, error: "브라우저 푸시 구독 정보가 올바르지 않습니다." }, 400);
  }
  const { data: existing, error: findError } = await db.from("push_subscriptions")
    .select("id").eq("user_id", uid).eq("endpoint", endpoint).maybeSingle();
  if (findError) throw findError;
  if (existing?.id) {
    const { error } = await db.from("push_subscriptions")
      .update({ subscription, enabled: true, updated_at: new Date().toISOString() }).eq("id", existing.id);
    if (error) throw error;
  } else {
    const { error } = await db.from("push_subscriptions").insert({
      user_id: uid, endpoint, subscription, enabled: true
    });
    if (error) throw error;
  }
  const { data: setting, error: settingError } = await db.from("user_alert_settings")
    .select("user_id").eq("user_id", uid).maybeSingle();
  if (settingError) throw settingError;
  if (setting) {
    const { error } = await db.from("user_alert_settings")
      .update({ push_enabled: true, updated_at: new Date().toISOString() }).eq("user_id", uid);
    if (error) throw error;
  } else {
    const { error } = await db.from("user_alert_settings").insert({ user_id: uid, push_enabled: true });
    if (error) throw error;
  }
  return json({ ok: true, registered: true });
}

async function disableAdminDevice(req: Request, body: Record<string, any>) {
  const uid = await verifySupabaseAdmin(req);
  const endpoint = String(body.endpoint || "");
  if (endpoint) {
    const { error } = await db.from("push_subscriptions")
      .update({ enabled: false, updated_at: new Date().toISOString() })
      .eq("user_id", uid).eq("endpoint", endpoint);
    if (error) throw error;
  }
  return json({ ok: true, disabled: true });
}

async function getAdminDeviceStatus(req: Request, body: Record<string, any>) {
  const uid = await verifySupabaseAdmin(req);
  const endpoint = String(body.endpoint || "");
  if (!endpoint) return json({ ok: true, enabled: false });
  const [{ data: subscription, error: subscriptionError }, { data: settings, error: settingsError }] = await Promise.all([
    db.from("push_subscriptions").select("enabled")
      .eq("user_id", uid).eq("endpoint", endpoint).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("user_alert_settings").select("push_enabled,push_alert_spawn").eq("user_id", uid).maybeSingle()
  ]);
  if (subscriptionError) throw subscriptionError;
  if (settingsError) throw settingsError;
  return json({
    ok: true,
    enabled: subscription?.enabled === true && settings?.push_enabled === true && settings?.push_alert_spawn !== false
  });
}

async function sendTestPush(req: Request, body: Record<string, any>) {
  const uid = await verifySupabaseAdmin(req);
  const endpoint = String(body.endpoint || "");
  if (!endpoint) return json({ ok: false, error: "현재 기기의 구독 정보가 없습니다." }, 400);
  const { data: rows, error } = await db.from("push_subscriptions")
    .select("id,subscription").eq("user_id", uid).eq("endpoint", endpoint).eq("enabled", true);
  if (error) throw error;
  if (!rows?.length) return json({ ok: false, error: "푸시 기기가 등록되어 있지 않습니다." }, 404);
  const appServer = await getAppServer();
  let sent = 0;
  for (const row of rows) {
    try {
      await appServer.subscribe(row.subscription).pushTextMessage(JSON.stringify({
        title: "보탐봇 푸시 테스트", body: "앱을 닫은 상태에서도 이 알림이 도착하는지 확인해 주세요.",
        url: "./", tag: "botam-push-test"
      }), { ttl: 60, urgency: "high", topic: "botam-test" });
      sent++;
    } catch (error) {
      const message = String(error);
      if (message.includes("404") || message.includes("410") || message.toLowerCase().includes("gone")) {
        await db.from("push_subscriptions").delete().eq("id", row.id);
      }
      console.error("test push failed", error);
    }
  }
  return json({ ok: sent > 0, sent });
}

async function sendScheduledSpawn(body: Record<string, any>) {
  const suppliedSecret = reqHeaderSecret(body);
  if (!cronSecret || suppliedSecret !== cronSecret) return json({ ok: false, error: "Unauthorized" }, 401);
  const bossId = String(body.boss_id || "");
  const cutInputAt = String(body.cut_input_at || "");
  if (!bossId || !cutInputAt) return json({ ok: false, error: "예약 정보가 없습니다." }, 400);

  const { data: claimed, error: claimError } = await db.rpc("botam_claim_boss_spawn_push", {
    p_boss_id: bossId, p_cut_input_at: cutInputAt
  });
  if (claimError) throw claimError;
  const job = Array.isArray(claimed) ? claimed[0] : claimed;
  if (!job) return json({ ok: true, sent: 0, skipped: true, reason: "stale, early, or already claimed" });

  // Keep the queue row only until the one-shot dispatch is claimed.
  // Delivery outcomes and failures are intentionally not persisted.
  const { error: queueDeleteError } = await db.from("boss_spawn_push_jobs")
    .delete().eq("boss_id", bossId).eq("cut_input_at", cutInputAt);
  if (queueDeleteError) throw queueDeleteError;

  try {
    const [{ data: cut, error: cutError }, { data: boss, error: bossError }] = await Promise.all([
      db.from("botam_live_cuts").select("boss_id,cut_at,cut_input_at").eq("boss_id", bossId).maybeSingle(),
      db.from("bosses").select("id,name,respawn_hours,is_active,timer_reset_at").eq("id", bossId).maybeSingle()
    ]);
    if (cutError) throw cutError;
    if (bossError) throw bossError;
    const sameGeneration = cut && boss && boss.is_active === true &&
      String(cut.cut_input_at) === String(job.cut_input_at) &&
      String(cut.cut_at) === String(job.cut_at) &&
      (!boss.timer_reset_at || Date.parse(cut.cut_at) > Date.parse(boss.timer_reset_at));
    const cutMs = cut ? Date.parse(cut.cut_at) : NaN;
    const intervalMs = boss ? Number(boss.respawn_hours) * 3600000 : NaN;
    const jobSpawnMs = Date.parse(job.spawn_at);
    const scheduledCycles = Number.isFinite(cutMs) && Number.isFinite(intervalMs) && intervalMs > 0
      ? Math.round((jobSpawnMs - cutMs) / intervalMs)
      : NaN;
    const computedSpawn = Number.isFinite(scheduledCycles) && scheduledCycles >= 1
      ? cutMs + scheduledCycles * intervalMs
      : NaN;
    const dispatchDelayMs = Date.now() - jobSpawnMs;
    if (!sameGeneration || !Number.isFinite(computedSpawn) ||
        Math.abs(computedSpawn - jobSpawnMs) > 1000 ||
        jobSpawnMs > Date.now() + 5000 || dispatchDelayMs > 120000) {
      await db.from("boss_spawn_push_jobs").update({
        status: "cancelled", last_error: "Cut or boss settings changed before delivery", updated_at: new Date().toISOString()
      }).eq("boss_id", bossId).eq("cut_input_at", cutInputAt);
      return json({ ok: true, sent: 0, skipped: true, reason: "stale schedule" });
    }

    const { data: admins, error: adminsError } = await db.from("profiles")
      .select("id").eq("role", "admin").eq("account_status", "active");
    if (adminsError) throw adminsError;
    const adminIds = (admins || []).map((row: any) => row.id);
    if (!adminIds.length) {
      await db.from("boss_spawn_push_jobs").update({ status: "skipped", updated_at: new Date().toISOString() }).eq("boss_id", bossId);
      return json({ ok: true, sent: 0, skipped: true, reason: "no active admin" });
    }
    const [{ data: settings, error: settingsError }, { data: subscriptions, error: subsError }] = await Promise.all([
      db.from("user_alert_settings").select("user_id,push_enabled,push_alert_spawn,push_boss_settings,push_quiet_hours_enabled,push_quiet_hours_start,push_quiet_hours_end,timezone").in("user_id", adminIds),
      db.from("push_subscriptions").select("id,user_id,subscription").eq("enabled", true).in("user_id", adminIds)
    ]);
    if (settingsError) throw settingsError;
    if (subsError) throw subsError;
    const settingsByUser = new Map((settings || []).map((row: any) => [String(row.user_id), row]));
    const isInQuietHours = (row: any, now = new Date()) => {
      if (row.push_quiet_hours_enabled !== true) return false;
      const timezone = String(row.timezone || "Asia/Seoul");
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23"
      }).formatToParts(now);
      const values: Record<string, string> = {};
      for (const part of parts) values[part.type] = part.value;
      const current = Number(values.hour || 0) * 60 + Number(values.minute || 0);
      const toMinutes = (value: unknown, fallback: string) => {
        const match = String(value || fallback).match(/^(\d{1,2}):(\d{2})/);
        return match ? Number(match[1]) * 60 + Number(match[2]) : 22 * 60;
      };
      const start = toMinutes(row.push_quiet_hours_start, "22:00");
      const end = toMinutes(row.push_quiet_hours_end, "08:00");
      if (start === end) return true;
      return start < end ? current >= start && current < end : current >= start || current < end;
    };
    const targets = (subscriptions || []).filter((row: any) => {
      const setting: any = settingsByUser.get(String(row.user_id));
      if (!setting || setting.push_enabled !== true || setting.push_alert_spawn === false) return false;
      const bossSettings = setting.push_boss_settings && typeof setting.push_boss_settings === "object"
        ? setting.push_boss_settings : {};
      if (bossSettings[bossId] === false) return false;
      if (isInQuietHours(setting)) return false;
      return true;
    });
    if (!targets.length) {
      await db.from("boss_spawn_push_jobs").update({ status: "skipped", updated_at: new Date().toISOString() }).eq("boss_id", bossId);
      return json({ ok: true, sent: 0, skipped: true, reason: "no enabled admin device" });
    }

    const appServer = await getAppServer();
    let sent = 0, failed = 0;
    const payload = JSON.stringify({
      title: "LINEAGE W 보스 출현!",
      body: `${boss.name} 출현 예정 시각입니다.`,
      url: "./",
      tag: `boss-spawn-${bossId}`
    });
    for (const row of targets) {
      try {
        await appServer.subscribe(row.subscription).pushTextMessage(payload, {
          ttl: 300, urgency: "high", topic: `spawn-${bossId.slice(0, 24)}`
        });
        sent++;
      } catch (error) {
        failed++;
        const message = String(error);
        if (message.includes("404") || message.includes("410") || message.toLowerCase().includes("gone")) {
          await db.from("push_subscriptions").delete().eq("id", row.id);
        }
        console.error("scheduled spawn push failed", row.id, error);
      }
    }
    await db.from("boss_spawn_push_jobs").update({
      status: sent > 0 ? "sent" : "failed",
      sent_at: sent > 0 ? new Date().toISOString() : null,
      last_error: failed ? `${failed} device(s) failed` : null,
      updated_at: new Date().toISOString()
    }).eq("boss_id", bossId).eq("cut_input_at", cutInputAt);
    return json({ ok: sent > 0, sent, failed, boss: boss.name });
  } catch (error) {
    await db.from("boss_spawn_push_jobs").update({
      status: "failed", last_error: String(error).slice(0, 1000), updated_at: new Date().toISOString()
    }).eq("boss_id", bossId).eq("cut_input_at", cutInputAt);
    throw error;
  }
}
function reqHeaderSecret(body: Record<string, any>) {
  return String(body.__cron_secret || "");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");
    if (action === "vapid_public_key") {
      const keys = JSON.parse(vapidKeysJson);
      return json({ ok: true, publicKey: String(keys.publicKey || "") });
    }
    if (action === "vapid_health") {
      if (req.headers.get("x-cron-secret") !== cronSecret || !cronSecret) {
        return json({ ok: false, error: "Unauthorized" }, 401);
      }
      await getAppServer();
      return json({ ok: true, vapid_ready: true });
    }
    if (action === "register_admin_device") return await registerAdminDevice(req, body);
    if (action === "admin_device_status") return await getAdminDeviceStatus(req, body);
    if (action === "disable_admin_device") return await disableAdminDevice(req, body);
    if (action === "test_admin_device") return await sendTestPush(req, body);
    if (req.headers.get("x-cron-secret") !== cronSecret || !cronSecret) {
      return json({ ok: false, error: "Unauthorized" }, 401);
    }
    // Cron payload is authenticated by the Vault-backed secret header, not by browser input.
    return await sendScheduledSpawn({ ...body, __cron_secret: req.headers.get("x-cron-secret") });
  } catch (error) {
    console.error("boss-spawn-push error", error);
    return json({ ok: false, error: String(error) }, 500);
  }
});

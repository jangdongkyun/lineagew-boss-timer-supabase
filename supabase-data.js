import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.8";

const SUPABASE_URL = "https://jswekbrsjkylrwhgvvre.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_s4gO0UlJvICe6eQSzFA9MQ_RWxo02po";
const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  realtime: { params: { eventsPerSecond: 5 } }
});

export async function getSupabaseSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session || null;
}
export function onSupabaseAuthStateChange(callback) {
  return supabase.auth.onAuthStateChange(callback);
}
export async function supabaseSignIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: String(email || "").trim(), password
  });
  if (error) throw error;
  return data;
}
export async function supabaseSignOut() {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}
export async function supabaseChangePassword(password) {
  const { data, error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
  return data;
}
async function currentAuthUserId() { const session = await getSupabaseSession(); return session?.user?.id ? String(session.user.id) : null; }
async function adminAuthToken() { const session = await getSupabaseSession(); if (session?.access_token) return session.access_token; throw new Error("Supabase 관리자 로그인이 필요합니다."); }
async function adminCall(action, payload = {}) {
  const token = await adminAuthToken();
  const { data, error } = await supabase.functions.invoke("botam-admin-api", {
    body: { action, ...payload },
    headers: { Authorization: `Bearer ${token}` }
  });
  if (error) throw error;
  if (!data?.ok) throw new Error(data?.error || "관리자 요청을 처리하지 못했습니다.");
  return data.data;
}
async function pushCall(action, payload = {}, authenticated = false) {
  const headers = authenticated ? { Authorization: `Bearer ${await adminAuthToken()}` } : {};
  const { data, error } = await supabase.functions.invoke("boss-spawn-push", {
    body: { action, ...payload }, headers
  });
  if (error) throw error;
  if (!data?.ok) throw new Error(data?.error || "푸시 요청을 처리하지 못했습니다.");
  return data;
}
function validCutTimestamp(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("컷 시각이 올바르지 않습니다.");

  // 컷 입력은 항상 과거 시각으로 해석합니다.
  // 입력 시각이 현재보다 미래라면 같은 시각을 유지한 채 하루씩 과거로 이동합니다.
  const now = Date.now();
  while (date.getTime() > now) {
    date.setDate(date.getDate() - 1);
  }
  return date.toISOString();
}
function sortBosses(rows) {
  return (rows || []).filter(row => row.is_active !== false)
    .sort((a,b) => String(a.name || "").localeCompare(String(b.name || ""), "ko"));
}
function sortCuts(rows) {
  return (rows || []).sort((a,b) => Date.parse(b.cut_at || 0) - Date.parse(a.cut_at || 0));
}
function stopChannel(channel) {
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    supabase.removeChannel(channel).catch(() => {});
  };
}

export async function getProfile(uid) {
  const currentId = await currentAuthUserId();
  if (!currentId || currentId !== String(uid)) throw new Error("본인 관리자 계정을 확인할 수 없습니다.");
  const profile = await adminCall("get_profile");
  if (profile.account_status !== "active") throw new Error("이용할 수 없는 계정입니다.");
  return profile;
}
export async function getMainScreenData(uid) {
  const [profile, bosses, cuts] = await Promise.all([getProfile(uid), getBosses(), getCuts(150)]);
  return { profile, bosses, cuts };
}
export async function getBosses() {
  const { data, error } = await supabase.from("bosses")
    .select("id,name,aliases,respawn_hours,base_respawn_hours,respawn_multiplier,initial_spawn_at,timer_reset_at,is_active,updated_at")
    .eq("is_active", true).order("name", { ascending: true });
  if (error) throw error;
  return sortBosses(data || []);
}
export async function getCuts(maxRows = 500) {
  const limit = Math.max(1, Math.min(500, Number(maxRows) || 500));
  const { data, error } = await supabase.from("botam_live_cuts")
    .select("boss_id,cut_at,cut_input_at,updated_at")
    .order("cut_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return sortCuts((data || []).map(row => ({ id: row.boss_id, ...row })));
}
async function registerCut(bossId, cutAt) {
  const id = String(bossId || "");
  if (!id) throw new Error("보스 ID를 확인해 주세요.");
  const timestamp = validCutTimestamp(cutAt);
  const { data, error } = await supabase.rpc("botam_register_boss_cut", {
    p_boss_id: id, p_cut_at: timestamp
  });
  if (error) throw error;
  const row = data || {};
  return { id, ...row, boss_id: id };
}
export async function addCut({ bossId, cutAt }) {
  return await registerCut(bossId, cutAt);
}
export async function addCurrentCut({ bossId }) {
  const id = String(bossId || "");
  if (!id) throw new Error("보스 ID를 확인해 주세요.");
  const { data, error } = await supabase.rpc("botam_register_boss_cut_now", {
    p_boss_id: id
  });
  if (error) throw error;
  const row = data || {};
  return { id, ...row, boss_id: id };
}
export async function updateCutTime({ recordId, cutAt }) {
  await requireAdminClient();
  await registerCut(recordId, cutAt);
  return { ok: true };
}
export function watchCuts(callback, onError = console.error) {
  let stopped = false;
  let rows = [];
  getCuts(500).then(initial => {
    if (stopped) return;
    rows = initial;
    callback(rows);
  }).catch(onError);
  const channel = supabase.channel(`botam-cuts-${crypto.randomUUID()}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "botam_live_cuts" }, payload => {
      if (stopped) return;
      if (payload.eventType === "DELETE") {
        rows = rows.filter(row => String(row.boss_id) !== String(payload.old?.boss_id));
      } else {
        const item = { id: payload.new.boss_id, ...payload.new };
        rows = [...rows.filter(row => String(row.boss_id) !== String(item.boss_id)), item];
      }
      callback(sortCuts([...rows]));
    }).subscribe(status => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") onError(new Error("Supabase 컷 실시간 연결이 끊겼습니다."));
    });
  return () => { stopped = true; stopChannel(channel)(); };
}
export async function getFixedBossSchedule() {
  const { data, error } = await supabase.from("fixed_boss_schedule").select("id,schedule").eq("id", 1);
  if (error) throw error;
  return data || [];
}
export async function getWeeklyLootSchedule() {
  const { data, error } = await supabase.from("weekly_loot_schedule")
    .select("id,day_of_week,boss_name,spawn_time,sort_order").order("sort_order", { ascending: true });
  if (error) throw error;
  return data || [];
}
export async function getAlertSettings(uid) {
  const currentId = await currentAuthUserId();
  if (!currentId || currentId !== String(uid)) throw new Error("본인 알림 설정만 확인할 수 있습니다.");
  return await adminCall("get_alert_settings");
}
export async function saveMyProfile(uid, changes) {
  const currentId = await currentAuthUserId();
  if (!currentId || currentId !== String(uid)) throw new Error("본인 프로필만 수정할 수 있습니다.");
  return await adminCall("save_profile", { changes });
}
export async function saveMyAlertSettings(uid, settings) {
  const currentId = await currentAuthUserId();
  if (!currentId || currentId !== String(uid)) throw new Error("본인 알림 설정만 수정할 수 있습니다.");
  return await adminCall("save_alert_settings", { settings });
}
async function requireAdminClient() {
  const uid = await currentAuthUserId();
  if (!uid) throw new Error("관리자 로그인이 필요합니다.");
  const profile = await getProfile(uid);
  if (profile.role !== "admin" || profile.account_status !== "active") throw new Error("관리자만 실행할 수 있습니다.");
  return uid;
}
export async function adminSetBossRespawnMultiplier(multiplier) {
  await requireAdminClient();
  const result = await adminCall("admin_set_multiplier", { multiplier });
  return Number(result?.count || 0);
}
export async function adminSetSelectedBossMultipliers(updates) {
  await requireAdminClient();
  const result = await adminCall("admin_set_selected_multipliers", { updates });
  return Number(result?.count || 0);
}
export async function adminSaveBossBaseTimes(updates) {
  await requireAdminClient();
  const result = await adminCall("admin_save_base_times", { updates });
  return Number(result?.count || 0);
}
export async function adminResetAllBossTimes() {
  await requireAdminClient();
  const result = await adminCall("admin_reset_all_boss_times");
  return Number(result?.count || 0);
}
export async function adminSaveWeeklyLootSchedule(rows) {
  await requireAdminClient();
  return await adminCall("admin_save_weekly_schedule", { rows });
}
export async function adminSaveFixedBossSchedule(rows) {
  await requireAdminClient();
  return await adminCall("admin_save_fixed_schedule", { rows });
}
export async function adminSaveBoss(payload) {
  await requireAdminClient();
  return await adminCall("admin_save_boss", { payload });
}
export async function adminSetBossActive(bossId, isActive) {
  await requireAdminClient();
  return await adminCall("admin_set_boss_active", { bossId, isActive });
}
export function watchProfile(uid, callback, onError = console.error) {
  getProfile(uid).then(callback).catch(onError);
  return () => {};
}
export function watchAlertSettings(uid, callback, onError = console.error) {
  getAlertSettings(uid).then(callback).catch(onError);
  return () => {};
}
export function watchBosses(callback, onError = console.error) {
  let stopped = false, rows = [];
  getBosses().then(initial => { if (!stopped) { rows = initial; callback(rows); } }).catch(onError);
  const channel = supabase.channel(`botam-bosses-${crypto.randomUUID()}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "bosses" }, payload => {
      if (stopped) return;
      if (payload.eventType === "DELETE" || payload.new?.is_active === false) {
        rows = rows.filter(row => String(row.id) !== String(payload.old?.id || payload.new?.id));
      } else {
        rows = [...rows.filter(row => String(row.id) !== String(payload.new.id)), payload.new];
      }
      callback(sortBosses([...rows]));
    }).subscribe(status => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") onError(new Error("Supabase 보스 실시간 연결이 끊겼습니다."));
    });
  return () => { stopped = true; stopChannel(channel)(); };
}
export function watchFixedBossSchedule(callback, onError = console.error) {
  let stopped = false, rows = [];
  getFixedBossSchedule().then(initial => { if (!stopped) { rows = initial; callback(rows); } }).catch(onError);
  const channel = supabase.channel(`botam-fixed-${crypto.randomUUID()}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "fixed_boss_schedule" }, payload => {
      if (stopped) return;
      rows = payload.eventType === "DELETE" ? [] : [payload.new];
      callback(rows);
    }).subscribe(status => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") onError(new Error("Supabase 고정보스 시간표 연결이 끊겼습니다."));
    });
  return () => { stopped = true; stopChannel(channel)(); };
}
export function watchWeeklyLootSchedule(callback, onError = console.error) {
  let stopped = false, rows = [];
  getWeeklyLootSchedule().then(initial => { if (!stopped) { rows = initial; callback(rows); } }).catch(onError);
  const channel = supabase.channel(`botam-weekly-${crypto.randomUUID()}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "weekly_loot_schedule" }, payload => {
      if (stopped) return;
      if (payload.eventType === "DELETE") rows = rows.filter(row => String(row.id) !== String(payload.old?.id));
      else rows = [...rows.filter(row => String(row.id) !== String(payload.new.id)), payload.new];
      callback([...rows].sort((a,b) => Number(a.sort_order || 0) - Number(b.sort_order || 0)));
    }).subscribe(status => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") onError(new Error("Supabase 주간 시간표 연결이 끊겼습니다."));
    });
  return () => { stopped = true; stopChannel(channel)(); };
}
export async function getVapidPublicKey() {
  const { data, error } = await supabase.functions.invoke("boss-spawn-push", { body: { action: "vapid_public_key" } });
  if (error) throw error;
  if (!data?.ok || !data.publicKey) throw new Error("푸시 공개 키를 불러오지 못했습니다.");
  return data.publicKey;
}
export async function getAdminPushDeviceStatus(endpoint) {
  return await pushCall("admin_device_status", { endpoint }, true);
}
export async function registerAdminPushDevice(subscription) {
  return await pushCall("register_admin_device", { subscription }, true);
}
export async function disableAdminPushDevice(endpoint) {
  return await pushCall("disable_admin_device", { endpoint }, true);
}
export async function testAdminPushDevice(endpoint) {
  return await pushCall("test_admin_device", { endpoint }, true);
}

import {
 getSupabaseSession,onSupabaseAuthStateChange,supabaseSignIn,supabaseSignOut,supabaseChangePassword,getProfile,
 getMainScreenData,getBosses,getCuts,addCut,addCurrentCut,updateCutTime,getFixedBossSchedule,getWeeklyLootSchedule,getAlertSettings,
 adminSetBossRespawnMultiplier,adminSetSelectedBossMultipliers,adminSaveBossBaseTimes,adminResetAllBossTimes,adminSaveBoss,
 adminSetBossActive,adminSaveWeeklyLootSchedule,adminSaveFixedBossSchedule,saveMyProfile,saveMyAlertSettings,
 watchCuts,watchProfile,watchBosses,watchFixedBossSchedule,watchWeeklyLootSchedule,watchAlertSettings,
 getVapidPublicKey,getAdminPushDeviceStatus,registerAdminPushDevice,disableAdminPushDevice,testAdminPushDevice
} from "./supabase-data.js";
function normalizeUser(user){if(!user)return null;const id=String(user.id||user.uid||"");return {...user,id,uid:id};}
async function signIn(email,password){const result=await supabaseSignIn(email,password);const user=normalizeUser(result.user);const profile=await getProfile(user.id);return {user,profile};}
function watchAuth(callback){
 let active=true,lastUid=null;
 const publish=async session=>{if(!active)return;const raw=session?.user||null;const uid=raw?.id?String(raw.id):null;if(uid===lastUid&&uid!==null)return;lastUid=uid;if(!uid){callback({user:null,profile:null});return;}try{const profile=await getProfile(uid);if(active&&lastUid===uid)callback({user:normalizeUser(raw),profile});}catch(e){console.error("Supabase 로그인 상태 확인 실패:",e);if(active&&lastUid===uid)callback({user:null,profile:null});}};
 const {data:{subscription}}=onSupabaseAuthStateChange((_event,session)=>{void publish(session);});
 void getSupabaseSession().then(publish).catch(e=>{console.error("Supabase 세션 확인 실패:",e);if(active)callback({user:null,profile:null});});
 return ()=>{active=false;subscription.unsubscribe();};
}
const api={signIn,signOut:supabaseSignOut,watchAuth,changePassword:supabaseChangePassword,getProfile,getMainScreenData,getBosses,getCuts,addCut,addCurrentCut,updateCutTime,getFixedBossSchedule,getWeeklyLootSchedule,getAlertSettings,adminSetBossRespawnMultiplier,adminSetSelectedBossMultipliers,adminSaveBossBaseTimes,adminResetAllBossTimes,adminSaveBoss,adminSetBossActive,adminSaveWeeklyLootSchedule,adminSaveFixedBossSchedule,saveMyProfile,saveMyAlertSettings,watchCuts,watchProfile,watchBosses,watchFixedBossSchedule,watchWeeklyLootSchedule,watchAlertSettings,getVapidPublicKey,getAdminPushDeviceStatus,registerAdminPushDevice,disableAdminPushDevice,testAdminPushDevice};
window.botamSupabaseAPI=api;window.dispatchEvent(new CustomEvent("botam-supabase-api-ready",{detail:api}));

// Fill these in from Supabase > Project Settings > API.
// The "anon public" key is meant to be in a web page; your data is protected by the
// database rules in supabase/schema.sql, not by keeping this key secret.
// Only the live address uses the live database. Any other copy of this app uses the test database, so trying
// something out can never change real tickets. If the app moves to a new address, change LIVE_HOST.
const LIVE_HOST = "briangrantplc-lgtm.github.io";
window.APP_CONFIG = location.hostname === LIVE_HOST ? {
  SUPABASE_URL: "https://yapwilufdkgwplkzrsvp.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_NbXjYhiTN1SJCXi8M0aIxA_4trsiDWe"
} : {
  SUPABASE_URL: "https://endchpdyytquizhnlwlb.supabase.co",  // "LineworX TEST COPY" in Supabase
  SUPABASE_ANON_KEY: "sb_publishable_Tz73DvPfBBy_4LLm1HUzew_WWuVlDtR",
  TEST: true
};
if (window.APP_CONFIG.TEST) addEventListener("DOMContentLoaded", () => {
  const tag = document.createElement("div");
  tag.textContent = "TEST COPY: nothing here is real";
  tag.style.cssText = "position:fixed;left:50%;bottom:0;transform:translateX(-50%);z-index:9999;padding:2px 10px;font:600 12px system-ui;background:#ffd400;color:#000;border-radius:6px 6px 0 0;pointer-events:none";
  document.body.append(tag);
});

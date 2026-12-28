// ============================================
// STUDENT GUARD + ACCOUNT STATUS NOTICE
// Include after the Supabase JS library on student-facing portal pages.
// Inactive students retain portal access and receive a persistent notice.
// Soft-deleted records are still signed out.
// ============================================

(function () {
  "use strict";

  const SUPABASE_URL = "https://cjrpjekmqrckozrbtwps.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_nR5kvC32lYVX0OflJM8sUA_tBaqRy1b";
  const WHATSAPP_NUMBER = "2347054711066";

  function clearStudentSession() {
    sessionStorage.clear();
    localStorage.removeItem("studentSession");
    localStorage.removeItem("currentAssessmentId");
  }

  function installNoticeStyles() {
    if (document.getElementById("inactive-account-notice-styles")) return;

    // Critical styles are applied immediately so the notice never waits for
    // an external stylesheet before becoming visible.
    const style = document.createElement("style");
    style.id = "inactive-account-notice-styles";
    style.textContent = `
      .inactive-account-notice{position:fixed;top:var(--nav-height,64px);left:0;z-index:999;width:100%;min-height:48px;display:flex;align-items:center;overflow:hidden;color:#fff;background:linear-gradient(105deg,#8f1712 0%,#b42318 48%,#8f1712 100%);border-bottom:1px solid rgba(255,255,255,.2);box-shadow:0 4px 12px rgba(90,10,10,.22)}
      .inactive-notice-viewport{width:100%;overflow:hidden;white-space:nowrap}
      .inactive-notice-track{display:flex;align-items:center;width:max-content;animation:inactiveNoticeScroll 42s linear infinite;will-change:transform}
      .inactive-notice-track[dir="rtl"]{animation-name:inactiveNoticeScrollRtl}
      .inactive-notice-message{display:inline-flex;align-items:center;flex:0 0 auto;gap:8px;padding:0 34px;min-height:48px;font-size:.92rem;font-weight:650;white-space:nowrap;unicode-bidi:isolate}
      .inactive-notice-contact{color:#fff;text-decoration:underline;text-underline-offset:3px;font-weight:800}
      .inactive-notice-contact:hover,.inactive-notice-contact:focus-visible{color:#ffe4a8}
      @keyframes inactiveNoticeScroll{from{transform:translateX(0)}to{transform:translateX(-50%)}}
      @keyframes inactiveNoticeScrollRtl{from{transform:translateX(0)}to{transform:translateX(50%)}}
      body.has-inactive-account-notice{padding-top:calc(var(--nav-height,64px) + 48px)}
      @media(max-width:600px){.inactive-account-notice{min-height:56px}.inactive-notice-message{min-height:56px;padding:0 24px;font-size:.84rem}body.has-inactive-account-notice{padding-top:calc(var(--nav-height,64px) + 56px)}.inactive-notice-track{animation-duration:48s}}
      @media(prefers-reduced-motion:reduce){.inactive-notice-track{animation:none;width:100%;justify-content:center;white-space:normal}.inactive-notice-message{white-space:normal;flex-wrap:wrap;justify-content:center;text-align:center;padding:8px 16px}.inactive-notice-message[aria-hidden="true"]{display:none}.inactive-notice-viewport{white-space:normal}}
    `;
    (document.head || document.documentElement).appendChild(style);

    // Load the standalone stylesheet in parallel for the normal CSS source,
    // without making the visible notice wait for its network request.
    if (!document.querySelector('link[data-inactive-notice-css]')) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "student-status.css";
      link.dataset.inactiveNoticeCss = "true";
      document.head.appendChild(link);
    }
  }

  async function showInactiveAccountNotice() {
    if (document.getElementById("inactiveAccountNotice")) return;

    if (document.getElementById("inactiveAccountNotice")) return;
    installNoticeStyles();

    if (!document.body) {
      document.addEventListener("DOMContentLoaded", showInactiveAccountNotice, { once: true });
      return;
    }

    const language = localStorage.getItem("lang") || "en";
    const isArabic = language === "ar";
    const notice = document.createElement("aside");

    notice.id = "inactiveAccountNotice";
    notice.className = "inactive-account-notice";
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");
    notice.setAttribute("aria-label", isArabic
      ? "إشعار الحساب غير النشط"
      : "Inactive account notification");

    const englishMessage = `
      ⚠️ Your account has been deactivated. You can still access your portal and personal information, but access to academic activities is currently restricted.
      <a class="inactive-notice-contact" href="https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent("Assalamu Alaikum. I need assistance with my inactive Al-Bayan student account.")}" target="_blank" rel="noopener noreferrer">Please contact the administration</a> for assistance.
    `;

    const arabicMessage = `
      ⚠️ نُحِيطُكُمْ عِلْمًا بِأَنَّ حِسَابَكُمْ قَدْ تَمَّ تَعْطِيلُهُ. يُمْكِنُكُمْ مُوَاصَلَةُ الدُّخُولِ إِلَى بَوَّابَتِكُمْ وَالِاطِّلَاعُ عَلَى مَعْلُومَاتِكُمُ الشَّخْصِيَّةِ، وَلَكِنْ سَيَتَعَذَّرُ عَلَيْكُمُ الْوُصُولُ إِلَى الْأَنْشِطَةِ الْأَكَادِيمِيَّةِ حَالِيًّا.
      <a class="inactive-notice-contact" href="https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent("السلام عليكم، أحتاج إلى مساعدة بخصوص حسابي الطلابي غير النشط في معهد البيان.")}" target="_blank" rel="noopener noreferrer">يُرْجَى التَّوَاصُلُ مَعَ الْإِدَارَةِ</a> لِلْمُسَاعَدَةِ.
    `;

    const message = isArabic ? arabicMessage : englishMessage;
    const direction = isArabic ? "rtl" : "ltr";
    const lang = isArabic ? "ar" : "en";

    notice.innerHTML = `
      <div class="inactive-notice-viewport">
        <div class="inactive-notice-track" dir="${direction}">
          <span class="inactive-notice-message" dir="${direction}" lang="${lang}">${message}</span>
          <span class="inactive-notice-message" dir="${direction}" lang="${lang}" aria-hidden="true">${message}</span>
        </div>
      </div>
    `;

    const nav = document.querySelector(".master-nav");
    if (nav && nav.parentNode) {
      nav.insertAdjacentElement("afterend", notice);
    } else {
      document.body.appendChild(notice);
    }

    document.body.classList.add("has-inactive-account-notice");
  }

  async function checkStudentStillActive() {
    const role = sessionStorage.getItem("role");
    const matric = sessionStorage.getItem("matric");

    if (role !== "student" || !matric) return;
    if (!window.supabase || !window.supabase.createClient) return;

    try {
      const client = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false }
      });

      const { data, error } = await client
        .from("students")
        .select("deleted, status")
        .eq("matric_number", matric)
        .maybeSingle();

      // Fail open on lookup problems so a network issue does not sign the student out.
      if (error) {
        console.error("Student status check failed:", error);
        return;
      }

      if (!data || data.deleted === true) {
        clearStudentSession();
        const msg = (typeof t === "function")
          ? t("Your account is no longer active. Please contact the institute.")
          : "Your account is no longer active. Please contact the institute.";
        alert(msg);
        window.location.href = "login.html";
        return;
      }

      const currentStatus = String(data.status || "").toLowerCase();
      const cachedMatric = localStorage.getItem("inactiveNoticeMatric");
      if (currentStatus === "inactive") {
        localStorage.setItem("inactiveNoticeMatric", matric);
        localStorage.setItem("inactiveNoticeStatus", "inactive");
        await showInactiveAccountNotice();
      } else {
        if (cachedMatric === matric) {
          localStorage.removeItem("inactiveNoticeMatric");
          localStorage.removeItem("inactiveNoticeStatus");
        }
        document.getElementById("inactiveAccountNotice")?.remove();
        document.body?.classList.remove("has-inactive-account-notice");
      }
    } catch (e) {
      console.error("Student guard check failed:", e);
    }
  }


  // Shared, strict gate for academic activities. Unlike the visual notice check,
  // this always fetches the student's current status and fails closed on errors.
  let academicStatusClient = null;

  async function fetchCurrentStudentAccess(matric) {
    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      throw new Error("Supabase client is unavailable.");
    }

    if (!academicStatusClient) {
      academicStatusClient = window.supabase.createClient(
        SUPABASE_URL,
        SUPABASE_PUBLISHABLE_KEY,
        { auth: { persistSession: false, autoRefreshToken: false } }
      );
    }

    const { data, error } = await academicStatusClient
      .from("students")
      .select("status, deleted")
      .eq("matric_number", matric)
      .maybeSingle();

    if (error) throw error;
    if (!data || data.deleted === true) {
      return { allowed: false, missing: true, status: "missing" };
    }

    const status = String(data.status || "").trim().toLowerCase();
    return { allowed: status === "active", missing: false, status };
  }

  async function requireActiveStudent(options = {}) {
    const redirectTo = options.redirectTo || "students-dashboard.html";
    const role = sessionStorage.getItem("role");
    const matric = sessionStorage.getItem("matric");

    if (role !== "student" || !matric) {
      sessionStorage.setItem(
        "postLoginRedirect",
        location.pathname.split("/").pop() + location.search
      );
      window.location.replace("login.html");
      return false;
    }

    try {
      const access = await fetchCurrentStudentAccess(matric);

      if (access.allowed) return true;

      if (access.missing) {
        clearStudentSession();
        alert("Your student account could not be verified. Please sign in again or contact the administration.");
        window.location.replace("login.html");
        return false;
      }

      if (access.status === "inactive") {
        localStorage.setItem("inactiveNoticeMatric", matric);
        localStorage.setItem("inactiveNoticeStatus", "inactive");
        await showInactiveAccountNotice();
      }

      alert("Academic activities are currently restricted for your account. You can still use your student portal. Please contact the administration for assistance.");
      sessionStorage.removeItem("examId");
      localStorage.removeItem("currentAssessmentId");
      window.location.replace(redirectTo);
      return false;
    } catch (error) {
      console.error("Academic access verification failed:", error);
      alert("We could not verify your account status, so academic access has not been granted. Please try again or contact the administration.");
      window.location.replace(redirectTo);
      return false;
    }
  }

  window.AlBayanStudentAccess = Object.freeze({
    requireActiveStudent,
    fetchCurrentStudentAccess
  });

  function restoreSavedSession() {
    try {
      if (sessionStorage.getItem("role") === "student" && sessionStorage.getItem("matric")) return;

      const raw = localStorage.getItem("studentSession");
      const saved = raw ? JSON.parse(raw) : null;

      if (saved && saved.role === "student" && saved.matric &&
          saved.expiresAt && Date.now() < saved.expiresAt) {
        sessionStorage.setItem("role", "student");
        sessionStorage.setItem("matric", saved.matric);
        if (saved.currentStudent) sessionStorage.setItem("currentStudent", saved.currentStudent);
        return;
      }

      sessionStorage.setItem("postLoginRedirect", location.pathname.split("/").pop() + location.search);
    } catch (e) {
      // Storage may be unavailable; the page's normal login flow will handle it.
    }
  }

  restoreSavedSession();

  // Reuse the last verified status immediately on subsequent portal pages,
  // then refresh it from Supabase in the background.
  if (
    sessionStorage.getItem("role") === "student" &&
    sessionStorage.getItem("matric") &&
    localStorage.getItem("inactiveNoticeMatric") === sessionStorage.getItem("matric") &&
    localStorage.getItem("inactiveNoticeStatus") === "inactive"
  ) {
    showInactiveAccountNotice();
  }

  installNoticeStyles();
  checkStudentStillActive();
})();

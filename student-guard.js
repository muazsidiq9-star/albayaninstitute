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
  const INACTIVE_RESTRICTED_PAGES = new Set([
    "register-courses.html",
    "my-courses.html",
    "test-welcome.html",
    "test-hall.html",
    "student-exam-timetable.html",
    "student-grades.html",
    "my-certificate.html"
  ]);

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
      const raw = localStorage.getItem("studentSession");
      const saved = raw ? JSON.parse(raw) : null;
      const token = sessionStorage.getItem("studentSessionToken") || saved?.sessionToken;

      if (!token) {
        clearStudentSession();
        window.location.replace("login.html");
        return;
      }

      const client = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false }
      });

      const { data: verified, error } = await client.rpc("verify_student_session", {
        p_token: token
      });

      if (error) {
        // Do not discard a valid local session during a temporary network/API
        // failure. Restricted academic actions must independently fail closed.
        console.error("Student session verification failed:", error);
        return;
      }

      const data = verified && verified.length ? verified[0] : null;
      if (!data || data.matric_number !== matric) {
        clearStudentSession();
        const msg = (typeof t === "function")
          ? t("Your session has expired. Please log in again.")
          : "Your session has expired. Please log in again.";
        alert(msg);
        window.location.replace("login.html");
        return;
      }

      sessionStorage.setItem("studentSessionToken", token);
      const currentStudent = {
        matric_number: data.matric_number,
        fullname: data.fullname,
        email: data.email,
        level: data.level_arabic,
        batch: data.batch,
        country: data.country,
        plan_type: data.plan_type
      };
      sessionStorage.setItem("currentStudent", JSON.stringify(currentStudent));
      if (saved) {
        saved.currentStudent = JSON.stringify(currentStudent);
        saved.expiresAt = new Date(data.session_expires_at).getTime();
        localStorage.setItem("studentSession", JSON.stringify(saved));
      }

      const currentStatus = String(data.account_status || "").toLowerCase();
      const cachedMatric = localStorage.getItem("inactiveNoticeMatric");
      if (currentStatus === "inactive") {
        localStorage.setItem("inactiveNoticeMatric", matric);
        localStorage.setItem("inactiveNoticeStatus", "inactive");
        await showInactiveAccountNotice();

        const currentPage = location.pathname.split("/").pop().toLowerCase();
        if (INACTIVE_RESTRICTED_PAGES.has(currentPage)) {
          window.location.replace("students-dashboard.html");
          return;
        }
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

  function restoreSavedSession() {
    try {
      if (sessionStorage.getItem("role") === "student" && sessionStorage.getItem("matric")) return;

      const raw = localStorage.getItem("studentSession");
      const saved = raw ? JSON.parse(raw) : null;

      if (saved && saved.role === "student" && saved.matric &&
          saved.sessionToken && saved.expiresAt && Date.now() < saved.expiresAt) {
        sessionStorage.setItem("role", "student");
        sessionStorage.setItem("matric", saved.matric);
        sessionStorage.setItem("studentSessionToken", saved.sessionToken);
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

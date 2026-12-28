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

  function loadNoticeStyles() {
    return new Promise((resolve) => {
      const existing = document.getElementById("inactive-account-notice-styles");

      if (existing) {
        if (existing.sheet) {
          resolve();
        } else {
          existing.addEventListener("load", resolve, { once: true });
          existing.addEventListener("error", resolve, { once: true });
        }
        return;
      }

      const link = document.createElement("link");
      link.id = "inactive-account-notice-styles";
      link.rel = "stylesheet";
      link.href = "student-status.css";
      link.onload = resolve;
      link.onerror = () => {
        console.error("Could not load inactive account notice styles.");
        resolve();
      };
      document.head.appendChild(link);
    });
  }

  async function showInactiveAccountNotice() {
    if (document.getElementById("inactiveAccountNotice")) return;

    // Wait for the stylesheet before inserting the notice. This prevents
    // unstyled English/Arabic text flashing above the page during loading.
    await loadNoticeStyles();

    if (document.getElementById("inactiveAccountNotice")) return;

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

      if (String(data.status || "").toLowerCase() === "inactive") {
        await showInactiveAccountNotice();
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
  document.addEventListener("DOMContentLoaded", checkStudentStillActive);
})();

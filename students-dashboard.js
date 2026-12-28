// ===========================
// Student Session Restore + Guard
// ===========================
const DEV_BYPASS = false;

(function () {
  if (DEV_BYPASS) return;

  // Try to restore from localStorage if sessionStorage is empty
  const role = sessionStorage.getItem("role");
  if (!role) {
    const raw = localStorage.getItem("studentSession");
    if (raw) {
      try {
        const saved = JSON.parse(raw);
        if (saved.expiresAt && Date.now() < saved.expiresAt) {
          sessionStorage.setItem("role", saved.role);
          sessionStorage.setItem("matric", saved.matric);
          sessionStorage.setItem("currentStudent", saved.currentStudent);
          if (saved.sessionToken) sessionStorage.setItem("studentSessionToken", saved.sessionToken);
        } else {
          // Expired — clean up
          localStorage.removeItem("studentSession");
        }
      } catch (e) {
        localStorage.removeItem("studentSession");
      }
    }
  }

  const restoredRole = sessionStorage.getItem("role");
  const restoredMatric = sessionStorage.getItem("matric");

  if (restoredRole !== "student" || !restoredMatric) {
    alert(t("Student login required"));
    window.location.href = "login.html";
  }
})();

const matric = sessionStorage.getItem("matric");

// Shared currency formatting — mirrors the admin dashboard's helper so
// amounts read as "$59" / "₦25,000", never a raw number with no symbol.
const CURRENCY_SYMBOLS = { NGN: "₦", USD: "$", EUR: "€", GBP: "£", GHS: "GH₵", SLE: "Le " };

// Set inside loadStats() once the student's real currency_due is fetched,
// so other functions (like renderMessage, which runs separately for the
// notifications list) have a correct fallback instead of hardcoding NGN.
let studentDefaultCurrency = "NGN";

function formatMoney(amount, currency) {
  const symbol = CURRENCY_SYMBOLS[currency] || currency || "₦";
  return `${symbol}${Number(amount || 0).toLocaleString()}`;
}

// Groups rows by currency and formats each total — a student should
// almost always be in one currency, but this stays correct even if a
// record was entered in a different one than usual.
// `defaultCurrency` is used when a row has no `currency` set (e.g. older
// records saved before currency tracking existed) — pass the student's
// own currency_due here so it never silently assumes NGN for everyone.
function formatGroupedTotals(rows, amountKey, defaultCurrency = "NGN") {
  const totals = {};
  (rows || []).forEach(r => {
    const cur = r.currency || defaultCurrency;
    totals[cur] = (totals[cur] || 0) + Number(r[amountKey] || 0);
  });
  const parts = Object.keys(totals).map(cur => formatMoney(totals[cur], cur));
  return parts.length ? parts.join(" + ") : formatMoney(0, defaultCurrency);
}

// ===========================
// Students Dashboard JS
// ===========================
document.addEventListener("DOMContentLoaded", () => {
  const message = sessionStorage.getItem("welcomeMessage");
  if (!message) return;

  const banner = document.createElement("div");
  banner.innerHTML = `<strong>${message}</strong>`;

  banner.style.position = "fixed";
  banner.style.top = "0";
  banner.style.left = "0";
  banner.style.width = "100%";
  banner.style.background = "#2b72ad";
  banner.style.color = "#fff";
  banner.style.fontSize = "1.2rem";
  banner.style.fontWeight = "bold";
  banner.style.textAlign = "center";
  banner.style.padding = "1rem 0";
  banner.style.zIndex = "9999";
  banner.style.boxShadow = "0 2px 6px rgba(0,0,0,0.3)";
  banner.style.transition = "opacity 0.7s ease";

  document.body.appendChild(banner);

  // Stay longer on dashboard
  setTimeout(() => {
    banner.style.opacity = "0";
    setTimeout(() => banner.remove(), 700);
  }, 5000); // 👈 5 seconds here

  // Clear so it doesn’t show again on refresh
  sessionStorage.removeItem("welcomeMessage");
});

document.addEventListener("DOMContentLoaded", async () => {
  const statsContainer = document.getElementById("stats-cards");
  const notificationsList = document.querySelector(".notifications-list");

  if (!matric) return;

  await loadStats(matric, statsContainer);
  await loadNotifications(matric, notificationsList);
});

// ===========================
// Error Logger
// ===========================
function logError(label, error) {
  if (error) console.error(label, error.message || error);
}

// ===========================
// Load Stats
// ===========================
let redirectTimer;
async function loadStats(matric, container) {
  if (!container) return;

  try {
    // ===========================
    // Get Student Level
    // ===========================
    const token = sessionStorage.getItem("studentSessionToken");
    if (!token) throw new Error("Secure student session is missing. Please sign in again.");

    const { data: academicData, error: academicError } = await sb.rpc(
      "get_student_academic_data",
      { p_token: token }
    );
    if (academicError) throw academicError;
    if (!academicData?.student) throw new Error("Your active student session could not be verified.");
    const student = academicData.student;

    const level = student?.level_arabic || t("Not assigned");
    const batch = student?.batch || t("Not assigned");
    // Falls back to the student's own registered currency (set at
    // registration / admin backfill) rather than assuming Naira for
    // payment/fee rows that don't carry their own currency.
    const defaultCurrency = student?.currency_due || "NGN";
    studentDefaultCurrency = defaultCurrency;

    // ===========================
    // Current Month Name
    // ===========================
    const now = new Date();
    const monthName = now.toLocaleString("default", { month: "long" });   // display only
    // Months are stored in English with the year, e.g. "October 2026"
    const MONTH_NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"];
    const currentMonthKey = `${MONTH_NAMES[now.getMonth()]} ${now.getFullYear()}`;

    // ===========================
    // Fetch THIS MONTH Payments
    // ===========================
    const monthlyPayments = academicData.monthly_payments || [];

    // ===========================
    // Monthly Total (grouped by currency — correct even if mixed)
    // ===========================
    const monthlyTotalDisplay = formatGroupedTotals(monthlyPayments, "amount", defaultCurrency);

    // ===========================
    // Payment Status
    // ===========================
    // Graduates no longer pay monthly, so show that instead of "Unpaid"
    const isGraduated = String(student?.status || "").toLowerCase() === "graduated";
    const paymentStatus = isGraduated
  ? t("🎓 Graduated")
  : (monthlyPayments?.length > 0
    ? "✅ Paid"
    : "❌ Unpaid");

    // ===========================
    // Cumulative Semester Score (GP-style)
    // Sums total_score across every released grade row that belongs to the
    // student's most recent (level, semester) pair -- same logic the grades
    // page uses for its "TOTAL SCORE SUM" on the semester report PDF.
    // IMPORTANT: semester alone ("First"/"Second") repeats at every level,
    // so it must be matched together with level_arabic, or this silently
    // sums the same-named semester across two different levels.
    // ===========================
    const grades = [...(academicData.grades || [])].sort(
      (a, b) => new Date(b.created_at) - new Date(a.created_at)
    );

    let currentSemester = null;
    let semesterTotal = "--";

    if (grades && grades.length) {
      // Newest-first order, so the first row's (level, semester) pair is
      // the current one.
      const latest = grades[0];
      currentSemester = latest.semester || null;
      const currentLevel = latest.level_arabic || null;

      const semesterGrades = currentSemester
        ? grades.filter(g => g.semester === currentSemester && g.level_arabic === currentLevel)
        : [latest];

      const sum = semesterGrades.reduce(
        (acc, g) => acc + (Number(g.total_score) || 0), 0
      );
      semesterTotal = sum.toFixed(2);
    }

    // ===========================
// Fetch Outstanding Fees
// ===========================
const { data: outstanding } = await sb
  .from("student_fee_status")
  .select("month, amount_due, currency")
  .eq("matric_number", matric)
  .eq("status", "unpaid");

// Remove duplicates (just in case)
const uniqueMonths = [...new Set((outstanding || []).map(o => o.month))];

const hasOutstanding = (outstanding || []).length > 0;
const outstandingDisplay = formatGroupedTotals(outstanding, "amount_due", defaultCurrency);

const outstandingMonths = uniqueMonths.join(", ");

// ===========================
// REMINDER (DASHBOARD - ALWAYS ON LOGIN)
// ===========================
if (hasOutstanding) {
  const reminderText = document.getElementById("reminderText");
  const modal = document.getElementById("reminderModal");
  const whatsappBtn = document.getElementById("whatsappReminder");

  if (reminderText && modal && whatsappBtn) {
  reminderText.innerHTML = tmpl("payment_reminder", {
    amount: outstandingDisplay,
    months: outstandingMonths
  });
  
    const message = encodeURIComponent(
      `Hello Sir/Madam, Please I will complete my payment for ${outstandingMonths} soon in sha Allah.`
    );

    whatsappBtn.href = `https://wa.me/2347048783082?text=${message}`;

    modal.classList.remove("hidden");

    // auto redirect (optional)
    redirectTimer = setTimeout(() => {
      window.location.href = "payment.html";
    }, 10000);
  }
}


  const outstandingHTML = hasOutstanding
  ? `
    <div class="fee-alert">
      <div class="fee-alert-icon">⚠️</div>

      <div>
        <strong>${tmpl("outstanding_payment")}</strong><br>

        ${tmpl("outstanding_message", {
          amount: `<span class="amount-red">${outstandingDisplay}</span>`,
          months: `<b>${outstandingMonths}</b>`
        })}
      </div>

      <button class="pay-btn" onclick="goToPayments()">
        ${tmpl("pay_now")}
      </button>
    </div>
  `
  : "";

    // ===========================
    // Render UI
    // ===========================
  container.innerHTML = `
  ${outstandingHTML}

  <div class="card">
    <div class="icon">🎓</div>
    <div class="details">
      <h3>${level}</h3>
      <p data-translate="Arabic Level">${t("Arabic Level")}</p>
    </div>
  </div>

  <div class="card">
    <div class="icon">📅</div>
    <div class="details">
      <h3>${batch}</h3>
      <p data-translate="Batch">${t("Batch")}</p>
    </div>
  </div>

  <div class="card">
    <div class="icon">💳</div>
    <div class="details">
      <h3>${paymentStatus}</h3>
      <p>${tmpl("month_payment", { month: monthName })}</p>
    </div>
  </div>

  <div class="card">
    <div class="icon">💰</div>
    <div class="details">
      <h3>${monthlyTotalDisplay}</h3>
      <p>${tmpl("month_amount", { month: monthName })}</p>
    </div>
  </div>

  <div class="card">
    <div class="icon">📝</div>
    <div class="details">
      <h3>${semesterTotal}</h3>
      <p data-translate="Semester Total Score">${t("Semester Total Score")}${currentSemester ? " · " + currentSemester : ""}</p>
    </div>
  </div>
    `;
    if (window.reTranslate) reTranslate();
  } catch (err) {
    logError("Stats error:", err);
    container.innerHTML = `<p style='color:red'>${t("Failed to load stats")}</p>`;
  }
}

function goToPayments() {
  document.querySelector(".amount-red")?.classList.remove("amount-red");
  window.location.href = "payment.html";
}

function closeReminder() {
  document.getElementById("reminderModal").classList.add("hidden");
  clearTimeout(redirectTimer);
}

// ===== Translate Hub Cards =====
document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".hub-card .card-text").forEach(span => {
    // Trim text just in case there are spaces/newlines
    const original = span.textContent.trim();
    // Replace with translated text
    span.textContent = t(original);
  });
});

// ===========================  
// Load Notifications with dynamic border colors
// ===========================  
// ===========================
// Unread Notification Badge
// Tracks the last time the student opened the notifications dropdown
// (localStorage timestamp) — any notification newer than that counts
// as unread. Opening the dropdown marks everything as seen.
// ===========================
const NOTIF_LAST_SEEN_KEY = "notificationsLastSeenAt";

function getNotifLastSeenAt() {
  return Number(localStorage.getItem(NOTIF_LAST_SEEN_KEY) || 0);
}

function setNotifLastSeenAt(timestamp) {
  localStorage.setItem(NOTIF_LAST_SEEN_KEY, String(timestamp));
}

function renderUnreadBadge(count) {
  const bell = document.querySelector(".sd-notif-bell");
  if (!bell) return;

  let badge = bell.querySelector(".unread-badge");

  if (count > 0) {
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "unread-badge";
      bell.appendChild(badge);
    }
    badge.textContent = count > 9 ? "9+" : String(count);
    badge.style.display = "flex";
  } else if (badge) {
    badge.style.display = "none";
  }
}

function toggleNotifications() {
  const list = document.querySelector(".notifications-list");
  const arrow = document.querySelector(".dropdown-arrow");
  if (!list) return;

  const isOpen = list.style.display === "block";
  list.style.display = isOpen ? "none" : "block";
  arrow.classList.toggle("open", !isOpen);

  // Mark everything as seen once the dropdown is opened
  if (!isOpen) {
    setNotifLastSeenAt(Date.now());
    renderUnreadBadge(0);
  }
}

function renderMessage(message) {
  try {
    const parsed = JSON.parse(message);
    const data = { ...parsed.data };

    // Money-bearing notifications (e.g. PAYMENT_RECORDED) carry a raw amount
    // + currency; format it here with the correct symbol rather than
    // trusting the stored string to already have one. Handles old records
    // (amount stored as a comma-formatted string, no currency) by stripping
    // commas and falling back to NGN only when currency truly wasn't saved.
    if (data.amount !== undefined) {
      const rawAmount = typeof data.amount === "string"
        ? data.amount.replace(/,/g, "")
        : data.amount;
      data.amount = formatMoney(rawAmount, data.currency || studentDefaultCurrency);
    }

    // Level-bearing notifications (e.g. CERTIFICATE_LEVEL_ISSUED): translate the level name
    if (typeof data.level === "string") data.level = t(data.level);

    return tmpl(parsed.key, data);
  } catch {
    return message;
  }
}

function getHiddenNotifications() {
  return JSON.parse(
    localStorage.getItem("hiddenNotifications") || "[]"
  );
}

function hideNotification(id) {

  let hidden = getHiddenNotifications();

  if (!hidden.includes(id)) {
    hidden.push(id);
  }

  localStorage.setItem(
    "hiddenNotifications",
    JSON.stringify(hidden)
  );

  loadNotifications(matric);
}

function restoreNotifications() {

  localStorage.removeItem("hiddenNotifications");

  loadNotifications(matric);
}

async function loadNotifications(matric) {

  const list =
    document.querySelector(".notifications-list");

  const latest =
    document.querySelector(".notification-latest");

  const cardsContainer =
    document.getElementById("notificationCards");

  if (!list || !latest) return;

  try {

    const { data, error } = await sb
      .from("notifications")
      .select("message,title,created_at")
      .eq("matric_number", matric)
      .or("deleted.is.null,deleted.eq.false")   // hide notifications the admin deleted
      .order("created_at", { ascending: false })
      .limit(15);

    if (error) throw error;

    const hidden = getHiddenNotifications();

    const visibleNotifications =
      (data || []).filter(
        n => !hidden.includes(n.created_at)
      );

    // Unread badge: anything newer than the last time the dropdown was opened
    const lastSeenAt = getNotifLastSeenAt();
    const unreadCount = visibleNotifications.filter(
      n => new Date(n.created_at).getTime() > lastSeenAt
    ).length;
    renderUnreadBadge(unreadCount);

    if (visibleNotifications.length === 0) {
      // Update sub-text only — preserve the header structure
      const subEl = latest.querySelector(".sd-notif-sub");
      if (subEl) subEl.textContent = t("No notifications available.");
      cardsContainer.innerHTML = `<p style="padding:10px 0;color:var(--text-muted);">${t("No notifications available.")}</p>`;
      return;
    }

    const latestNotif =
      visibleNotifications[0];

    let typeClass = "";
    let borderColor = "";
    let icon = "🔔";

    const title =
      latestNotif.title.toLowerCase();

    if (title.includes("schedule")) {
      borderColor = "#fcbb08";
      icon = "📅";
    }
    else if (title.includes("payment")) {
      borderColor = "#00ff55";
      icon = "💰";
    }
    else if (title.includes("grade")) {
      borderColor = "#0011ff";
      icon = "⭐";
    }
    else {
      const hash =
        Array.from(title)
        .reduce((a,c)=>a+c.charCodeAt(0),0);

      const colors = [
        "#9b59b6",
        "#1abc9c",
        "#e74c3c",
        "#f1c40f",
        "#34495e"
      ];

      borderColor =
        colors[hash % colors.length];
    }

    // Update the existing header elements without replacing the structure
    const bellEl = latest.querySelector(".sd-notif-bell");
    const titleEl = latest.querySelector("h2");
    const subEl = latest.querySelector(".sd-notif-sub");
    if (bellEl) bellEl.innerHTML = `<span style="font-size:1.2rem;">${icon}</span>`;
    if (titleEl) latest.style.borderLeft = `4px solid ${borderColor}`;
    if (subEl) {
      const dateStr = new Date(latestNotif.created_at).toLocaleString();
      const msg = renderMessage(latestNotif.message);
      subEl.innerHTML = `<span style="direction:ltr;unicode-bidi:embed;white-space:nowrap;">${dateStr}</span> — ${msg.substring(0,55)}${msg.length > 55 ? "…" : ""}`;
    }

    cardsContainer.innerHTML =
      visibleNotifications.map(n => {

        let borderColor = "";
        let icon = "🔔";

        const t =
          n.title.toLowerCase();

        if (t.includes("schedule")) {
          borderColor = "#fcbb08";
          icon = "📅";
        }
        else if (t.includes("payment")) {
          borderColor = "#00ff55";
          icon = "💰";
        }
        else if (t.includes("grade")) {
          borderColor = "#0011ff";
          icon = "⭐";
        }
        else {

          const hash =
            Array.from(t)
            .reduce(
              (a,c)=>a+c.charCodeAt(0),
              0
            );

          const colors = [
            "#9b59b6",
            "#1abc9c",
            "#e74c3c",
            "#f1c40f",
            "#34495e"
          ];

          borderColor =
            colors[hash % colors.length];
        }

        const dateStr = new Date(n.created_at).toLocaleString();
        return `
          <div class="notifications-card" style="border-left-color:${borderColor};">
            <span class="notif-icon">${icon}</span>
            <p class="notif-message">${renderMessage(n.message)}</p>
            <span class="time">${dateStr}</span>
            <button
              class="notif-remove"
              onclick="hideNotification('${n.created_at}')"
              title="Hide notification"
            >✕</button>
          </div>
        `;
      }).join("");

  }
  catch (err) {

    console.error(
      "Notifications error:",
      err
    );

    latest.innerHTML = `
      <p style="color:red;">
        ${t("Failed to load")}
      </p>
      <span class="dropdown-arrow">
        ▼
      </span>
    `;

    cardsContainer.innerHTML = `
      <p style="color:red;">
        ${t("Failed to load notifications")}
      </p>
    `;
  }
}

document.addEventListener(
  "input",
  function(e) {

    if (
      e.target.id !==
      "notificationSearch"
    ) return;

    const term =
      e.target.value.toLowerCase();

    document
      .querySelectorAll(
        "#notificationCards .notifications-card"
      )
      .forEach(card => {

        card.style.display =
          card.innerText
            .toLowerCase()
            .includes(term)
            ? "flex"
            : "none";

      });

  }
);

// ===========================
// Logout
// ===========================
const logoutBtn = document.getElementById("logoutBtn");
if (logoutBtn) {
  logoutBtn.addEventListener("click", async () => {
  const token = sessionStorage.getItem("studentSessionToken");
  if (token) {
    try { await sb.rpc("revoke_student_session", { p_token: token }); }
    catch (e) { console.warn("Session revocation request failed:", e); }
  }
  sessionStorage.clear();
  localStorage.removeItem("rememberedEmail");
  localStorage.removeItem("studentSession");
  localStorage.removeItem("inactiveNoticeMatric");
  localStorage.removeItem("inactiveNoticeStatus");
  window.location.href = "login.html";
});
}

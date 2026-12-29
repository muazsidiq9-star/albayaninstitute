// ===========================
// Admin Guard (FIXED)
// ===========================
const db = window.supabaseClient;

// ===========================
// Extract the bucket-relative path from a Supabase public URL
// (payments only stores receipt_url, no separate path column,
// so deletions need to parse it back out)
// ===========================
function extractStoragePath(publicUrl) {
  if (!publicUrl) return null;
  const marker = "/object/public/";
  const idx = publicUrl.indexOf(marker);
  if (idx === -1) return null;
  const afterMarker = publicUrl.slice(idx + marker.length);
  const parts = afterMarker.split("/");
  parts.shift(); // drop the bucket name, keep the rest of the path
  return parts.length ? decodeURIComponent(parts.join("/")) : null;
}


// ===========================
// Image Compression Helper
// Resizes + compresses in-browser before upload so Supabase
// Cached Egress stays low. maxWidth/maxHeight/quality/maxSizeKB
// are tunable per use (passport photo vs. receipt scan).
// ===========================
async function compressImageFile(file, {
  maxWidth = 500,
  maxHeight = 500,
  quality = 0.75,
  maxSizeKB = 150
} = {}) {
  const img = await new Promise((resolve, reject) => {
    const image = new Image();
    const reader = new FileReader();
    reader.onload = (e) => {
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

  let { width, height } = img;
  if (width > maxWidth || height > maxHeight) {
    const ratio = Math.min(maxWidth / width, maxHeight / height);
    width = Math.round(width * ratio);
    height = Math.round(height * ratio);
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").drawImage(img, 0, 0, width, height);

  let q = quality;
  let blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", q));

  while (blob && blob.size / 1024 > maxSizeKB && q > 0.3) {
    q -= 0.1;
    blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", q));
  }

  return new File(
    [blob],
    file.name.replace(/\.\w+$/, ".jpg"),
    { type: "image/jpeg" }
  );
}

/* -------------------------------------------------------
   LEVEL MAP — normalises any DB variant → select option
------------------------------------------------------- */
const LEVEL_MAP = {
  // English (matched case-insensitively)
  'preliminary'  : 'Preliminary',
  'beginner'     : 'Beginner',
  'intermediate' : 'Intermediate',
  'advanced'     : 'Advanced',

  "Preliminary": "التمهيدي",
"Beginner": "المبتدئ",
"Intermediate": "المتوسط",
"Advanced": "المتقدم",
"Choose Level": "اختر المستوى",

  // Arabic variants — add more here as you find them in Supabase
  'تمهيدي'       : 'Preliminary',
  'مبتدئ'        : 'Beginner',
  'مبتدئء'       : 'Beginner',
  'مبتديء'       : 'Beginner',
  'متوسط'        : 'Intermediate',
  'متقدم'        : 'Advanced',


};

/**
 * Sets a level <select> using the map so Arabic/variant
 * values from Supabase still match the English option text.
 */
function setLevel(selectId, rawValue) {
  if (!rawValue) return;
  const trimmed = rawValue.trim();
  // try lowercase (English variants), then exact (Arabic)
  const resolved = LEVEL_MAP[trimmed.toLowerCase()] || LEVEL_MAP[trimmed];
  console.log(`setLevel [${selectId}] raw: "${rawValue}" → resolved: "${resolved}"`);
  if (!resolved) return;

  const select = document.getElementById(selectId);
  if (!select) return;

  for (const opt of select.options) {
    // match by value OR visible text (handles options without explicit value attr)
    if (
      opt.value.toLowerCase() === resolved.toLowerCase() ||
      opt.textContent.trim().toLowerCase() === resolved.toLowerCase()
    ) {
      opt.selected = true;
      break;
    }
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  try {
    const { data: { session }, error: sessionError } = await db.auth.getSession();

    if (sessionError || !session || !session.user) {
      console.warn("Not authorized");
      window.location.href = "login.html";
      return;
    }

    const user = session.user;

    const SESSION_TIMEOUT = 1000 * 60 * 60 * 6;
    const loginTime = localStorage.getItem("loginTime");

    if (!loginTime) {
      localStorage.setItem("loginTime", Date.now());
    } else {
      const now = Date.now();
      if (now - Number(loginTime) > SESSION_TIMEOUT) {
        await db.auth.signOut();
        sessionStorage.clear();
        localStorage.removeItem("loginTime");
        window.location.href = "login.html";
        return;
      }
    }

    const { data: profile, error: roleError } = await db
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();

    const role = profile?.role;

    if (roleError || !role) {
      alert(t("No role assigned"));
      console.warn("No role found");
      window.location.href = "login.html";
      return;
    }

    localStorage.setItem("loginTime", Date.now());

    sessionStorage.setItem("role", role);
    window.currentRole = role;
    window.currentUserId = user.id;

    console.log("Logged in as:", role);

    applyRolePermissions(role);
    applyActionRestrictions(role);
    applyStudentsReadOnly(role);
    restrictPasswordSections();

    // Init tab system + admin profile
    if (typeof window.initDashTabs === "function") window.initDashTabs();
    loadAdminProfile();

    setDashboardGreeting();

    await loadStats(role);
    await loadTeachers();

    if (role === "registrar") {
      loadStudents();
      loadPayments();
      loadFees();
      loadCoursesAdmin();
      loadRegistrationLockStatus();
      loadDeletedStudents();
    }

    if (role === "bursar") {
      loadStudents();
      loadPayments();
      loadFees();
    }
    
    if (role === "h_o_d") {
      loadStudents();
      loadGrades();
      loadSchedule();
      loadAssessments();
      loadCoursesAdmin();
      loadRegistrationLockStatus();
      loadDeletedStudents();
    }

    if (["mudeer", "assistant_mudeer"].includes(role)) {
      loadStudents();
      loadPayments();
      loadGrades();
      loadSchedule();
      loadAssessments();
      loadCoursesAdmin();
      loadRegistrationLockStatus();
      loadFees();
      loadDeletedStudents();
    }

    populateStudentSelects();
    loadStudentDropdown();
    loadPasswordStudentDropdown();
    updateUnreadCounter();

    enableTableFiltering("students-table", {
      searchInputId: "searchStudents",
      filters: [
        { selectId: "studentsLevelFilter", dataKey: "level" },
        { selectId: "studentsBatchFilter", dataKey: "batch" },
        {
          selectId: "studentStatsFilter",
          dataKey: "status",
          match: (row, value) => {
            if (!value) return true;
            const deleted = row.dataset.deleted === "true";
            if (value === "all") return true;
            if (value === "current") return !deleted;
            return !deleted && String(row.dataset.status || "").toLowerCase() === value;
          }
        }
      ]
    });
    enableTableFiltering("payments-table", {
      searchInputId: "searchPayments",
      filters: [
        { selectId: "paymentsLevelFilter", dataKey: "level" },
        { selectId: "paymentsBatchFilter", dataKey: "batch" },
        { selectId: "paymentsMonthFilter", dataKey: "month" }
      ]
    });
    enableTableFiltering("grades-table", {
      searchInputId: "searchGrades",
      filters: [
        { selectId: "gradesLevelFilter", dataKey: "level" },
        { selectId: "gradesBatchFilter", dataKey: "batch" },
        { selectId: "gradesSemesterFilter", dataKey: "semester" }
      ]
    });
    enableTableFiltering("schedule-table", {
      searchInputId: "searchSchedule",
      filters: [
        { selectId: "scheduleLevelFilter", dataKey: "level" },
        { selectId: "scheduleBatchFilter", dataKey: "batch" }
      ]
    });
    enableTableFiltering("assessments-table", {
      searchInputId: "searchAssessments",
      filters: [
        { selectId: "assessmentsLevelFilter", dataKey: "level" },
        { selectId: "assessmentsBatchFilter", dataKey: "batch" },
        { selectId: "assessmentsSemesterFilter", dataKey: "semester" }
      ]
    });

    enableTableSorting("students-table");
    enableTableSorting("payments-table");
    enableTableSorting("grades-table");
    enableTableSorting("schedule-table");
    enableTableSorting("assessments-table");

    enableGradeAutoTotal();
    guardStudentsAccess();

  } catch (err) {
    console.error("Dashboard init error:", err);
  }
});

/* -------------------------------------------------------
   UTILITIES
------------------------------------------------------- */
/* -------------------------------------------------------
   MONTH + YEAR HELPERS
   Months are stored as "October 2026" (month name + year) so the same
   month in a different year never collides with the unique
   (matric_number, month) keys on payments / student_fee_status.
   Each month <select> (January–December) is paired with a year <select>;
   the two are combined only when reading/saving.
------------------------------------------------------- */
const MONTH_NAMES = ["January","February","March","April","May","June",
                     "July","August","September","October","November","December"];
const MONTH_YEAR_START = 2026;   // first year the system was used — change if needed

// (Re)builds a year <select>: MONTH_YEAR_START … next year, with `selectedYear`
// (default: the current year) selected. A year outside that range is added.
function fillYearSelect(selectId, selectedYear) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  const current = new Date().getFullYear();
  const want = Number(selectedYear) || current;
  const lo = Math.min(MONTH_YEAR_START, want);
  const hi = Math.max(current + 1, want);
  sel.innerHTML = "";
  for (let y = lo; y <= hi; y++) sel.add(new Option(y, y));
  sel.value = String(want);
}

// "October" + "2026" -> "October 2026" ("" if either is missing)
function getMonthYear(monthId, yearId) {
  const m = document.getElementById(monthId)?.value;
  const y = document.getElementById(yearId)?.value;
  return (m && y) ? `${m} ${y}` : "";
}

// "October 2026" -> month select = October, year select = 2026.
// A legacy value with no year ("October") only sets the month.
function setMonthYear(monthId, yearId, value) {
  const str = String(value || "").trim();
  const match = str.match(/^(.*?)\s+(\d{4})$/);
  const monthEl = document.getElementById(monthId);
  if (monthEl) monthEl.value = match ? match[1] : str;
  fillYearSelect(yearId, match ? match[2] : null);
}

// Chronological sort key for "October 2026" (values without a year sort first)
function monthSortKey(v) {
  const str = String(v || "").trim();
  const match = str.match(/^(.*?)\s+(\d{4})$/);
  const idx = MONTH_NAMES.indexOf(match ? match[1] : str);
  return (match ? Number(match[2]) : 0) * 12 + (idx === -1 ? 0 : idx);
}

// Rebuilds a "filter by month" dropdown from the months that actually exist
// in the data (newest first), keeping the current selection if still present.
function populateMonthFilter(selectId, months) {
  const sel = document.getElementById(selectId);
  if (!sel) return;

  const unique = [...new Set((months || []).filter(Boolean))]
    .sort((a, b) => monthSortKey(b) - monthSortKey(a));

  const key = unique.join("|");
  if (sel.dataset.monthOptionsKey === key) return;   // nothing changed — don't touch the open dropdown
  sel.dataset.monthOptionsKey = key;

  const current = sel.value;
  sel.innerHTML = `<option value="" data-translate="All Months">${t("All Months")}</option>` +
    unique.map(m => {
      const match = String(m).match(/^(.*?)\s+(\d{4})$/);
      const label = match ? `${t(match[1])} ${match[2]}` : t(m);
      return `<option value="${m}">${label}</option>`;
    }).join("");
  if (unique.includes(current)) sel.value = current;
}

document.addEventListener("DOMContentLoaded", () => {
  ["paymentYear", "feeYear", "bulkFeeYear"].forEach(id => fillYearSelect(id));
});

function showToast(msg) {
  const toast = document.getElementById("admin-toast");
  if (!toast) return;
  toast.textContent = msg;
  toast.classList.add("show");
  setTimeout(() => toast.classList.remove("show"), 3000);
}

function formatRole(role) {
  if (!role) return t("User");
  return role
    .replace("_", " ")
    .replace(/\b\w/g, l => l.toUpperCase());
}

function setDashboardGreeting() {
  const role = sessionStorage.getItem("role");
  const name = sessionStorage.getItem("full_name");

  const greetingEl = document.getElementById("dashboardGreeting");
  if (!greetingEl) return;

  const formattedRole = formatRole(role);
  const translatedRole = t(formattedRole);
  const welcome = t("Welcome");

  greetingEl.innerText = name
    ? `${welcome}, ${translatedRole} – ${name} 👋`
    : `${welcome}, ${translatedRole} 👋`;
}

/* -------------------------------------------------------
   UNREAD COUNTER
------------------------------------------------------- */
async function updateUnreadCounter() {
  const { count, error } = await db
    .from("contact_messages")
    .select("id", { count: "exact", head: true })
    .eq("is_read", false)
    .eq("deleted", false);

  if (error) return console.error(error);

  const counter = document.getElementById("unreadCounter");
  if (counter) counter.textContent = count || 0;
}

// Clears every field of the Add/Edit Student window (it has no <form>, so the
// generic reset never touched it and edited values leaked into the next "Add").
function resetStudentModalFields() {
  const modal = document.getElementById("studentModal");
  if (!modal) return;
  modal.querySelectorAll("input, textarea").forEach(el => {
    if (el.type === "checkbox" || el.type === "radio") el.checked = false;
    else el.value = "";
  });
  modal.querySelectorAll("select").forEach(sel => { sel.selectedIndex = 0; });
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;

  const form = modal.querySelector("form");
  if (form) form.reset();

  modal.querySelectorAll("input, select, textarea").forEach(el => {
    el.disabled = false;
  });

  const editMap = {
    studentModal: "editingStudentId",
    paymentModal: "editingPaymentId",
    gradeModal: "editingGradeId",
    scheduleModal: "editingScheduleId",
    assessmentModal: "editingAssessmentId",
    attendanceSessionModal: "editingAttendanceSessionId"
  };

  const key = editMap[id];
  if (key) window[key] = null;

  // A fresh "Add Student" must not show the previous student's values
  if (id === "studentModal") resetStudentModalFields();

  // Add Payment starts on the current year (the edit flow sets it from the record)
  if (id === "paymentModal") fillYearSelect("paymentYear");

  // Course dropdowns need live data from `courses` every time these
  // modals open fresh (the edit* functions already load it for the
  // edit case, but a brand-new "Add ..." click skips those).
  if (id === "assessmentModal" && !window.editingAssessmentId) {
    loadCoursesForAssessmentForm();
  }
  if (id === "gradeModal" && !window.editingGradeId) {
    loadCoursesForGradeForm();
  }
  if (id === "scheduleModal" && !window.editingScheduleId) {
    loadCoursesForScheduleForm();
    loadTeachersForScheduleForm();
  }

  // Reset the "create" version of the attendance modal each time it's freshly opened
  if (id === "attendanceSessionModal" && !window.editingAttendanceSessionId) {
    const linkBox = document.getElementById("attendanceLinkBox");
    if (linkBox) linkBox.style.display = "none";
    const titleEl = document.getElementById("attendanceModalTitle");
    if (titleEl) titleEl.textContent = t("Create Attendance Session");
  }

  modal.classList.add("show");
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;

  modal.classList.remove("show");

  // Clear stale certificate student context when certificate modal closes
  if (id === "certificateModal") window.certStudentData = null;
  if (id === "studentModal") resetStudentModalFields();

  const form = modal.querySelector("form");
  if (form) form.reset();

  modal.querySelectorAll("input, select, textarea").forEach(el => {
    el.disabled = false;
  });

  const editMap = {
    studentModal: "editingStudentId",
    paymentModal: "editingPaymentId",
    gradeModal: "editingGradeId",
    scheduleModal: "editingScheduleId",
    assessmentModal: "editingAssessmentId",
    attendanceSessionModal: "editingAttendanceSessionId"
  };

  const key = editMap[id];
  if (key) window[key] = null;
}

function togglePassword(id) {
  const input = document.getElementById(id);
  if (!input) return;
  input.type = input.type === "password" ? "text" : "password";
}

function setLoading(btn, loading = true) {
  if (!btn) return;
  btn.disabled = loading;
  btn.dataset.text ||= btn.textContent;
  btn.textContent = loading ? t("Please wait...") : btn.dataset.text;
}

let studentsCache = [];

async function loadStudentsCache() {
  if (studentsCache.length > 0) return studentsCache;

  const { data, error } = await db
    .from("students")
    .select("matric_number, fullname, level_arabic, batch")
    .eq("deleted", false);

  if (error) {
    console.error("Failed to load students cache:", error);
    return [];
  }
  studentsCache = data || [];
  return studentsCache;
}

function applyRolePermissions(role) {
  const permissions = {
    registrar: ["students", "payments", "student_fee_status", "courses", "course_registrations"],
    bursar: ["students", "payments", "student_fee_status"],
    h_o_d: ["students", "courses", "course_registrations", "grades", "schedule", "assessments"],
    mudeer: ["students", "payments", "student_fee_status", "courses", "course_registrations", "grades", "schedule", "assessments"],
    assistant_mudeer: ["students", "payments", "student_fee_status", "courses", "course_registrations", "grades", "schedule", "assessments"]
  };

  const allowed = permissions[role] || [];

  const sections = {
    students: document.querySelector("#students-table")?.closest("section"),
    payments: document.querySelector("#payments-table")?.closest("section"),
    grades: document.querySelector("#grades-table")?.closest("section"),
    schedule: document.querySelector("#schedule-table")?.closest("section"),
    assessments: document.querySelector("#assessments-table")?.closest("section"),
    courses: document.querySelector("#adminCoursesList")?.closest("section"),
    student_fee_status: document.querySelector("#feeTable")?.closest("section")
  };

  Object.entries(sections).forEach(([key, el]) => {
    if (!el) return;
    el.style.display = allowed.includes(key) ? "block" : "none";
  });
}

// Roles that may VIEW the Students tab but not change anything in it.
// (Hides Add / Promote / Approve / Email / Edit / Delete / Certificate.)
// The database policies still block writes for these roles either way.
const STUDENTS_READ_ONLY_ROLES = ["bursar"];

function applyStudentsReadOnly(role) {
  document.getElementById("tab-students")
    ?.classList.toggle("students-readonly", STUDENTS_READ_ONLY_ROLES.includes(role));
}

function applyActionRestrictions(role) {
  const roleUI = {
    mudeer: ["all"],
    assistant_mudeer: ["all"],
    h_o_d: ["students", "courses", "course_registrations", "grades", "schedule", "assessments"],
    registrar: ["students", "payments", "student_fee_status", "courses", "course_registrations"],
    bursar: ["students", "payments", "student_fee_status"]
  };

  window.canDo = (section) => {
    return (
      roleUI[role]?.includes("all") ||
      roleUI[role]?.includes(section)
    );
  };
}

function guardStudentsAccess() {
  if (typeof window.canDo !== "function") {
    console.warn("canDo not ready yet");
    return;
  }
  if (!window.canDo("students")) {
    alert(t("Manage Your Office"));
    return;
  }
}

function guardPaymentAccess() {
  if (typeof window.canDo !== "function") {
    console.warn("canDo not ready yet");
    return;
  }
  if (!window.canDo("payments")) {
    alert(t("Manage Your Office"));
    return;
  }
}

function restrictPasswordSections() {
  const role = window.currentRole;
  const allowedRoles = ["mudeer", "assistant_mudeer"];
  if (!allowedRoles.includes(role)) {
    document.querySelectorAll(".password-card").forEach(el => {
      el.style.display = "none";
    });
  }
}

/* -------------------------------------------------------
   NOTIFICATIONS
------------------------------------------------------- */
// ref = { table, id } of the record this notification is about (payment, grade,
// schedule, certificate). The database uses it to delete / hide / restore the
// notification automatically when that record is deleted / soft-deleted / restored.
async function sendNotification(matric, title, message, type, ref) {
  const row = {
    matric_number: matric,
    title: title,
    message: message,
    // type is optional: when a caller doesn't pass one, work it out from the message
    type: type || inferNotificationType(title, message),
    created_at: new Date()
  };
  if (ref && ref.table && ref.id != null) {
    row.ref_table = ref.table;
    row.ref_id = String(ref.id);
  }

  let { error } = await db.from("notifications").insert([row]);

  if (error && row.ref_table) {
    // ref_table / ref_id columns not created in this project yet: send it without them
    console.warn("Notification insert with ref failed, retrying without it:", error.message);
    delete row.ref_table;
    delete row.ref_id;
    ({ error } = await db.from("notifications").insert([row]));
  }
  if (error) console.error("sendNotification error:", error);
}

// Same notification to many students in one go (chunks of 200). Returns how many were sent.
async function sendNotificationToMany(matrics, title, message, type, ref) {
  const list = [...new Set((matrics || []).filter(Boolean))];
  if (!list.length) return 0;

  const created_at = new Date().toISOString();
  const resolvedType = type || inferNotificationType(title, message);
  let withRef = !!(ref && ref.table && ref.id != null);
  let sent = 0;

  for (let i = 0; i < list.length; i += 200) {
    const build = useRef => list.slice(i, i + 200).map(m => {
      const row = { matric_number: m, title, message, type: resolvedType, created_at };
      if (useRef) { row.ref_table = ref.table; row.ref_id = String(ref.id); }
      return row;
    });

    let rows = build(withRef);
    let { error } = await db.from("notifications").insert(rows);

    if (error && withRef) {
      // ref_table / ref_id columns not created in this project yet: send without them
      console.warn("Bulk notification insert with ref failed, retrying without it:", error.message);
      withRef = false;
      rows = build(false);
      ({ error } = await db.from("notifications").insert(rows));
    }
    if (error) { console.error("sendNotificationToMany error:", error); continue; }
    sent += rows.length;
  }
  return sent;
}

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

  setTimeout(() => {
    banner.style.opacity = "0";
    setTimeout(() => banner.remove(), 700);
  }, 5000);

  sessionStorage.removeItem("welcomeMessage");
});

/* -------------------------------------------------------
   STATS
------------------------------------------------------- */
/* -------------------------------------------------------
   STATS VISIBILITY TOGGLE
   Same idea as a bank app's balance eye icon: mask the figures
   with dots until the admin taps to reveal, so numbers aren't
   readable by anyone glancing at the screen. Preference is
   remembered across reloads via localStorage.
------------------------------------------------------- */
const STATS_HIDDEN_KEY = "adminStatsHidden";

function applyStatsVisibility() {
  const hidden = localStorage.getItem(STATS_HIDDEN_KEY) === "true";

  ["totalStudents", "totalPayments", "totalAmountPaid"].forEach(id => {
    const el = document.getElementById(id);
    if (!el || el.dataset.value === undefined) return;
    el.textContent = hidden ? "••••" : el.dataset.value;
  });

  const icon = document.getElementById("statsToggleIcon");
  if (icon) {
    icon.classList.toggle("fa-eye", !hidden);
    icon.classList.toggle("fa-eye-slash", hidden);
  }
}

function toggleStatsVisibility() {
  const hidden = localStorage.getItem(STATS_HIDDEN_KEY) === "true";
  localStorage.setItem(STATS_HIDDEN_KEY, (!hidden).toString());
  applyStatsVisibility();
}

/* -------------------------------------------------------
   PAYMENT STATS BY MONTH
   The Payments card (amount + number of payments) follows the month picked
   inside it. It opens on the CURRENT month; "All Months" = every month.
   Payments are fetched once per loadStats(); changing the month only
   re-adds the cached rows, so it is instant and costs no extra requests.
------------------------------------------------------- */
// true  = only payments marked "paid" count (money actually received)
// false = pending payments count too (how the cards worked before)
const STATS_PAID_ONLY = true;

let statsPayments = [];                                   // [{ amount, currency, month, status }]
let statsRates = { NGN: 1, USD: 1600, EUR: 1750, GBP: 2000 };

function currentMonthLabel() {
  const d = new Date();
  return `${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;   // e.g. "October 2026"
}

function renderPaymentStats() {
  const pEl = document.getElementById("totalPayments");
  const aEl = document.getElementById("totalAmountPaid");
  if (!pEl || !aEl) return;

  const sel = document.getElementById("statsMonthFilter");
  const label = document.getElementById("statsMonthLabel");
  if (label && sel && sel.selectedIndex >= 0) label.textContent = sel.options[sel.selectedIndex].text;

  const month = sel?.value || "";
  const rows = statsPayments.filter(p =>
    (!STATS_PAID_ONLY || p.status === "paid") && (!month || p.month === month)
  );

  const totalNGN = rows.reduce((sum, p) => {
    const rate = statsRates[p.currency || "NGN"] || 1;
    return sum + (Number(p.amount || 0) * rate);
  }, 0);

  pEl.dataset.value = rows.length;
  pEl.textContent = pEl.dataset.value;
  aEl.dataset.value = "₦" + Math.round(totalNGN).toLocaleString();
  aEl.textContent = aEl.dataset.value;
  applyStatsVisibility();
}

function renderStudentStats(rows) {
  const select = document.getElementById("studentStatsFilter");
  const countEl = document.getElementById("totalStudents");
  if (!countEl) return;

  const all = rows || [];
  const current = all.filter(s => !s.deleted);
  const active = current.filter(s => String(s.status || "active").toLowerCase() === "active");
  const inactive = current.filter(s => String(s.status || "").toLowerCase() === "inactive");
  const counts = { all: all.length, current: current.length, active: active.length, inactive: inactive.length };
  const selected = select?.value || "current";
  countEl.dataset.value = counts[selected] ?? counts.current;
  countEl.textContent = countEl.dataset.value;
  applyStatsVisibility();
}

async function loadStats() {
  // NOTE: no `role` argument on purpose. Four callers (add student, add /
  // edit payment, confirm payment, permanent delete) call loadStats() with
  // nothing, and the old version treated a missing role as "restricted" and
  // wrote a dash into the payment stats. Permission now comes from the same
  // tab list that shows/hides the tab buttons, so it can't depend on the caller.
  try {
    const can = tabId => typeof window.isTabAllowed === "function" && window.isTabAllowed(tabId);
    const canViewStudents = can("tab-students");
    const canViewPayments = can("tab-payments");

    if (canViewStudents) {
      const { data: studentRows, error: sErr } = await db
        .from("students")
        .select("status, deleted");

      if (!sErr) renderStudentStats(studentRows || []);
    }

    const monthSel = document.getElementById("statsMonthFilter");

    if (canViewPayments) {
      try {
        const ratesRes = await fetch("https://api.exchangerate-api.com/v4/latest/NGN");
        if (ratesRes.ok) {
          const ratesData = await ratesRes.json();
          const live = { NGN: 1 };
          for (const [currency, rate] of Object.entries(ratesData.rates)) {
            live[currency] = 1 / rate;
          }
          statsRates = live;
        }
      } catch (rateErr) {
        console.warn("Could not fetch live rates, using fallback:", rateErr);
      }

      const { data: payments, error: pErr } = await db
        .from("payments")
        .select("amount, currency, month, status")
        .eq("deleted", false);

      if (!pErr && payments) {
        statsPayments = payments;

        if (monthSel) {
          // the current month is always listed, even before its first payment
          populateMonthFilter("statsMonthFilter", [...payments.map(p => p.month), currentMonthLabel()]);

          if (!monthSel.dataset.ready) {          // first load: open on the current month, wire the dropdown
            monthSel.dataset.ready = "1";
            monthSel.value = currentMonthLabel();
            monthSel.addEventListener("change", renderPaymentStats);
          }
        }
        renderPaymentStats();
      }
    }

    const studentStatsFilter = document.getElementById("studentStatsFilter");
    if (studentStatsFilter && !studentStatsFilter.dataset.ready) {
      studentStatsFilter.dataset.ready = "1";
      studentStatsFilter.addEventListener("change", () => {
        renderStudentStats(window.studentsAllRowCache || []);
        document.getElementById("students-table")?._applyRowFilters?.();
      });
    }

    applyStatsVisibility();

  } catch (e) {
    console.error("Stats error:", e);
  }
}

/* -------------------------------------------------------
   STUDENTS
------------------------------------------------------- */

/* -------------------------------------------------------
   LEADS TAB (Mudeer / Assistant Mudeer) — table admission_leads
------------------------------------------------------- */
let allLeadsData = [];
let editingLeadId = null;
let leadsListenersReady = false;

async function loadLeadsTab() {
  // The tab is hidden for other roles; the database policy is the real lock
  if (window.isTabAllowed && !window.isTabAllowed("tab-leads")) return;

  const tbody = document.querySelector("#leads-table tbody");
  if (!tbody) return;

  if (!leadsListenersReady) {
    document.getElementById("searchLeads")?.addEventListener("keyup", filterLeadsTable);
    document.getElementById("filterLeadStatus")?.addEventListener("change", filterLeadsTable);
    leadsListenersReady = true;
  }

  try {
    const { data, error } = await db
      .from("admission_leads")
      .select("id, full_name, phone, email, country, occupation, inquiring_for, age, source, status, notes, created_at")
      .order("created_at", { ascending: false });

    if (error) throw error;

    allLeadsData = data || [];
    filterLeadsTable();
    updateLeadsSummary(allLeadsData);
  } catch (e) {
    console.error("Load leads error:", e);
    tbody.innerHTML = `<tr><td colspan="13" class="empty-row" style="color:red;">${t("Failed to load leads")}</td></tr>`;
  }
}

function updateLeadsSummary(data) {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set("leadsTotal", data.length);
  set("leadsFollowUp", data.filter(l => ["new", "contacted", "follow_up"].includes(l.status)).length);
  set("leadsEnrolled", data.filter(l => l.status === "enrolled").length);
}

function getLeadStatusBadgeClass(status) {
  const map = {
    new: "badge-info", contacted: "badge-warning", follow_up: "badge-warning",
    interested: "badge-success", enrolled: "badge-success", not_interested: "badge-danger"
  };
  return map[status] || "badge-default";
}

function formatLeadStatus(status) {
  const map = {
    new: t("New"), contacted: t("Contacted"), follow_up: t("Follow-up"),
    interested: t("Interested"), enrolled: t("Enrolled"), not_interested: t("Not Interested")
  };
  return map[status] || status || "";
}

function formatLeadSource(source) {
  const map = { whatsapp: t("WhatsApp"), website: t("Website"), referral: t("Referral"), other: t("Other") };
  return map[source] || source || "";
}

function formatInquiringFor(value) {
  const map = { myself: "Myself", child: "My child", someone_else: "Someone else" };
  return map[value] ? t(map[value]) : "";
}

function renderLeadsTable(data) {
  const tbody = document.querySelector("#leads-table tbody");
  if (!tbody) return;

  if (!data.length) {
    tbody.innerHTML = `<tr><td colspan="13" class="empty-row">${t("No leads yet")}</td></tr>`;
    return;
  }

  tbody.innerHTML = data.map(lead => {
    const notes = lead.notes || "";
    const preview = notes.length > 120 ? notes.slice(0, 120) + "…" : notes;
    const phone = (lead.phone || "").trim();
    const digits = phone.replace(/[\s-]/g, "");
    const phoneHtml = !phone ? "—" : /^\+\d{7,15}$/.test(digits)
      ? `<a href="https://wa.me/${escHtml(digits.slice(1))}" target="_blank" rel="noopener">${escHtml(phone)}</a>`
      : escHtml(phone);

    return `
      <tr>
        <td>${escHtml(lead.full_name) || "—"}</td>
        <td>${phoneHtml}</td>
        <td>${escHtml(lead.email) || "—"}</td>
        <td>${escHtml(lead.country) || "—"}</td>
        <td>${escHtml(lead.occupation) || "—"}</td>
        <td>${escHtml(formatInquiringFor(lead.inquiring_for)) || "—"}</td>
        <td>${lead.age ?? "—"}</td>
        <td>${escHtml(formatLeadSource(lead.source))}</td>
        <td><span class="badge ${getLeadStatusBadgeClass(lead.status)}">${escHtml(formatLeadStatus(lead.status))}</span></td>
        <td title="${escHtml(notes)}">${escHtml(preview) || "—"}</td>
        <td>${lead.created_at ? escHtml(new Date(lead.created_at).toLocaleDateString()) : "—"}</td>
        <td><button class="btn btn-edit" onclick="openEditLeadModal('${lead.id}')"><i class="fa-solid fa-pen"></i></button></td>
        <td><button class="btn btn-delete" onclick="deleteLead('${lead.id}')"><i class="fa-solid fa-trash"></i></button></td>
      </tr>`;
  }).join("");
}

function filterLeadsTable() {
  const search = (document.getElementById("searchLeads")?.value || "").toLowerCase();
  const statusFilter = document.getElementById("filterLeadStatus")?.value || "";

  const filtered = allLeadsData.filter(lead => {
    const matchesSearch = !search ||
      (lead.full_name || "").toLowerCase().includes(search) ||
      (lead.phone || "").toLowerCase().includes(search) ||
      (lead.email || "").toLowerCase().includes(search) ||
      (lead.country || "").toLowerCase().includes(search) ||
      (lead.occupation || "").toLowerCase().includes(search);
    return matchesSearch && (!statusFilter || lead.status === statusFilter);
  });

  renderLeadsTable(filtered);
}

function openAddLeadModal() {
  editingLeadId = null;
  document.getElementById("leadModalTitle").textContent = t("Add Lead");
  ["leadName", "leadPhone", "leadEmail", "leadOccupation", "leadAge", "leadNotes"]
    .forEach(id => { document.getElementById(id).value = ""; });
  document.getElementById("leadCountry").value = "";
  document.getElementById("leadInquiringFor").value = "";
  document.getElementById("leadSource").value = "whatsapp";
  document.getElementById("leadStatus").value = "new";
  document.getElementById("leadModal").classList.add("show");
}

function openEditLeadModal(leadId) {
  const lead = allLeadsData.find(l => l.id === leadId);
  if (!lead) return;

  editingLeadId = leadId;
  document.getElementById("leadModalTitle").textContent = t("Edit Lead");
  document.getElementById("leadName").value = lead.full_name || "";
  document.getElementById("leadPhone").value = lead.phone || "";
  document.getElementById("leadEmail").value = lead.email || "";

  // Website leads can come from any country — keep it selectable even if it isn't in this list
  const countryEl = document.getElementById("leadCountry");
  if (lead.country && ![...countryEl.options].some(o => o.value === lead.country)) {
    countryEl.add(new Option(lead.country, lead.country));
  }
  countryEl.value = lead.country || "";

  document.getElementById("leadOccupation").value = lead.occupation || "";
  document.getElementById("leadInquiringFor").value = lead.inquiring_for || "";
  document.getElementById("leadAge").value = lead.age ?? "";
  document.getElementById("leadSource").value = lead.source || "whatsapp";
  document.getElementById("leadStatus").value = lead.status || "new";
  document.getElementById("leadNotes").value = lead.notes || "";
  document.getElementById("leadModal").classList.add("show");
}

async function saveLead() {
  const btn = document.getElementById("saveLeadBtn");
  if (btn) btn.disabled = true;

  try {
    const val = id => document.getElementById(id)?.value.trim();
    const full_name = val("leadName");
    const phone = val("leadPhone");
    const ageRaw = val("leadAge");
    const age = ageRaw ? parseInt(ageRaw, 10) : null;

    if (!full_name || !phone) {
      alert(t("Full name and phone are required"));
      return;
    }
    if (age !== null && (!Number.isFinite(age) || age < 3 || age > 100)) {
      alert(t("Age must be between 3 and 100"));
      return;
    }

    const payload = {
      full_name,
      phone,
      email: val("leadEmail") || null,
      country: val("leadCountry") || null,
      occupation: val("leadOccupation") || null,
      inquiring_for: document.getElementById("leadInquiringFor")?.value || null,
      age,
      source: document.getElementById("leadSource")?.value,
      status: document.getElementById("leadStatus")?.value,
      notes: val("leadNotes") || null
    };

    let error;
    if (editingLeadId) {
      ({ error } = await db.from("admission_leads").update(payload).eq("id", editingLeadId));
    } else {
      const { data: { user } } = await db.auth.getUser();
      ({ error } = await db.from("admission_leads").insert([{ ...payload, created_by: user?.id || null }]));
    }
    if (error) throw error;

    showToast(editingLeadId ? t("Lead updated") : t("Lead added"));
    document.getElementById("leadModal").classList.remove("show");
    editingLeadId = null;
    await loadLeadsTab();
  } catch (e) {
    console.error("Save lead error:", e);
    alert(t("Failed to save lead. See console."));
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function deleteLead(leadId) {
  if (!confirm(t("Delete this lead? This cannot be undone."))) return;

  try {
    const { error } = await db.from("admission_leads").delete().eq("id", leadId);
    if (error) throw error;
    showToast(t("Lead deleted"));
    await loadLeadsTab();
  } catch (e) {
    console.error("Delete lead error:", e);
    alert(t("Failed to delete lead."));
  }
}

/* ---- STUDENT DETAILS START ---- */
// Escapes text before it goes into innerHTML (registration data is typed by the public)
function escHtml(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Safe value for a '...' string inside an inline onclick="" attribute
function jsAttrArg(v) {
  const js = String(v ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, " ")
    .replace(/</g, "\\x3C");
  return escHtml(js);
}

function sendSingleEmailById(id) {
  const s = (window.studentsRowCache || []).find(x => String(x.id) === String(id));
  if (s) sendSingleEmail(s);
}

// Default placeholders stored by the database mean "not provided"
function sdVal(v) {
  if (v === null || v === undefined) return "";
  const s = String(v).trim();
  return (s === "" || s === "Optional" || s === "Required") ? "" : s;
}

function openStudentDetails(id) {
  const s = (window.studentsAllRowCache || window.studentsRowCache || []).find(x => String(x.id) === String(id));
  const body = document.getElementById("studentDetailsBody");
  if (!s || !body) return;
  window.currentDetailsStudentId = s.id;

  const dash = "—";
  const text = v => { const x = sdVal(v); return x ? escHtml(x) : ""; };
  const item = (label, html, full) => `
    <div class="sd-item${full ? " sd-full" : ""}">
      <span class="sd-label">${escHtml(t(label))}</span>
      <span class="sd-value">${html || dash}</span>
    </div>`;

  const registeredForMap = { myself: "Myself", child: "My child", someone_else: "Someone else" };
  const registeredFor = registeredForMap[s.enrolling_for] ? escHtml(t(registeredForMap[s.enrolling_for])) : "";

  const email = sdVal(s.email);
  const emailHtml = email ? `<a href="mailto:${escHtml(email)}">${escHtml(email)}</a>` : "";

  const wa = sdVal(s.whatsapp);
  const waDigits = wa.replace(/[\s-]/g, "");
  const waHtml = !wa ? "" : /^\+\d{7,15}$/.test(waDigits)
    ? `<a href="https://wa.me/${escHtml(waDigits.slice(1))}" target="_blank" rel="noopener">${escHtml(wa)}</a>`
    : escHtml(wa);

  const photoUrl = /^https?:\/\//i.test(s.passport_url || "") ? s.passport_url : "";
  const photoHtml = photoUrl
    ? `<img class="sd-photo" src="${escHtml(photoUrl)}" alt="" onclick="openPassportModal('${jsAttrArg(photoUrl)}')">`
    : `<img class="sd-photo" src="passport-placeholder.png" alt="">`;

  const days = sdVal(s.preferred_days);
  const daysHtml = days
    ? `<span class="sd-chips">${days.split(",").map(d => `<span class="sd-chip">${escHtml(t(d.trim()))}</span>`).join("")}</span>`
    : "";

  const pay = sdVal(s.payment_status).toLowerCase();
  const payCls = pay === "paid" ? "badge-success" : pay === "unpaid" ? "badge-warning" : "badge-info";
  const payHtml = pay ? `<span class="badge ${payCls}">${escHtml(t(sdVal(s.payment_status)))}</span>` : "";

  const admissionHtml = `<span class="approval-status ${s.admission_approved ? "approved" : "not-approved"}">${
    s.admission_approved ? t("✅ Approved") : t("❌ Not Approved")}</span>`;

  const amountHtml = s.amount_due != null ? escHtml(formatMoney(s.amount_due, s.currency_due)) : "";
  const regDate = s.created_at ? escHtml(new Date(s.created_at).toLocaleDateString()) : "";

  body.innerHTML = `
    <div class="sd-head">
      ${photoHtml}
      <div>
        <div class="sd-name">${escHtml(s.fullname)}</div>
        <div class="sd-meta">
          <span>${escHtml(s.matric_number)}</span>
          ${admissionHtml}
          ${payHtml}
        </div>
      </div>
    </div>

    <h4 class="sd-section">${escHtml(t("Personal Information"))}</h4>
    <div class="sd-grid">
      ${item("Registered For", registeredFor)}
      ${item("Parent / Guardian Name", text(s.guardian_name))}
      ${item("Gender", text(s.gender))}
      ${item("Student's Age", text(s.age))}
      ${item("Nationality", text(s.nationality))}
      ${item("Country", text(s.country))}
      ${item("State of Residence", text(s.state))}
    </div>

    <h4 class="sd-section">${escHtml(t("Contact"))}</h4>
    <div class="sd-grid">
      ${item("Email", emailHtml)}
      ${item("WhatsApp", waHtml)}
    </div>

    <h4 class="sd-section">${escHtml(t("Learning"))}</h4>
    <div class="sd-grid">
      ${item("Level", text(s.level_arabic))}
      ${item("Batch", text(s.batch))}
      ${item("Plan", text(s.plan_type))}
      ${item("Can Read Quran", text(s.read_quran))}
      ${item("Attends Online Classes", text(s.attend_online))}
      ${item("Preferred Class Time", text(s.class_time))}
      ${item("Preferred Days", daysHtml, true)}
      ${item("Describe Your Current Level", text(s.level_description), true)}
      ${item("Reason for Learning", text(s.reason_arabic), true)}
      ${item("Additional Information", text(s.additional), true)}
      ${item("How They Heard About Us", text(s.hear_about))}
    </div>

    <h4 class="sd-section">${escHtml(t("Admission & Payment"))}</h4>
    <div class="sd-grid">
      ${item("Status", escHtml(t(sdVal(s.status))))}
      ${item("Amount Due", amountHtml)}
      ${item("Welcome Email Sent", escHtml(s.welcome_email_sent ? t("Yes") : t("No")))}
      ${item("Registered On", regDate)}
    </div>
  `;

  const detailsEditButton = document.querySelector("#studentDetailsModal .student-write-btn");
  if (detailsEditButton) detailsEditButton.style.display = s.deleted ? "none" : "";
  document.getElementById("studentDetailsModal").classList.add("show");
}

// Plain-text version of a student's details, ready to paste into WhatsApp / email.
// full = false -> short summary (what staff or the student need for clearance)
// full = true  -> everything shown in the Student Details window
function buildStudentDetailsText(s, full) {
  const line = (label, value) => { const v = sdVal(value); return v ? `${label}: ${v}` : ""; };
  const forMap = { myself: "Myself", child: "My child", someone_else: "Someone else" };
  const pay = sdVal(s.payment_status);
  const owing = s.amount_due != null && pay.toLowerCase() !== "paid"
    ? ` (${formatMoney(s.amount_due, s.currency_due)} due)` : "";
  const regDate = s.created_at
    ? new Date(s.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";

  const sections = [
    ["Al-Bayan Arabic Institute Online", "STUDENT DETAILS"],
    [
      line("Name", s.fullname),
      line("Matric No", s.matric_number),
      line("Level", s.level_arabic),
      line("Batch", s.batch),
      line("Plan", s.plan_type),
      `Admission: ${s.admission_approved ? "Approved" : "Not approved"}`,
      pay ? `Payment: ${pay}${owing}` : "",
      line("Status", s.status),
      line("Email", s.email),
      line("WhatsApp", s.whatsapp)
    ]
  ];

  if (full) {
    sections.push(
      [
        "PERSONAL",
        line("Gender", s.gender),
        line("Age", s.age),
        line("Nationality", s.nationality),
        line("Country", s.country),
        line("State", s.state),
        line("Registered for", forMap[s.enrolling_for] || ""),
        line("Parent / Guardian", s.guardian_name)
      ],
      [
        "LEARNING",
        line("Can read Quran", s.read_quran),
        line("Attends online classes", s.attend_online),
        line("Preferred class time", s.class_time),
        line("Preferred days", s.preferred_days),
        line("Current level (own words)", s.level_description),
        line("Reason for learning", s.reason_arabic),
        line("Additional information", s.additional),
        line("Heard about us", s.hear_about)
      ],
      [
        "REGISTRATION",
        line("Registered on", regDate),
        s.welcome_email_sent ? "Welcome email: sent" : "Welcome email: not sent"
      ]
    );
  }

  // Drop empty lines, and drop a section that only has its heading left
  return sections
    .map(sec => sec.filter(Boolean))
    .filter((sec, i) => i === 0 || sec.length > (full && i > 1 ? 1 : 0))
    .map(sec => sec.join("\n"))
    .join("\n\n");
}

async function copyStudentDetails(full) {
  const s = (window.studentsAllRowCache || window.studentsRowCache || []).find(x => String(x.id) === String(window.currentDetailsStudentId));
  if (!s) return;
  const text = buildStudentDetailsText(s, !!full);

  let copied = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch (e) { /* fall through to the older method */ }

  if (!copied) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;";
    document.body.appendChild(ta);
    ta.select();
    try { copied = document.execCommand("copy"); } catch (e) { copied = false; }
    document.body.removeChild(ta);
  }

  if (copied) showToast(t("Student details copied"));
  else alert(t("Copy failed. Please copy manually.") + "\n\n" + text);
}

function editFromStudentDetails() {
  const id = window.currentDetailsStudentId;
  closeModal("studentDetailsModal");
  if (id != null) editStudent(id);
}
/* ---- STUDENT DETAILS END ---- */

async function loadStudents() {
  const { data, error } = await db
    .from("students")
    .select("id, created_at, fullname, email, gender, age, nationality, country, whatsapp, level_arabic, read_quran, attend_online, hear_about, class_time, reason_arabic, additional, passport_url, matric_number, status, deleted, password_changed, welcome_email_sent, admission_approved, plan_type, passport_path, payment_status, amount_due, currency_due, batch, enrolling_for, guardian_name, level_description, preferred_days, state")
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Failed to load students:", error);
    showToast(t("Failed to load students"));
    return;
  }

  // Keep the full set for the All view, while existing student workflows
  // continue to use the non-deleted cache.
  window.studentsAllRowCache = data || [];
  window.studentsRowCache = window.studentsAllRowCache.filter(s => !s.deleted);
  renderStudentStats(window.studentsAllRowCache);
  populateBatchFilterOptions("studentsBatchFilter", window.studentsAllRowCache);

  const tbody = document.querySelector("#students-table tbody");
  if (!tbody) return;

  if (!window.editingStudentId) {
    renderTableRowsDiff(tbody, window.studentsAllRowCache, "id", s => ({
      dataset: {
        level: s.level_arabic || "",
        batch: s.batch || "",
        status: String(s.status || "active").toLowerCase(),
        deleted: s.deleted ? "true" : "false"
      },
      html: `
        <td>
          ${s.passport_url
            ? `<img src="${escHtml(s.passport_url)}" class="passport-thumb" loading="lazy" onclick="openPassportModal('${jsAttrArg(s.passport_url)}')">`
            : `<img src="passport-placeholder.png" class="passport-thumb" loading="lazy">`}
        </td>
        <td>${escHtml(s.matric_number)}</td>
        <td>
          <button type="button" class="student-name-link" onclick="openStudentDetails('${s.id}')">${escHtml(s.fullname)}</button>
          ${s.enrolling_for && s.enrolling_for !== "myself" && sdVal(s.guardian_name)
            ? `<div class="student-sub">${escHtml(t("Guardian"))}: ${escHtml(s.guardian_name)}</div>` : ""}
        </td>
        <td>${s.email
          ? `<a class="contact-link" href="mailto:${escHtml(s.email)}" onclick="return openStudentEmail(event, '${s.id}')" title="${escHtml(t('Email this student'))}">${escHtml(s.email)}</a>`
          : ""}</td>
        <td>${(() => {
          const wa = waDigitsFor(s.whatsapp, s.country);
          return wa
            ? `<a class="contact-link" href="https://wa.me/${wa}" target="_blank" rel="noopener" title="${escHtml(t('Message on WhatsApp'))}">${escHtml(s.whatsapp)}</a>`
            : escHtml(s.whatsapp);
        })()}</td>
        <td>${escHtml(s.country)}</td>
        <td>${escHtml(s.gender)}</td>
        <td>${escHtml(s.age)}</td>
        <td>${escHtml(s.level_arabic)}</td>
        <td>${escHtml(s.batch || "—")}</td>
        <td>${escHtml(s.plan_type || "—")}</td>
        <td>${s.amount_due != null ? formatMoney(s.amount_due, s.currency_due) : "—"}</td>
        <td>
          <span class="student-status-badge ${s.deleted ? "deleted" : String(s.status || "active").toLowerCase() === "active" ? "active" : "inactive"}">
            ${s.deleted ? t("Deleted") : escHtml(t(s.status || "active"))}
          </span>
        </td>
        <td>
          <span class="approval-status ${s.admission_approved ? 'approved' : 'not-approved'}">
            ${s.admission_approved ? t('✅ Approved') : t('❌ Not Approved')}
          </span>
        </td>
        <td class="student-action-col">
          ${s.deleted ? "" : (s.admission_approved ? "" : `<button class="btn-approve" onclick="approveStudent('${s.id}')">${t("Approve")}</button>`)}
          ${!s.deleted && window.canDo?.("students") && !STUDENTS_READ_ONLY_ROLES.includes(window.currentRole)
            ? `<button class="btn btn-small student-status-toggle" onclick="toggleStudentStatus('${s.id}')">${String(s.status || "active").toLowerCase() === "active" ? t("Deactivate") : t("Activate")}</button>`
            : ""}
        </td>
        <td>
          ${s.deleted ? "" : `<button class="btn btn-small" onclick="openStudentCoursesModal('${jsAttrArg(s.matric_number)}', '${jsAttrArg(s.fullname)}')">📚 ${t("Courses")}</button>`}
        </td>
        <td class="student-action-col">
          ${s.deleted ? "" : `<button class="btn btn-small" onclick="emailStudentWelcome('${s.id}')">${t("Send Email")}</button>`}
        </td>
        <td class="student-action-col">${s.deleted ? "" : `<button class="btn btn-edit" onclick="editStudent('${s.id}')">${t("Edit")}</button>`}</td>
        <td class="student-action-col">${s.deleted ? "" : `<button class="btn btn-delete" onclick="deleteStudent('${s.id}')">${t("Delete")}</button>`}</td>
        <td class="student-action-col">${s.deleted ? "" : `<button class="btn btn-danger" onclick="permanentDeleteStudent('${s.id}')">🗑️</button>`}</td>
        <td class="student-action-col">
          ${s.deleted ? "" : `<button class="btn btn-cert" onclick="openCertificateModal('${s.id}', '${jsAttrArg(s.matric_number)}', '${jsAttrArg(s.fullname)}', '${jsAttrArg(s.level_arabic)}', '${jsAttrArg(s.batch || "")}')">🎓 ${t("Issue")}</button>`}
        </td>
      `
    }));
  }

  populateStudentSelects();
  document.getElementById("students-table")?._applyRowFilters?.();
  window.reTranslate?.();
}

async function toggleStudentStatus(studentId) {
  if (!window.canDo?.("students") || STUDENTS_READ_ONLY_ROLES.includes(window.currentRole)) {
    alert(t("You do not have permission to change student status."));
    return;
  }

  const student = (window.studentsRowCache || []).find(s => String(s.id) === String(studentId));
  if (!student || student.deleted) return;

  const current = String(student.status || "active").toLowerCase();
  const next = current === "active" ? "inactive" : "active";
  const action = next === "inactive" ? t("deactivate") : t("activate");
  if (!confirm(`${t("Are you sure you want to")} ${action} ${student.fullname}?`)) return;

  try {
    const { data, error } = await db
      .from("students")
      .update({ status: next })
      .eq("id", studentId)
      .eq("deleted", false)
      .select("id")
      .maybeSingle();

    if (error) throw error;
    if (!data) throw new Error("Student status was not updated.");

    showToast(next === "active" ? t("Student activated successfully") : t("Student deactivated successfully"));
    await loadStudents();
    await loadStats();
  } catch (err) {
    console.error("Student status update failed:", err);
    alert(t("Failed to update student status. No other student or payment records were changed."));
  }
}
window.toggleStudentStatus = toggleStudentStatus;

// ===========================
// STUDENT COURSES MODAL
// ===========================
// Shows every course a student is registered for (level/batch as captured
// in course_registrations at registration time + the instructor of the
// matching course_sections row). Roles with canDo("course_registrations")
// can also register the student into a course or unregister them, on the
// student's behalf, from this same modal.
let scStudent = null;          // { matric, fullname, level, batch }
let scRegistrations = [];      // rows currently shown
let scAllCourses = null;       // cached non-deleted courses for the dropdown
let scCourseNames = {};        // course_id -> name for the rows shown

function scEscape(str) {
  return String(str ?? "").replace(/[&<>"']/g, c => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function scCanManage() {
  return typeof window.canDo === "function" && !!window.canDo("course_registrations");
}

async function openStudentCoursesModal(matric, fullname) {
  const row = (window.studentsRowCache || []).find(s => s.matric_number === matric) || {};
  scStudent = {
    matric,
    fullname,
    level: row.level_arabic || "",
    batch: row.batch || ""
  };

  const subtitle = document.getElementById("studentCoursesSubtitle");
  if (subtitle) subtitle.textContent = `${fullname} — ${matric}`;

  openModal("studentCoursesModal");

  const canManage = scCanManage();
  document.getElementById("studentCoursesAddBox").style.display = canManage ? "" : "none";
  document.getElementById("scActionsHead").style.display = canManage ? "" : "none";

  // Lock notice (staff can still act — this is just so they know)
  const lockEl = document.getElementById("studentCoursesLockNotice");
  if (lockEl) {
    if (window.registrationLocked) {
      lockEl.textContent = "🔒 " + t("Student registration is currently locked. You can still register or unregister on the student's behalf.");
      lockEl.style.display = "";
    } else {
      lockEl.style.display = "none";
    }
  }

  if (canManage) {
    document.getElementById("scAddLevel").value = scStudent.level || "Preliminary";
    document.getElementById("scAddBatch").value = scStudent.batch;
    await scLoadCourseOptions();
  }

  await loadStudentCourses();
}

async function loadStudentCourses() {
  const tbody = document.getElementById("student-courses-body");
  const canManage = scCanManage();
  const cols = canManage ? 5 : 4;

  if (tbody) {
    tbody.innerHTML = `<tr><td colspan="${cols}" class="empty-row">
      <i class="fa-solid fa-spinner fa-spin"></i> ${t("Loading...")}
    </td></tr>`;
  }

  try {
    const { data: registrations, error: regError } = await db
      .from("course_registrations")
      .select("*")
      .eq("matric_number", scStudent.matric);

    if (regError) throw regError;
    scRegistrations = registrations || [];

    scMarkRegisteredInDropdown();

    if (!scRegistrations.length) {
      tbody.innerHTML = `<tr><td colspan="${cols}" class="empty-row">${t("No courses registered")}</td></tr>`;
      return;
    }

    const courseIds = [...new Set(scRegistrations.map(r => r.course_id))];

    const { data: courseRows } = await db
      .from("courses").select("id, course_name").in("id", courseIds);
    scCourseNames = {};
    (courseRows || []).forEach(c => { scCourseNames[c.id] = c.course_name; });

    const { data: sectionRows } = await db
      .from("course_sections").select("id, course_id, instructor, batch").in("course_id", courseIds);
    const sectionsByCourse = {};
    (sectionRows || []).forEach(s => {
      (sectionsByCourse[s.course_id] ||= []).push(s);
    });

    // Prefer the exact section the registration was made against; then
    // fall back to batch match, then an all-batches section.
    function resolveInstructor(reg) {
      const sections = sectionsByCourse[reg.course_id] || [];
      const byId = reg.section_id && sections.find(s => String(s.id) === String(reg.section_id));
      if (byId) return byId.instructor || t("No instructor");
      const exact = sections.find(s => s.batch && s.batch === reg.batch);
      if (exact) return exact.instructor || t("No instructor");
      const open = sections.find(s => !s.batch);
      if (open) return open.instructor || t("No instructor");
      return "—";
    }

    tbody.innerHTML = scRegistrations.map(r => `
      <tr>
        <td>${scEscape(scCourseNames[r.course_id] || t("Deleted course"))}</td>
        <td>${scEscape(r.level || "—")}</td>
        <td>${scEscape(r.batch || "—")}</td>
        <td>${scEscape(resolveInstructor(r))}</td>
        ${canManage ? `<td>
          <button class="btn btn-delete btn-small"
                  onclick="adminUnregisterStudentCourse('${r.id}', '${r.course_id}')">
            <i class="fa-solid fa-user-minus"></i> ${t("Unregister")}
          </button>
        </td>` : ""}
      </tr>
    `).join("");
  } catch (e) {
    console.error("loadStudentCourses error:", e);
    if (tbody) tbody.innerHTML = `<tr><td colspan="${cols}" class="empty-row" style="color:red;">${t("Failed to load courses.")}</td></tr>`;
  }
}

/* ---------- Register (staff on behalf of student) ---------- */

async function scLoadCourseOptions() {
  const select = document.getElementById("scAddCourse");
  if (!select) return;

  const courses = await scGetCourses();

  select.innerHTML = `<option value="">${t("Select Course")}</option>` +
    courses.map(c => `<option value="${c.id}">${scEscape(c.label)}</option>`).join("");

  const sec = document.getElementById("scAddSection");
  sec.innerHTML = `<option value="">${t("Select Course First")}</option>`;
  sec.disabled = true;
}

// Disable + tick courses the student already has, so they can't be picked twice.
function scMarkRegisteredInDropdown() {
  const select = document.getElementById("scAddCourse");
  if (!select || !scAllCourses) return;
  const registered = new Set(scRegistrations.map(r => String(r.course_id)));
  [...select.options].forEach(opt => {
    if (!opt.value) return;
    const base = scAllCourses.find(c => String(c.id) === opt.value)?.label || opt.textContent;
    const already = registered.has(opt.value);
    opt.disabled = already;
    opt.textContent = already ? `${base} ✓ ${t("registered")}` : base;
  });
}

async function onStudentCoursesCourseChange() {
  const courseId = document.getElementById("scAddCourse").value;
  const sec = document.getElementById("scAddSection");

  if (!courseId) {
    sec.innerHTML = `<option value="">${t("Select Course First")}</option>`;
    sec.disabled = true;
    return;
  }

  sec.disabled = true;
  sec.innerHTML = `<option value="">${t("Loading...")}</option>`;

  const { data, error } = await db
    .from("course_sections")
    .select("id, instructor, batch")
    .eq("course_id", courseId);

  if (error) {
    console.error("Load sections error:", error);
    sec.innerHTML = `<option value="">${t("Failed to load sections")}</option>`;
    return;
  }

  const sections = data || [];
  if (!sections.length) {
    // Legacy course with no sections on file — registers with section_id = null,
    // same as the student page does for these.
    sec.innerHTML = `<option value="">${t("No sections (open course)")}</option>`;
    sec.disabled = false;
    return;
  }

  sec.innerHTML = sections.map(s =>
    `<option value="${s.id}">${scEscape(s.instructor || t("No instructor"))} — ${scEscape(s.batch || t("All Batches"))}</option>`
  ).join("");
  sec.disabled = false;

  // Pre-select the section matching the student's batch, else an open one
  const exact = sections.find(s => s.batch && s.batch === scStudent.batch);
  const open = sections.find(s => !s.batch);
  sec.value = (exact || open || sections[0]).id;
}

async function adminRegisterStudentCourse() {
  if (!scCanManage()) { alert(t("Manage Your Office")); return; }

  const btn = document.getElementById("scAddBtn");
  const courseId = document.getElementById("scAddCourse").value;
  const sectionId = document.getElementById("scAddSection").value || null;
  const level = document.getElementById("scAddLevel").value;
  const batch = document.getElementById("scAddBatch").value.trim();

  if (!courseId) { alert(t("Select a course")); return; }
  if (scRegistrations.some(r => String(r.course_id) === String(courseId))) {
    alert(t("This student is already registered for that course")); return;
  }

  setLoading(btn, true);
  try {
    const { error } = await db.from("course_registrations").insert([{
      matric_number: scStudent.matric,
      course_id: courseId,
      level: level || null,
      batch: batch || null,
      section_id: sectionId
    }]);

    if (error) {
      if (error.code === "23505" || (error.message || "").includes("duplicate")) {
        alert(t("This student is already registered for that course"));
      } else {
        console.error("adminRegisterStudentCourse error:", error);
        // Shows the lock-trigger message if the trigger doesn't exempt staff
        alert(t("Failed to register: ") + error.message);
      }
      return;
    }

    showToast(t("Student registered ✅"));
    document.getElementById("scAddCourse").value = "";
    await onStudentCoursesCourseChange();
    await loadStudentCourses();
  } catch (e) {
    console.error("adminRegisterStudentCourse exception:", e);
    alert(t("Error: ") + e.message);
  } finally {
    setLoading(btn, false);
  }
}

/* ---------- Unregister ---------- */

async function adminUnregisterStudentCourse(registrationId, courseId) {
  if (!scCanManage()) { alert(t("Manage Your Office")); return; }

  const courseName = scCourseNames[courseId] || "";

  // Unregistering doesn't touch grades, so warn if any will be left behind
  // (grades are keyed by course NAME, not id).
  let warning = "";
  if (courseName) {
    const { count } = await db
      .from("grades")
      .select("id", { count: "exact", head: true })
      .eq("matric_number", scStudent.matric)
      .eq("course", courseName);
    if (count > 0) {
      warning = `\n\n⚠️ ${t("This student has")} ${count} ${t("grade record(s) for this course. They will NOT be deleted.")}`;
    }
  }

  if (!confirm(`${t("Unregister")} ${scStudent.fullname} ${t("from")} "${courseName || t("this course")}"?${warning}`)) return;

  try {
    const { data, error } = await db
      .from("course_registrations")
      .delete()
      .eq("id", registrationId)
      .select();

    if (error) throw error;

    // RLS can "succeed" with zero rows if the role isn't allowed to delete
    if (!data || !data.length) {
      alert(t("Nothing was removed. You may not have permission to unregister students."));
      return;
    }

    showToast(t("Student unregistered"));
    await loadStudentCourses();
  } catch (e) {
    console.error("adminUnregisterStudentCourse error:", e);
    alert(t("Failed to unregister: ") + e.message);
  }
}

async function populateStudentSelects() {
  const { data } = await db
    .from("students")
    .select("fullname, matric_number, level_arabic, batch, email, amount_due, currency_due")
    .order("fullname");

  ["paymentStudent", "gradeStudent"].forEach(id => {
    const select = document.getElementById(id);
    if (!select) return;

    select.innerHTML = `<option value="">${t("Select student")}</option>`;
    data?.forEach(s => {
      const opt = document.createElement("option");
      opt.value = s.matric_number;
      opt.textContent = `${s.fullname} (${s.matric_number})`;
      opt.dataset.level = s.level_arabic || "";
      opt.dataset.batch = s.batch || "";
      opt.dataset.email = s.email || "";
      opt.dataset.amountDue = s.amount_due ?? "";
      opt.dataset.currencyDue = s.currency_due || "";
      select.appendChild(opt);
    });
  });
}

// Auto-fills a Level <select> (and optionally Batch / Email / Amount /
// Currency fields) from the level_arabic / batch / email / amount_due /
// currency_due stashed on the chosen student <option> (data-level /
// data-batch / data-email / data-amount-due / data-currency-due). Wired via
// onchange on paymentStudent / gradeStudent. The admin can still edit the
// filled-in amount/currency before saving — this is just a correct default
// instead of a blank field they have to fill in from memory (which is how
// students ended up mispriced in NGN regardless of their real country).
function autofillStudentLevel(studentSelectId, levelSelectId, batchFieldId, emailFieldId, amountFieldId, currencyFieldId) {
  const studentSelect = document.getElementById(studentSelectId);
  const levelSelect = document.getElementById(levelSelectId);
  if (!studentSelect || !levelSelect) return;

  const chosen = studentSelect.selectedOptions[0];
  const level = chosen?.dataset.level;
  if (level) levelSelect.value = level;

  if (batchFieldId) {
    const batchField = document.getElementById(batchFieldId);
    if (batchField) batchField.value = chosen?.dataset.batch || "";
  }

  if (emailFieldId) {
    const emailField = document.getElementById(emailFieldId);
    if (emailField) emailField.value = chosen?.dataset.email || "";
  }

  if (amountFieldId) {
    const amountField = document.getElementById(amountFieldId);
    if (amountField && chosen?.dataset.amountDue) amountField.value = chosen.dataset.amountDue;
  }

  if (currencyFieldId) {
    const currencyField = document.getElementById(currencyFieldId);
    if (currencyField && chosen?.dataset.currencyDue) currencyField.value = chosen.dataset.currencyDue;
  }
}

async function addStudent() {
  const btn = document.getElementById("addStudentBtn");
  setLoading(btn, true);

  try {
    const fullname = document.getElementById("studentName")?.value.trim();
    const email = document.getElementById("studentEmail")?.value.trim();
    const whatsapp = document.getElementById("studentWhatsApp")?.value.trim();
    const country = document.getElementById("studentCountry")?.value.trim();
    const gender = document.getElementById("studentGender")?.value.trim();
    const age = document.getElementById("studentAge")?.value;
    const level_arabic = document.getElementById("studentLevel")?.value.trim();
    const batch = document.getElementById("studentBatch")?.value.trim();
    const plan_type = document.getElementById("studentPlanType")?.value.trim() || null;
    const amountDueRaw = document.getElementById("studentAmountDue")?.value;
    const amount_due = amountDueRaw !== "" && amountDueRaw != null ? Number(amountDueRaw) : null;
    const currency_due = document.getElementById("studentCurrencyDue")?.value || null;
    const status = document.getElementById("studentStatus")?.value.trim();
    const admission_approved = document.getElementById("studentAdmission")?.value.trim();
    const passportFile = document.getElementById("studentPassport")?.files[0];

    // Registration details added later (all optional except guardian for child / someone else)
    const enrolling_for = document.getElementById("studentEnrollingFor")?.value || null;
    const guardian_name = document.getElementById("studentGuardian")?.value.trim() || null;
    const state = document.getElementById("studentState")?.value.trim() || null;
    const level_description = document.getElementById("studentLevelDescription")?.value.trim() || null;
    const preferred_days = Array.from(document.querySelectorAll('input[name="studentPreferredDays"]:checked'))
      .map(cb => cb.value).join(", ") || null;

    if (enrolling_for && enrolling_for !== "myself" && !guardian_name) {
      alert(t("Parent / Guardian name is required"));
      return;
    }

    if (!fullname || !email || !whatsapp || !country || !gender || !age || !level_arabic || !status || !admission_approved) {
      alert(t("Fill all required fields"));
      return;
    }

    // Graduates skip the certificate payment check, so make the admin confirm
    // clearance the moment a student is newly marked as graduated.
    if (status === "graduated") {
      const prev = (window.studentsRowCache || []).find(r => r.id === window.editingStudentId);
      if (!prev || prev.status !== "graduated") {
        if (!confirm(t("Mark this student as Graduated? Only do this once all their fees are cleared — graduates skip the payment check when viewing certificates."))) return;
      }
    }

    if (!window.editingStudentId && !passportFile) {
      alert(t("Please upload a passport photo"));
      return;
    }

    let passport_url = null;
let passport_path = null;

if (passportFile) {
  const MAX_SIZE = 8 * 1024 * 1024; // sanity cap on the raw photo; compression handles real size control

  if (!passportFile.type.startsWith("image/")) {
    alert(t("Only image files are allowed"));
    return;
  }

  if (passportFile.size > MAX_SIZE) {
    alert(t("Passport image is too large (max 8MB)"));
    return;
  }

  let uploadFile;
  try {
    uploadFile = await compressImageFile(passportFile, {
      maxWidth: 500,
      maxHeight: 500,
      quality: 0.75,
      maxSizeKB: 150
    });
  } catch (compressErr) {
    console.warn("Passport compression failed, uploading original:", compressErr);
    uploadFile = passportFile;
  }

  const fileName = `${Date.now()}_${Math.floor(Math.random() * 9999)}.jpg`;

  // =========================
  // 🔥 DELETE OLD FILE FIRST (EDIT ONLY)
  // =========================
  if (window.editingStudentId && window.editingStudentPassportPath) {
    await db.storage
      .from("passports")
      .remove([window.editingStudentPassportPath]);
  }

  // =========================
  // UPLOAD NEW FILE
  // =========================
  const { error: uploadError } = await db.storage
    .from("passports")
    .upload(fileName, uploadFile, {
      cacheControl: "31536000", // filenames are unique per upload, safe to cache for a year
      contentType: "image/jpeg"
    });

  if (uploadError) throw uploadError;

  const { data: publicData } = db.storage
    .from("passports")
    .getPublicUrl(fileName);

  passport_url = publicData.publicUrl;
  passport_path = fileName;
}

    if (window.editingStudentId) {
      await db.from("students").update({
  fullname, email, whatsapp, country, gender, age,
  level_arabic, batch, plan_type, amount_due, currency_due, status, admission_approved,
  enrolling_for, guardian_name, state, level_description, preferred_days,
  ...(passport_url ? { passport_url, passport_path } : {})
}).eq("id", window.editingStudentId);

      showToast(t("Student updated"));
      window.editingStudentId = null;
    } else {
      if (!passportFile) {
        alert(t("Please upload a passport photo"));
        return;
      }

      await db.from("students").insert([{
  fullname, email, whatsapp, country, gender, age,
  level_arabic, batch, plan_type, amount_due, currency_due, status, admission_approved,
  enrolling_for, guardian_name, state, level_description, preferred_days,
  passport_url,
  passport_path
}]);
      showToast(t("Student added"));
    }

    closeModal("studentModal");
    loadStudents();
    loadStats();
  } catch (e) {
    console.error("Add/Edit student error:", e);
    alert(t("Failed to save student. See console."));
  } finally {
    setLoading(btn, false);
  }
}

async function editStudent(id) {
  const cached = (window.studentsRowCache || []).find(x => x.id === id);
  const { data: s, error } = cached
    ? { data: cached, error: null }
    : await db.from("students")
    .select("id, created_at, fullname, email, gender, age, nationality, country, whatsapp, level_arabic, read_quran, attend_online, hear_about, class_time, reason_arabic, additional, passport_url, matric_number, status, deleted, password_changed, welcome_email_sent, admission_approved, plan_type, passport_path, payment_status, amount_due, currency_due, batch, enrolling_for, guardian_name, level_description, preferred_days, state").eq("id", id).single();

  if (error || !s) return;

  document.getElementById("studentName").value = s.fullname;
  document.getElementById("studentEmail").value = s.email;
  document.getElementById("studentWhatsApp").value = s.whatsapp;
  const studentCountrySelect = document.getElementById("studentCountry");
  studentCountrySelect.value = s.country;
  if (studentCountrySelect.value !== s.country && s.country) {
    // Old free-text country value doesn't match a dropdown option
    // (different spelling/casing) — keep it selectable so editing
    // doesn't silently discard it.
    const opt = document.createElement("option");
    opt.value = s.country;
    opt.textContent = `${s.country} (${t("no longer listed")})`;
    studentCountrySelect.appendChild(opt);
    studentCountrySelect.value = s.country;
  }
  document.getElementById("studentGender").value = s.gender;
  document.getElementById("studentAge").value = s.age;
  document.getElementById("studentLevel").value = s.level_arabic;
  document.getElementById("studentBatch").value = s.batch || "";
  document.getElementById("studentPlanType").value = s.plan_type || "";
  document.getElementById("studentAmountDue").value = s.amount_due ?? "";
  document.getElementById("studentCurrencyDue").value = s.currency_due || "NGN";
  document.getElementById("studentStatus").value = s.status;
  document.getElementById("studentAdmission").value = s.admission_approved;

  document.getElementById("studentEnrollingFor").value = s.enrolling_for || "";
  document.getElementById("studentGuardian").value = s.guardian_name || "";
  document.getElementById("studentState").value = s.state || "";
  document.getElementById("studentLevelDescription").value = s.level_description || "";
  const savedDays = (s.preferred_days || "").split(",").map(d => d.trim()).filter(Boolean);
  document.querySelectorAll('input[name="studentPreferredDays"]').forEach(cb => {
    cb.checked = savedDays.includes(cb.value);
  });

  // ✅ ADD THIS (important for deletion)
  window.editingStudentPassportPath = s.passport_path || null;

  window.editingStudentId = id;
  document.getElementById("studentModal").classList.add("show");
}

const passportModal = document.getElementById("passportModal");
const passportPreview = document.getElementById("passportPreview");
const closePassportModal = document.querySelector(".close-passport-modal");

function openPassportModal(url) {
  passportPreview.src = url;
  passportModal.classList.add("show");
}

if (closePassportModal) {
  closePassportModal.addEventListener("click", () => {
    passportModal.classList.remove("show");
    passportPreview.src = "";
  });
}

window.addEventListener("click", (e) => {
  if (e.target === passportModal) {
    passportModal.classList.remove("show");
    passportPreview.src = "";
  }
});

/* -------------------------------------------------------
   PAYMENTS
------------------------------------------------------- */
async function addPayment() {
  const btn = document.getElementById("addPaymentBtn");
  setLoading(btn, true);

  try {
    const matric_number = document.getElementById("paymentStudent")?.value;
    const payer_email = document.getElementById("paymentEmail")?.value.trim() || null;
    const level_arabic = document.getElementById("paymentLevel")?.value;
    const batch = document.getElementById("paymentBatch")?.value;
    const amount = Number(document.getElementById("paymentAmount")?.value || 0);
    const currency = document.getElementById("paymentCurrency")?.value;
    const month = getMonthYear("paymentMonth", "paymentYear");
    const payment_method = document.getElementById("paymentMethod")?.value;
    const created_at = document.getElementById("paymentDate")?.value || null;
    const status = document.getElementById("paymentStatus")?.value || "pending";

    if (!matric_number || !amount || !currency || !month || !payment_method) {
      alert(t("Fill all required fields"));
      return;
    }

        if (window.editingPaymentId) {
      const { data: updData, error: updError } = await db.from("payments")
        .update({ payer_email, level_arabic, batch, amount, currency, month, payment_method, created_at, status })
        .eq("id", window.editingPaymentId)
        .select();

      if (updError) throw updError;
      if (!updData || updData.length === 0) {
        alert(t("Update blocked — check your Supabase RLS UPDATE policy for this table."));
        return;
      }

      showToast(t("Payment updated"));
      window.editingPaymentId = null;
    }
 else {
      // Denormalize the student's current name/country/plan onto the
      // payment row at the moment it's created — payer_name, country, and
      // plan_type were never being saved before, leaving them NULL forever.
      const { data: studentInfo } = await db
        .from("students")
        .select("fullname, country, plan_type")
        .eq("matric_number", matric_number)
        .single();

      const { data: newPayment } = await db.from("payments").insert([{
        matric_number, payer_email, level_arabic, batch, amount, currency,
        month, payment_method, created_at, status,
        payer_name: studentInfo?.fullname || null,
        country: studentInfo?.country || null,
        plan_type: studentInfo?.plan_type || null
      }]).select("id").single();

      await sendNotification(
        matric_number,
        t("Payment Recorded"),
        JSON.stringify({
          key: "PAYMENT_RECORDED",
          data: { amount, currency, month } // raw amount + its currency, formatted client-side on read
        }),
        undefined,
        newPayment ? { table: "payments", id: newPayment.id } : null
      );
      showToast(t("Payment added"));
    }

    closeModal("paymentModal");
    loadPayments();
    loadStats();
  } catch (e) {
    console.error("Add/Edit payment error:", e);
    alert(t("Failed to save payment. See console."));
  } finally {
    setLoading(btn, false);
  }
}

async function loadPayments() {
  const { data } = await db
    .from("payments")
    .select(`
      id, receipt_url, matric_number, payer_name, payer_email,
      level_arabic, batch, amount, currency, month, payment_method,
      status, created_at,
      students!payments_student_fk(fullname, level_arabic, batch)
    `)
    .eq("deleted", false)
    .order("created_at", { ascending: false });

  window.paymentsRowCache = data || [];
  populateBatchFilterOptions("paymentsBatchFilter", window.paymentsRowCache);
  populateMonthFilter("paymentsMonthFilter", (data || []).map(p => p.month));

  const tbody = document.querySelector("#payments-table tbody");
  if (!tbody) return;

  if (!window.editingPaymentId) {
    renderTableRowsDiff(tbody, data, "id", p => ({
      dataset: {
        level: p.level_arabic || p.students?.level_arabic || "",
        batch: p.batch || p.students?.batch || "",
        month: p.month || ""
      },
      html: `
        <td>
          ${p.receipt_url
            ? `<img src="${p.receipt_url}" class="receipt-thumb" loading="lazy" onclick="openReceiptModal('${p.receipt_url}')" alt="receipt"/>`
            : t("No receipt")}
        </td>
        <td>${p.students?.fullname || p.payer_name || t("Guest")}</td>
        <td>${p.matric_number || "—"}</td>
        <td>${p.payer_email || "—"}</td>
        <td>${p.level_arabic || p.students?.level_arabic || "—"}</td>
        <td>${p.batch || p.students?.batch || "—"}</td>
        <td>${formatMoney(p.amount, p.currency)}</td>
        <td>${p.month}</td>
        <td>${p.payment_method}</td>
        <td>${p.created_at?.split("T")[0] || "—"}</td>
        <td>${t(p.status)}</td>
        <td>
          ${p.status === "pending"
            ? `<button class="mark-paid-btn" onclick="markPaid(this,'${p.id}','${p.matric_number}',${p.amount},'${p.month}','${p.currency}')">✔ ${t("Mark Paid")}</button>`
            : `<span class="paid-badge">✔ ${t("Paid")}</span>`}
        </td>
        <td><button class="btn btn-edit" onclick="editPayment('${p.id}')">${t("Edit")}</button></td>
        <td>
          <div class="table-row-actions">
            <button class="btn btn-delete" onclick="deletePayment('${p.id}')">${t("Delete")}</button>
            <button class="btn btn-danger btn-icon-only" onclick="permanentDeletePayment('${p.id}')" title="${t('Permanently Delete')}">🗑️</button>
          </div>
        </td>
      `
    }));
  }
  document.getElementById("payments-table")?._applyRowFilters?.();
  window.reTranslate?.();
}

async function markPaid(btn, id, matric, amount, month, currency) {
  try {
    btn.disabled = true;
    btn.textContent = t("Processing...");

    const { error } = await db
      .from("payments")
      .update({ status: "paid" })
      .eq("id", id);

    if (error) throw error;

    await sendNotification(
      matric,
      t("Payment Confirmed"),
      JSON.stringify({
        key: "PAYMENT_CONFIRMED",
        data: { amount, currency, month } // raw amount + its currency, formatted client-side on read
      }),
      undefined,
      { table: "payments", id }
    );

    await loadPayments();
    loadStats();

  } catch (e) {
    console.error("Mark paid error:", e);
    btn.disabled = false;
    btn.textContent = t("Mark Paid");
    alert(t("Failed to mark payment. Try again."));
  }
}

// One-time cleanup utility for payments recorded before the email field
// existed. Finds payments with no payer_email, looks each student up by
// matric_number, and fills in their current email on file. Run once from
// the browser console on this page: backfillPaymentEmails()
async function backfillPaymentEmails() {
  try {
    const { data: payments, error: pErr } = await db
      .from("payments")
      .select("id, matric_number")
      .is("payer_email", null);
    if (pErr) throw pErr;

    if (!payments || payments.length === 0) {
      console.log("No payments were missing an email.");
      return;
    }

    const { data: students, error: sErr } = await db
      .from("students")
      .select("matric_number, email");
    if (sErr) throw sErr;

    const emailByMatric = {};
    students?.forEach(s => { emailByMatric[s.matric_number] = s.email; });

    let updated = 0, skipped = 0;
    for (const p of payments) {
      const email = emailByMatric[p.matric_number];
      if (!email) { skipped++; continue; }

      const { error: updErr } = await db
        .from("payments")
        .update({ payer_email: email })
        .eq("id", p.id);

      if (updErr) {
        console.error(`Failed to update payment ${p.id}:`, updErr);
      } else {
        updated++;
      }
    }

    console.log(`Backfill done. Updated: ${updated}. Skipped (no student email on file): ${skipped}.`);
    if (typeof loadPayments === "function") loadPayments();
  } catch (e) {
    console.error("Backfill payment emails error:", e);
  }
}
window.backfillPaymentEmails = backfillPaymentEmails;

async function editPayment(id) {
  const cached = (window.paymentsRowCache || []).find(x => x.id === id);
  const { data: p } = cached
    ? { data: cached }
    : await db.from("payments").select("*").eq("id", id).single();
  if (!p) return;

  document.getElementById("paymentStudent").value = p.matric_number;
  const chosenOpt = document.getElementById("paymentStudent")?.selectedOptions[0];
  document.getElementById("paymentEmail").value = p.payer_email || chosenOpt?.dataset.email || "";
  document.getElementById("paymentLevel").value = p.level_arabic;
  document.getElementById("paymentBatch").value = p.batch || "";
  document.getElementById("paymentAmount").value = p.amount;
  document.getElementById("paymentCurrency").value = p.currency || "NGN";
  setMonthYear("paymentMonth", "paymentYear", p.month);
  document.getElementById("paymentMethod").value = p.payment_method;
  document.getElementById("paymentStatus").value = p.status;
  document.getElementById("paymentStudent").disabled = true;
  window.editingPaymentId = id;
  document.getElementById("paymentModal").classList.add("show");

  if (p.created_at) {
    document.getElementById("paymentDate").value = p.created_at.split("T")[0];
  }
}

const receiptModal = document.getElementById("receiptModal");
const receiptPreview = document.getElementById("receiptPreview");
const closeReceiptModal = document.querySelector(".close-receipt-modal");

function openReceiptModal(url) {
  receiptPreview.src = url;
  receiptModal.classList.add("show");
}

if (closeReceiptModal) {
  closeReceiptModal.addEventListener("click", () => {
    receiptModal.classList.remove("show");
    receiptPreview.src = "";
  });
}

window.addEventListener("click", (e) => {
  if (e.target === receiptModal) {
    receiptModal.classList.remove("show");
    receiptPreview.src = "";
  }
});

/* -------------------------------------------------------
   FEES
------------------------------------------------------- */
let allFees = [];

async function loadFees() {
  const { data, error } = await db
    .from("student_fee_status")
    .select("*")
    .eq("deleted", false)
    .order("created_at", { ascending: false });

  if (error) { console.error(error); return; }

  allFees = data;
  populateMonthFilter("feesMonthFilter", (data || []).map(r => r.month));
  filterFees();
}

async function loadStudentDropdown() {
  const { data, error } = await db
    .from("students")
    .select("matric_number, fullname, country, level_arabic, batch, amount_due, currency_due")
    .order("fullname", { ascending: true });

  if (error) { console.error(error); return; }

  window.feeStudentsCache = data || [];

  // Fees are keyed only by matric_number (student_fee_status has no
  // level/batch of its own), so the Level/Batch filters on that tab look
  // the student's current level/batch up here instead.
  window.feeStudentMeta = {};
  (data || []).forEach(s => {
    window.feeStudentMeta[s.matric_number] = { level: s.level_arabic || "", batch: s.batch || "" };
  });
  populateFeeFilterOptions();

  const select = document.getElementById("studentSelect");
  select.innerHTML = `
    <option value="">${t("Select Student")}</option>
    ${data.map(s => `
      <option value="${s.matric_number}"
              data-amount-due="${s.amount_due ?? ""}"
              data-currency-due="${s.currency_due || ""}">
        ${s.fullname} (${s.matric_number})
      </option>
    `).join("")}
  `;

  ensureFeeCurrencyField();

  // Auto-fill amount + currency from the student's own registered plan
  // pricing (amount_due / currency_due) the moment they're picked — same
  // pattern used on the Payments tab. Admin can still edit before saving;
  // this just gives a correct default instead of a blank field.
  select.onchange = autofillFeeAmount;
}

// Batch names are free text, so (like the other tabs' Batch filters) this
// dropdown is rebuilt from whatever batches actually exist on the
// students list rather than a fixed option set.
function populateFeeFilterOptions() {
  const batchSelect = document.getElementById("feesBatchFilter");
  if (!batchSelect) return;

  const batches = [...new Set(Object.values(window.feeStudentMeta || {}).map(m => m.batch).filter(Boolean))].sort();
  const current = batchSelect.value;
  batchSelect.innerHTML = `<option value="" data-translate="All Batches">${t("All Batches")}</option>` +
    batches.map(b => `<option value="${b}">${b}</option>`).join("");
  if (batches.includes(current)) batchSelect.value = current;

  window.reTranslate?.();
}

function autofillFeeAmount() {
  const select = document.getElementById("studentSelect");
  const chosen = select?.selectedOptions[0];
  if (!chosen) return;

  const amountField = document.getElementById("amount");
  const currencyField = document.getElementById("feeCurrency");

  if (amountField && chosen.dataset.amountDue) {
    amountField.value = chosen.dataset.amountDue;
  }
  if (currencyField && chosen.dataset.currencyDue) {
    currencyField.value = chosen.dataset.currencyDue;
  }
}

// The fee form's HTML only ever had an "amount" input with no currency
// selector — inject one right next to it instead of touching every page
// that might embed this form. Runs once; safe to call again (no-op).
function ensureFeeCurrencyField() {
  if (document.getElementById("feeCurrency")) return;

  const amountInput = document.getElementById("amount");
  if (!amountInput) return;

  const label = document.createElement("label");
  label.setAttribute("for", "feeCurrency");
  label.setAttribute("data-translate", "Currency");
  label.textContent = t("Currency");

  const select = document.createElement("select");
  select.id = "feeCurrency";
  select.innerHTML = `
    <option value="NGN">₦ NGN - Nigerian Naira</option>
    <optgroup label="Africa">
      <option value="GHS">₵ GHS - Ghanaian Cedi</option>
      <option value="ZAR">R ZAR - South African Rand</option>
      <option value="KES">KSh KES - Kenyan Shilling</option>
      <option value="UGX">USh UGX - Ugandan Shilling</option>
      <option value="TZS">TSh TZS - Tanzanian Shilling</option>
      <option value="ZMW">ZK ZMW - Zambian Kwacha</option>
      <option value="ZWG">Z$ ZWG - Zimbabwean Gold (ZiG)</option>
      <option value="EGP">E£ EGP - Egyptian Pound</option>
      <option value="MAD">DH MAD - Moroccan Dirham</option>
      <option value="DZD">DA DZD - Algerian Dinar</option>
      <option value="TND">DT TND - Tunisian Dinar</option>
      <option value="LYD">LD LYD - Libyan Dinar</option>
      <option value="ETB">Br ETB - Ethiopian Birr</option>
      <option value="RWF">FRw RWF - Rwandan Franc</option>
      <option value="XOF">CFA XOF - West African CFA Franc</option>
      <option value="XAF">FCFA XAF - Central African CFA Franc</option>
      <option value="SLE">Le SLE - Sierra Leonean Leone</option>
      <option value="LRD">L$ LRD - Liberian Dollar</option>
      <option value="GMD">D GMD - Gambian Dalasi</option>
      <option value="GNF">FG GNF - Guinean Franc</option>
      <option value="MWK">MK MWK - Malawian Kwacha</option>
      <option value="MZN">MT MZN - Mozambican Metical</option>
      <option value="AOA">Kz AOA - Angolan Kwanza</option>
      <option value="BWP">P BWP - Botswana Pula</option>
      <option value="NAD">N$ NAD - Namibian Dollar</option>
      <option value="SZL">E SZL - Eswatini Lilangeni</option>
      <option value="LSL">L LSL - Lesotho Loti</option>
      <option value="MUR">₨ MUR - Mauritian Rupee</option>
      <option value="SCR">₨ SCR - Seychellois Rupee</option>
      <option value="SOS">Sh SOS - Somali Shilling</option>
      <option value="SDG">£ SDG - Sudanese Pound</option>
      <option value="SSP">£ SSP - South Sudanese Pound</option>
      <option value="DJF">Fdj DJF - Djiboutian Franc</option>
      <option value="ERN">Nfk ERN - Eritrean Nakfa</option>
      <option value="CVE">$ CVE - Cape Verdean Escudo</option>
      <option value="KMF">CF KMF - Comorian Franc</option>
      <option value="MGA">Ar MGA - Malagasy Ariary</option>
      <option value="BIF">FBu BIF - Burundian Franc</option>
      <option value="CDF">FC CDF - Congolese Franc</option>
      <option value="STN">Db STN - São Tomé & Príncipe Dobra</option>
      <option value="MRU">UM MRU - Mauritanian Ouguiya</option>
    </optgroup>
    <optgroup label="International">
      <option value="USD">$ USD - US Dollar</option>
      <option value="EUR">€ EUR - Euro</option>
      <option value="GBP">£ GBP - British Pound</option>
      <option value="CAD">C$ CAD - Canadian Dollar</option>
      <option value="AUD">A$ AUD - Australian Dollar</option>
      <option value="NZD">NZ$ NZD - New Zealand Dollar</option>
      <option value="CHF">Fr CHF - Swiss Franc</option>
      <option value="CNY">¥ CNY - Chinese Yuan</option>
      <option value="JPY">¥ JPY - Japanese Yen</option>
      <option value="INR">₹ INR - Indian Rupee</option>
      <option value="PKR">₨ PKR - Pakistani Rupee</option>
      <option value="BDT">৳ BDT - Bangladeshi Taka</option>
      <option value="AED">د.إ AED - UAE Dirham</option>
      <option value="SAR">﷼ SAR - Saudi Riyal</option>
      <option value="QAR">﷼ QAR - Qatari Riyal</option>
      <option value="TRY">₺ TRY - Turkish Lira</option>
      <option value="ILS">₪ ILS - Israeli Shekel</option>
      <option value="SGD">S$ SGD - Singapore Dollar</option>
      <option value="MYR">RM MYR - Malaysian Ringgit</option>
      <option value="IDR">Rp IDR - Indonesian Rupiah</option>
      <option value="PHP">₱ PHP - Philippine Peso</option>
      <option value="THB">฿ THB - Thai Baht</option>
      <option value="VND">₫ VND - Vietnamese Dong</option>
      <option value="KRW">₩ KRW - South Korean Won</option>
      <option value="HKD">HK$ HKD - Hong Kong Dollar</option>
      <option value="BRL">R$ BRL - Brazilian Real</option>
      <option value="MXN">$ MXN - Mexican Peso</option>
      <option value="SEK">kr SEK - Swedish Krona</option>
      <option value="NOK">kr NOK - Norwegian Krone</option>
      <option value="DKK">kr DKK - Danish Krone</option>
      <option value="PLN">zł PLN - Polish Zloty</option>
    </optgroup>
  `;

  amountInput.insertAdjacentElement("afterend", select);
  amountInput.insertAdjacentElement("afterend", label);
}

async function saveFee() {
  const matric = document.getElementById("studentSelect").value;
  const month = getMonthYear("month", "feeYear");
  const amount = document.getElementById("amount").value;
  const currency = document.getElementById("feeCurrency")?.value || "NGN";

  if (!matric || !month || !amount) {
    alert(t("Fill all fields"));
    return;
  }

  // Editing an existing record keeps its current paid/unpaid status instead
  // of silently resetting it — fixing a typo'd amount shouldn't undo a
  // payment that was already marked paid.
  const status = window.editingFeeStatus || "unpaid";

  const { error } = await db
    .from("student_fee_status")
    .upsert(
      { matric_number: matric, month, amount_due: amount, currency, status },
      { onConflict: "matric_number,month" }
    );

  if (error) {
    console.error(error);
    alert(t("Error saving"));
    return;
  }

  resetFeeForm();
  loadFees();
}

function clearForm() {
  document.getElementById("studentSelect").value = "";
  document.getElementById("month").value = "";
  fillYearSelect("feeYear");
  document.getElementById("amount").value = "";
  const currencyField = document.getElementById("feeCurrency");
  if (currencyField) currencyField.value = "NGN";
}

// Prefills the single-student fee form with an existing record so a typo'd
// amount/currency can be fixed with Save instead of Delete + re-entering.
// Student and Month are locked while editing since together they're the
// record's identity (matric_number+month is the table's unique key) —
// changing either would edit a *different* record instead of this one.
function editFee(matric, month, amount, currency, status) {
  ensureFeeCurrencyField();

  document.getElementById("studentSelect").value = matric;
  document.getElementById("studentSelect").disabled = true;
  setMonthYear("month", "feeYear", month);
  document.getElementById("month").disabled = true;
  document.getElementById("feeYear").disabled = true;
  document.getElementById("amount").value = amount;
  const currencyField = document.getElementById("feeCurrency");
  if (currencyField) currencyField.value = currency || "NGN";

  window.editingFeeKey = { matric, month };
  window.editingFeeStatus = status || "unpaid";

  document.getElementById("saveFeeBtnText").textContent = t("Update Fee");
  document.getElementById("cancelFeeEditBtn").style.display = "";

  document.querySelector(".fee-form")?.scrollIntoView({ behavior: "smooth", block: "center" });
  document.getElementById("amount").focus();
}

function cancelFeeEdit() {
  resetFeeForm();
}

// Shared reset for both a completed Save and an explicit Cancel — clears
// the form, re-enables Student/Month, restores the Save button, and drops
// the edit-in-progress state.
function resetFeeForm() {
  clearForm();
  document.getElementById("studentSelect").disabled = false;
  document.getElementById("month").disabled = false;
  document.getElementById("feeYear").disabled = false;
  document.getElementById("saveFeeBtnText").textContent = t("Save");
  document.getElementById("cancelFeeEditBtn").style.display = "none";
  window.editingFeeKey = null;
  window.editingFeeStatus = null;
}

/* -------------------------------------------------------
   BULK FEE ENTRY — same student_fee_status table as the
   single-student form above, but one Save writes a row for
   every checked student in one request. The single-student
   flow above is untouched for one-off entries.
------------------------------------------------------- */

async function openBulkFeeModal() {
  document.getElementById("bulkFeeMonth").value = "";
  fillYearSelect("bulkFeeYear");
  document.getElementById("bulkFeeAmount").value = "";
  document.getElementById("bulkFeeCurrency").value = "NGN";
  document.getElementById("bulkFeeSearch").value = "";
  document.getElementById("bulkFeeCountryFilter").value = "";
  document.getElementById("bulkFeeLevelFilter").value = "";

  const list = document.getElementById("bulkFeeStudentList");
  list.innerHTML = `<span data-translate="Loading students...">${t("Loading students...")}</span>`;

  openModal("bulkFeeModal");

  let students = window.feeStudentsCache;
  if (!students || students.length === 0) {
    const { data, error } = await db
      .from("students")
      .select("matric_number, fullname, country, level_arabic")
      .order("fullname", { ascending: true });
    if (error) { console.error(error); list.innerHTML = `<span>${t("Failed to load students.")}</span>`; return; }
    students = data || [];
    window.feeStudentsCache = students;
  }

  if (students.length === 0) {
    list.innerHTML = `<span>${t("No students found")}</span>`;
    return;
  }

  list.innerHTML = students.map((s, i) => `
    <label class="bulkFeeStudentRow" data-search="${(s.fullname + " " + s.matric_number).toLowerCase()}"
           data-country="${s.country || ""}" data-level="${s.level_arabic || ""}">
      <input type="checkbox" class="bulkFeeStudentCheckbox" value="${s.matric_number}"
             id="bulkFeeCb${i}" onchange="updateBulkFeeSelectedCount()">
      <span class="bulkFeeStudentInfo">
        <span class="bulkFeeStudentName">${s.fullname}</span>
        <span class="bulkFeeStudentMatric">${s.matric_number}</span>
      </span>
    </label>
  `).join("");

  updateBulkFeeSelectedCount();
}

// Search text + Country + Level all narrow the same list together (AND,
// not OR) — pick a country, then a level, then fine-tune with the name/
// matric search if needed. Any filter left on "All" is ignored.
function filterBulkFeeStudents() {
  const query = document.getElementById("bulkFeeSearch").value.trim().toLowerCase();
  const country = document.getElementById("bulkFeeCountryFilter").value;
  const level = document.getElementById("bulkFeeLevelFilter").value;

  document.querySelectorAll(".bulkFeeStudentRow").forEach(row => {
    const matchesSearch = row.dataset.search.includes(query);
    const matchesCountry = !country || row.dataset.country === country;
    const matchesLevel = !level || row.dataset.level === level;
    row.style.display = (matchesSearch && matchesCountry && matchesLevel) ? "flex" : "none";
  });
}

function toggleAllBulkFeeStudents(checked) {
  // Only affects rows currently visible under the search filter, so
  // "Select All" after a search only selects the matching students.
  document.querySelectorAll(".bulkFeeStudentRow").forEach(row => {
    if (row.style.display === "none") return;
    const cb = row.querySelector(".bulkFeeStudentCheckbox");
    if (cb) cb.checked = checked;
  });
  updateBulkFeeSelectedCount();
}

function updateBulkFeeSelectedCount() {
  const n = document.querySelectorAll(".bulkFeeStudentCheckbox:checked").length;
  const el = document.getElementById("bulkFeeSelectedCount");
  if (el) el.textContent = `${n} ${t("selected")}`;
}

async function bulkSaveFee() {
  const month = getMonthYear("bulkFeeMonth", "bulkFeeYear");
  const amount = document.getElementById("bulkFeeAmount").value;
  const currency = document.getElementById("bulkFeeCurrency")?.value || "NGN";

  const matrics = Array.from(document.querySelectorAll(".bulkFeeStudentCheckbox:checked"))
    .map(cb => cb.value);

  if (!month || !amount) {
    alert(t("Fill all fields"));
    return;
  }
  if (matrics.length === 0) {
    alert(t("Select at least one student"));
    return;
  }

  const btn = document.getElementById("bulkFeeSaveBtn");
  setLoading(btn, true);

  try {
    const rows = matrics.map(matric_number => ({
      matric_number, month, amount_due: amount, currency, status: "unpaid"
    }));

    // One request, one row per selected student — matches the same
    // upsert behavior as the single-student Save above (existing
    // matric+month combo gets its amount/currency updated, not duplicated).
    const { error } = await db
      .from("student_fee_status")
      .upsert(rows, { onConflict: "matric_number,month" });

    if (error) {
      console.error("Bulk fee save error:", error);
      alert(t("Error saving") + ": " + (error.message || t("See console.")));
      return;
    }

    closeModal("bulkFeeModal");
    loadFees();
    showToast(`${t("Fee added for")} ${matrics.length} ${t("student(s)")}`);
  } finally {
    setLoading(btn, false);
  }
}

/* -------------------------------------------------------
   PROMOTE / MOVE STUDENTS — bulk-update level_arabic and/or
   batch for every checked student in one Save. Built for
   cohort promotions (moving a batch to the next level) or
   renaming a batch, without editing rows one by one in the
   Edit Student modal. Reuses the same studentsCache the
   autofill helpers elsewhere in this file already rely on.
------------------------------------------------------- */

async function openPromoteModal() {
  document.getElementById("promoteLevelFilter").value = "";
  document.getElementById("promoteBatchFilter").value = "";
  document.getElementById("promoteSearch").value = "";
  document.getElementById("promoteNewLevel").value = "";
  document.getElementById("promoteNewBatch").value = "";

  const list = document.getElementById("promoteStudentList");
  list.innerHTML = `<span data-translate="Loading students...">${t("Loading students...")}</span>`;

  openModal("promoteStudentsModal");

  const students = await loadStudentsCache();

  if (students.length === 0) {
    list.innerHTML = `<span>${t("No students found")}</span>`;
    return;
  }

  // Populate the batch filter from whatever batches actually exist right
  // now, so admin picks a real current batch instead of retyping one by hand.
  const batchFilter = document.getElementById("promoteBatchFilter");
  const batches = [...new Set(students.map(s => s.batch).filter(Boolean))].sort();
  batchFilter.innerHTML = `<option value="" data-translate="All Batches">${t("All Batches")}</option>` +
    batches.map(b => `<option value="${b}">${b}</option>`).join("");

  list.innerHTML = students.map((s, i) => `
    <label class="bulkFeeStudentRow" data-search="${(s.fullname + " " + s.matric_number).toLowerCase()}"
           data-level="${s.level_arabic || ""}" data-batch="${s.batch || ""}">
      <input type="checkbox" class="promoteStudentCheckbox" value="${s.matric_number}"
             id="promoteCb${i}" onchange="updatePromoteSelectedCount()">
      <span class="bulkFeeStudentInfo">
        <span class="bulkFeeStudentName">${s.fullname}</span>
        <span class="bulkFeeStudentMatric">${s.matric_number} • ${s.level_arabic || "—"} • ${s.batch || "—"}</span>
      </span>
    </label>
  `).join("");

  updatePromoteSelectedCount();
}

// Search text + Level + Batch filters all narrow the same list together
// (AND, not OR). Any filter left on "All" is ignored.
function filterPromoteStudents() {
  const query = document.getElementById("promoteSearch").value.trim().toLowerCase();
  const level = document.getElementById("promoteLevelFilter").value;
  const batch = document.getElementById("promoteBatchFilter").value;

  document.querySelectorAll("#promoteStudentList .bulkFeeStudentRow").forEach(row => {
    const matchesSearch = row.dataset.search.includes(query);
    const matchesLevel = !level || row.dataset.level === level;
    const matchesBatch = !batch || row.dataset.batch === batch;
    row.style.display = (matchesSearch && matchesLevel && matchesBatch) ? "flex" : "none";
  });
}

function toggleAllPromoteStudents(checked) {
  // Only affects rows currently visible under the filters, so "Select All"
  // after filtering to Level = Beginner only selects that cohort.
  document.querySelectorAll("#promoteStudentList .bulkFeeStudentRow").forEach(row => {
    if (row.style.display === "none") return;
    const cb = row.querySelector(".promoteStudentCheckbox");
    if (cb) cb.checked = checked;
  });
  updatePromoteSelectedCount();
}

function updatePromoteSelectedCount() {
  const n = document.querySelectorAll(".promoteStudentCheckbox:checked").length;
  const el = document.getElementById("promoteSelectedCount");
  if (el) el.textContent = `${n} ${t("selected")}`;
}

async function promoteSaveStudents() {
  const newLevel = document.getElementById("promoteNewLevel").value;
  const newBatch = document.getElementById("promoteNewBatch").value.trim();

  const matrics = Array.from(document.querySelectorAll(".promoteStudentCheckbox:checked"))
    .map(cb => cb.value);

  if (!newLevel && !newBatch) {
    alert(t("Set a New Level and/or a New Batch"));
    return;
  }
  if (matrics.length === 0) {
    alert(t("Select at least one student"));
    return;
  }

  const changeDesc = [newLevel && `Level → ${newLevel}`, newBatch && `Batch → ${newBatch}`]
    .filter(Boolean).join(", ");
  if (!confirm(`${t("Update")} ${matrics.length} ${t("student(s)")}: ${changeDesc}?`)) return;

  const btn = document.getElementById("promoteSaveBtn");
  setLoading(btn, true);

  try {
    const updateData = {};
    if (newLevel) updateData.level_arabic = newLevel;
    if (newBatch) updateData.batch = newBatch;

    const { error } = await db
      .from("students")
      .update(updateData)
      .in("matric_number", matrics);

    if (error) {
      console.error("Promote students error:", error);
      alert(t("Error saving") + ": " + (error.message || t("See console.")));
      return;
    }

    // Keep the in-memory cache accurate so reopening this modal (or any
    // other dropdown reading studentsCache) reflects the move right away,
    // instead of showing stale values until a full page reload.
    studentsCache.forEach(s => {
      if (matrics.includes(s.matric_number)) {
        if (newLevel) s.level_arabic = newLevel;
        if (newBatch) s.batch = newBatch;
      }
    });

    closeModal("promoteStudentsModal");
    loadStudents();
    showToast(`${t("Updated")} ${matrics.length} ${t("student(s)")}`);
  } finally {
    setLoading(btn, false);
  }
}

/* -------------------------------------------------------
   BULK REGISTER STUDENTS — register many students into one
   course in a single Save, filtered by level/batch exactly like
   Promote Students. Each student is registered with their OWN
   current level + batch (same snapshot the student page takes).
   Section defaults to "Auto": each student gets the section that
   matches their batch (else an all-batches section), or the admin
   can force one specific section for everybody selected.
------------------------------------------------------- */
let brSections = [];            // sections of the currently chosen course
let brRegisteredSet = new Set(); // matrics already registered for that course
let brCourseLevels = [];        // levels the chosen course is tagged for

async function scGetCourses() {
  if (scAllCourses) return scAllCourses;

  const { data, error } = await db
    .from("courses")
    .select("id, course_name, level")
    .eq("deleted", false)
    .order("course_name");
  if (error) { console.error("scGetCourses error:", error); return []; }

  const courses = data || [];
  const ids = courses.map(c => c.id);

  // Real tagged levels live in course_levels (courses.level only holds
  // the first one picked), same source the student registration page uses.
  const levelsByCourse = {};
  if (ids.length) {
    const { data: lvlRows, error: lvlErr } = await db
      .from("course_levels").select("course_id, level").in("course_id", ids);
    if (lvlErr) console.error("scGetCourses levels error:", lvlErr);
    (lvlRows || []).forEach(r => { (levelsByCourse[r.course_id] ||= []).push(r.level); });
  }

  const sectionBatches = await fetchSectionBatchesByCourse(ids);

  scAllCourses = courses.map(c => {
    const levels = levelsByCourse[c.id] || (c.level ? [c.level] : []);
    return {
      id: c.id,
      course_name: c.course_name,
      levels,
      label: `${c.course_name}${levels.length ? " — " + levels.join(", ") : ""}${batchLabelFor(c.id, sectionBatches)}`
    };
  });
  return scAllCourses;
}

async function openBulkRegisterModal() {
  if (!scCanManage()) { alert(t("Manage Your Office")); return; }

  ["bulkRegLevelFilter", "bulkRegBatchFilter", "bulkRegSearch"].forEach(id => {
    document.getElementById(id).value = "";
  });
  brSections = [];
  brRegisteredSet = new Set();
  brCourseLevels = [];

  const lockEl = document.getElementById("bulkRegLockNotice");
  if (lockEl) {
    if (window.registrationLocked) {
      lockEl.textContent = "🔒 " + t("Student registration is currently locked. You can still register students on their behalf.");
      lockEl.style.display = "";
    } else {
      lockEl.style.display = "none";
    }
  }

  const list = document.getElementById("bulkRegStudentList");
  list.innerHTML = `<span>${t("Loading students...")}</span>`;

  openModal("bulkRegisterModal");

  const [courses, students] = await Promise.all([scGetCourses(), loadStudentsCache()]);

  const courseSel = document.getElementById("bulkRegCourse");
  courseSel.innerHTML = `<option value="">${t("Select Course")}</option>` +
    courses.map(c => `<option value="${c.id}">${scEscape(c.label)}</option>`).join("");

  const secSel = document.getElementById("bulkRegSection");
  secSel.innerHTML = `<option value="">${t("Select Course First")}</option>`;
  secSel.disabled = true;

  if (!students.length) {
    list.innerHTML = `<span>${t("No students found")}</span>`;
    return;
  }

  const batches = [...new Set(students.map(s => s.batch).filter(Boolean))].sort();
  document.getElementById("bulkRegBatchFilter").innerHTML =
    `<option value="">${t("All Batches")}</option>` +
    batches.map(b => `<option value="${scEscape(b)}">${scEscape(b)}</option>`).join("");

  list.innerHTML = students.map((s, i) => `
    <label class="bulkFeeStudentRow" data-matric="${scEscape(s.matric_number)}"
           data-search="${scEscape((s.fullname + " " + s.matric_number).toLowerCase())}"
           data-level="${scEscape(s.level_arabic || "")}" data-batch="${scEscape(s.batch || "")}">
      <input type="checkbox" class="bulkRegStudentCheckbox" value="${scEscape(s.matric_number)}"
             id="bulkRegCb${i}" onchange="updateBulkRegSelectedCount()">
      <span class="bulkFeeStudentInfo">
        <span class="bulkFeeStudentName">${scEscape(s.fullname)}<span class="br-tag"></span></span>
        <span class="bulkFeeStudentMatric">${scEscape(s.matric_number)} • ${scEscape(s.level_arabic || "—")} • ${scEscape(s.batch || "—")}</span>
      </span>
    </label>
  `).join("");

  updateBulkRegSelectedCount();
}

// Course picked: load its sections, its tagged levels, and who is already in it.
async function onBulkRegCourseChange() {
  const courseId = document.getElementById("bulkRegCourse").value;
  const secSel = document.getElementById("bulkRegSection");

  brSections = [];
  brRegisteredSet = new Set();
  brCourseLevels = [];

  if (!courseId) {
    secSel.innerHTML = `<option value="">${t("Select Course First")}</option>`;
    secSel.disabled = true;
    brMarkRegisteredRows();
    return;
  }

  secSel.disabled = true;
  secSel.innerHTML = `<option value="">${t("Loading...")}</option>`;

  const [secRes, regRes] = await Promise.all([
    db.from("course_sections").select("id, instructor, batch").eq("course_id", courseId),
    db.from("course_registrations").select("matric_number").eq("course_id", courseId)
  ]);

  if (secRes.error) console.error("Bulk reg sections error:", secRes.error);
  if (regRes.error) console.error("Bulk reg existing registrations error:", regRes.error);

  brSections = secRes.data || [];
  brRegisteredSet = new Set((regRes.data || []).map(r => r.matric_number));
  brCourseLevels = (scAllCourses || []).find(c => String(c.id) === String(courseId))?.levels || [];

  secSel.innerHTML =
    `<option value="__auto__">${t("Auto — match each student's batch")}</option>` +
    brSections.map(s =>
      `<option value="${s.id}">${scEscape(s.instructor || t("No instructor"))} — ${scEscape(s.batch || t("All Batches"))}</option>`
    ).join("");
  secSel.disabled = false;
  secSel.value = "__auto__";

  brMarkRegisteredRows();
}

// Grey out + untick students already in the chosen course.
function brMarkRegisteredRows() {
  document.querySelectorAll("#bulkRegStudentList .bulkFeeStudentRow").forEach(row => {
    const cb = row.querySelector(".bulkRegStudentCheckbox");
    const tag = row.querySelector(".br-tag");
    const already = brRegisteredSet.has(row.dataset.matric);
    row.classList.toggle("br-registered", already);
    cb.disabled = already;
    if (already) cb.checked = false;
    if (tag) tag.textContent = already ? ` ✓ ${t("already registered")}` : "";
  });
  updateBulkRegSelectedCount();
}

function filterBulkRegStudents() {
  const query = document.getElementById("bulkRegSearch").value.trim().toLowerCase();
  const level = document.getElementById("bulkRegLevelFilter").value;
  const batch = document.getElementById("bulkRegBatchFilter").value;

  document.querySelectorAll("#bulkRegStudentList .bulkFeeStudentRow").forEach(row => {
    const ok = row.dataset.search.includes(query) &&
      (!level || row.dataset.level === level) &&
      (!batch || row.dataset.batch === batch);
    row.style.display = ok ? "flex" : "none";
  });
}

function toggleAllBulkRegStudents(checked) {
  // Only visible, not-yet-registered rows
  document.querySelectorAll("#bulkRegStudentList .bulkFeeStudentRow").forEach(row => {
    if (row.style.display === "none") return;
    const cb = row.querySelector(".bulkRegStudentCheckbox");
    if (cb && !cb.disabled) cb.checked = checked;
  });
  updateBulkRegSelectedCount();
}

function updateBulkRegSelectedCount() {
  const n = document.querySelectorAll(".bulkRegStudentCheckbox:checked").length;
  const el = document.getElementById("bulkRegSelectedCount");
  if (el) el.textContent = `${n} ${t("selected")}`;
}

async function bulkRegisterStudents() {
  if (!scCanManage()) { alert(t("Manage Your Office")); return; }

  const courseId = document.getElementById("bulkRegCourse").value;
  const sectionChoice = document.getElementById("bulkRegSection").value;
  if (!courseId) { alert(t("Select a course")); return; }

  const matrics = Array.from(document.querySelectorAll(".bulkRegStudentCheckbox:checked"))
    .map(cb => cb.value);
  if (!matrics.length) { alert(t("Select at least one student")); return; }

  const byMatric = {};
  (studentsCache || []).forEach(s => { byMatric[s.matric_number] = s; });

  // Resolve each student's section + build rows
  function sectionFor(student) {
    if (sectionChoice && sectionChoice !== "__auto__") return sectionChoice;
    if (!brSections.length) return null;
    const exact = brSections.find(s => s.batch && s.batch === student.batch);
    if (exact) return exact.id;
    const open = brSections.find(s => !s.batch);
    return open ? open.id : null;
  }

  const rows = matrics.map(m => {
    const s = byMatric[m] || {};
    return {
      matric_number: m,
      course_id: courseId,
      level: s.level_arabic || null,
      batch: s.batch || null,
      section_id: sectionFor(s)
    };
  });

  // Soft warnings — admin may override either, so they only inform the confirm.
  const levelMismatch = brCourseLevels.length
    ? rows.filter(r => r.level && !brCourseLevels.includes(r.level)).length : 0;
  const noSection = brSections.length ? rows.filter(r => !r.section_id).length : 0;

  const courseLabel = (scAllCourses || []).find(c => String(c.id) === String(courseId))?.label || "";
  let msg = `${t("Register")} ${rows.length} ${t("student(s)")} ${t("in")} "${courseLabel}"?`;
  if (levelMismatch) msg += `\n\n⚠️ ${levelMismatch} ${t("selected student(s) are at a level this course is not tagged for.")}`;
  if (noSection) msg += `\n⚠️ ${noSection} ${t("student(s) have no matching section and will be registered without one.")}`;
  if (!confirm(msg)) return;

  const btn = document.getElementById("bulkRegSaveBtn");
  setLoading(btn, true);

  try {
    let done = 0;
    const failed = [];

    // One request for the whole batch; if anything in it is rejected
    // (duplicate race, trigger), fall back to row-by-row so one bad row
    // doesn't sink everyone else.
    const { error } = await db.from("course_registrations").insert(rows);

    if (!error) {
      done = rows.length;
    } else {
      console.warn("Bulk insert failed, retrying one by one:", error);
      for (const row of rows) {
        const { error: rowErr } = await db.from("course_registrations").insert([row]);
        if (!rowErr || rowErr.code === "23505") {
          done++;
        } else {
          failed.push({ matric: row.matric_number, message: rowErr.message });
        }
      }
    }

    if (failed.length) {
      console.error("Bulk register failures:", failed);
      alert(`${t("Registered")} ${done}. ${t("Failed")}: ${failed.length}\n\n` +
        failed.slice(0, 5).map(f => `${f.matric}: ${f.message}`).join("\n") +
        (failed.length > 5 ? "\n…" : ""));
    } else {
      showToast(`${t("Registered")} ${done} ${t("student(s)")} ✅`);
      closeModal("bulkRegisterModal");
    }

    // Refresh "already registered" state if the modal is still open
    if (failed.length) await onBulkRegCourseChange();
  } catch (e) {
    console.error("bulkRegisterStudents exception:", e);
    alert(t("Error: ") + e.message);
  } finally {
    setLoading(btn, false);
  }
}

/* -------------------------------------------------------
   STUDENT NOTIFICATIONS TAB (tab-notifications)
   Lists rows from the "notifications" table (server-side paged),
   lets the admin edit title / message / type, and soft-delete
   (deleted = true) with undo + Trash Bin restore.
   Primary key is (id, matric_number), so every write matches both.

   Messages are usually stored as JSON -- {"key":"PAYMENT_RECORDED",
   "data":{...}} -- and rendered with tmpl() (translate.js), exactly
   like the student dashboard does. The same rendering is used here.
------------------------------------------------------- */
const NOTIF_PAGE_SIZE = 25;
const notifState = { page: 0, total: 0, rows: [], selected: new Set(), wired: false, editing: null, loading: false };

function notifEsc(v) {
  return String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function notifShort(v, n) {
  const s = String(v == null ? "" : v);
  return s.length > n ? s.slice(0, n).trimEnd() + "…" : s;
}

// {"key":..., "data":{...}} -> { key, data }   |   plain text -> null
function notifParse(message) {
  try {
    const p = JSON.parse(message);
    if (p && typeof p === "object" && p.key) {
      return { key: p.key, data: (p.data && typeof p.data === "object") ? p.data : {} };
    }
  } catch (e) { /* plain text */ }
  return null;
}

// Same logic as renderMessage() in the student dashboard
function notifRenderMessage(message) {
  const p = notifParse(message);
  if (!p) return String(message == null ? "" : message);

  const data = { ...p.data };
  if (typeof data.level === "string" && typeof t === "function") data.level = t(data.level);
  if (data.amount !== undefined && typeof formatMoney === "function") {
    const raw = typeof data.amount === "string" ? data.amount.replace(/,/g, "") : data.amount;
    data.amount = formatMoney(raw, data.currency || "NGN");
  }
  try {
    if (typeof tmpl === "function") {
      const out = tmpl(p.key, data);
      if (out && out !== p.key) return out;
    }
  } catch (e) { console.warn("tmpl failed for", p.key, e); }

  // Fallback: no template found -- show the key and its values instead of raw JSON
  const vals = Object.entries(p.data).map(([k, v]) => `${k}: ${v}`).join(", ");
  return vals ? `${p.key} (${vals})` : p.key;
}

async function loadNotificationsTab() {
  if (!notifState.wired) {
    notifState.wired = true;
    let timer = null;
    document.getElementById("searchNotifications")?.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(reloadNotifications, 350);
    });
    document.getElementById("notifTypeFilter")?.addEventListener("change", reloadNotifications);
  }
  await loadNotificationTypes();
  await reloadNotifications();
}

async function loadNotificationTypes() {
  try {
    const { data } = await db
      .from("notifications")
      .select("type")
      .or("deleted.eq.false,deleted.is.null")
      .not("type", "is", null)
      .limit(1000);
    const types = [...new Set((data || []).map(r => r.type).filter(Boolean))].sort();

    const sel = document.getElementById("notifTypeFilter");
    if (sel) {
      const current = sel.value;
      sel.innerHTML = `<option value="">${t("All Types")}</option>` +
        types.map(x => `<option value="${notifEsc(x)}">${notifEsc(x)}</option>`).join("");
      sel.value = types.includes(current) ? current : "";
    }
    const dl = document.getElementById("notifTypeList");
    if (dl) dl.innerHTML = [...new Set([...NOTIF_DEFAULT_TYPES, ...types])].map(x => `<option value="${notifEsc(x)}"></option>`).join("");
  } catch (e) {
    console.error("loadNotificationTypes error:", e);
  }
}

async function reloadNotifications() {
  notifState.page = 0;
  notifState.rows = [];
  notifState.selected.clear();
  await fetchNotificationsPage();
}
// Kept as a stable name for the Trash Bin restore hook
const loadNotificationsList = reloadNotifications;

async function loadMoreNotifications() {
  notifState.page += 1;
  await fetchNotificationsPage();
}

async function fetchNotificationsPage() {
  if (notifState.loading) return;
  notifState.loading = true;

  const tbody = document.getElementById("notifications-body");
  if (!tbody) { notifState.loading = false; return; }

  if (notifState.page === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-row">
      <i class="fa-solid fa-spinner fa-spin"></i> ${t("Loading notifications...")}
    </td></tr>`;
  }

  try {
    const typeFilter = document.getElementById("notifTypeFilter")?.value || "";
    const rawSearch = (document.getElementById("searchNotifications")?.value || "").trim();
    // Strip characters that would break PostgREST's or()/in() syntax
    const term = rawSearch.replace(/[,()%*\\"]/g, " ").replace(/\s+/g, " ").trim();

    let query = db
      .from("notifications")
      .select("*", { count: "exact" })
      .or("deleted.eq.false,deleted.is.null")
      .order("created_at", { ascending: false });

    if (typeFilter) query = query.eq("type", typeFilter);

    if (term) {
      // Match student by name too (notifications only store the matric number)
      const students = await loadStudentsCache();
      const lower = term.toLowerCase();
      const matrics = (students || [])
        .filter(s => (s.fullname || "").toLowerCase().includes(lower))
        .map(s => String(s.matric_number || "").replace(/"/g, ""))
        .filter(Boolean)
        .slice(0, 60);

      const parts = [
        `title.ilike.%${term}%`,
        `message.ilike.%${term}%`,
        `matric_number.ilike.%${term}%`
      ];
      if (matrics.length) parts.push(`matric_number.in.(${matrics.map(m => `"${m}"`).join(",")})`);
      query = query.or(parts.join(","));
    }

    const from = notifState.page * NOTIF_PAGE_SIZE;
    query = query.range(from, from + NOTIF_PAGE_SIZE - 1);

    const { data, error, count } = await query;
    if (error) throw error;

    notifState.total = count || 0;
    notifState.rows = notifState.rows.concat(data || []);
    renderNotificationsTable();
  } catch (e) {
    console.error("fetchNotificationsPage error:", e);
    if (notifState.page === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-row" style="color:red;">${t("Failed to load notifications.")}</td></tr>`;
    } else {
      notifState.page -= 1;
      alert(t("Failed to load notifications."));
    }
  } finally {
    notifState.loading = false;
  }
}

async function renderNotificationsTable() {
  const tbody = document.getElementById("notifications-body");
  if (!tbody) return;

  const summary = document.getElementById("notifSummaryBar");
  const moreBtn = document.getElementById("notifLoadMoreBtn");

  if (!notifState.rows.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-row">${t("No notifications yet")}</td></tr>`;
    if (summary) summary.textContent = "";
    if (moreBtn) moreBtn.style.display = "none";
    updateNotifSelectionUI();
    return;
  }

  const students = await loadStudentsCache();
  const nameMap = {};
  (students || []).forEach(s => { nameMap[s.matric_number] = s.fullname; });

  tbody.innerHTML = notifState.rows.map(n => {
    const text = notifRenderMessage(n.message);
    return `
    <tr>
      <td><input type="checkbox" class="notif-check" ${notifState.selected.has(n.id) ? "checked" : ""}
                 onchange="toggleNotificationSelected('${n.id}', this.checked)"></td>
      <td>${notifEsc(nameMap[n.matric_number] || "—")}<br><span style="color:#888;font-size:12px;">${notifEsc(n.matric_number)}</span></td>
      <td><strong>${notifEsc(n.title)}</strong></td>
      <td class="notif-msg-cell" title="${notifEsc(text)}">${notifEsc(notifShort(text, 220))}</td>
      <td>${n.type ? `<span class="notif-badge">${notifEsc(n.type)}</span>` : "—"}</td>
      <td>${formatDate(n.created_at)}</td>
      <td>
        <div class="table-row-actions">
          <button class="btn btn-edit btn-small" onclick="editNotification('${n.id}')">${t("Edit")}</button>
          <button class="btn btn-delete btn-small" onclick="deleteNotification('${n.id}')">${t("Delete")}</button>
        </div>
      </td>
    </tr>`;
  }).join("");

  if (summary) summary.textContent = `${t("Showing")} ${notifState.rows.length} ${t("of")} ${notifState.total}`;
  if (moreBtn) moreBtn.style.display = notifState.rows.length < notifState.total ? "" : "none";
  updateNotifSelectionUI();
}

/* ---------- notification type (category) ---------- */
// The "type" column is a short category used for filtering in the Notifications tab.
const NOTIF_DEFAULT_TYPES = ["payment", "grade", "schedule", "certificate", "account", "announcement", "reminder", "general"];

// Works out the category from the message key (preferred) or the title/text.
// Used for every automatic notification and for "Auto-fill empty types".
function inferNotificationType(title, message) {
  const p = notifParse(message);
  const key = p ? String(p.key).toUpperCase() : "";
  if (key.startsWith("PAYMENT_")) return "payment";
  if (key.startsWith("GRADE_")) return "grade";
  if (key.startsWith("CLASS_") || key.startsWith("SCHEDULE_")) return "schedule";
  if (key.startsWith("CERTIFICATE_")) return "certificate";

  const s = (String(title || "") + " " + (p ? "" : String(message || ""))).toLowerCase();
  if (/payment|fee|receipt|دفع|سداد/.test(s)) return "payment";
  if (/grade|result|score|درجة|نتيج/.test(s)) return "grade";
  if (/class|schedule|timetable|جدول|حصة/.test(s)) return "schedule";
  if (/certificate|شهادة/.test(s)) return "certificate";
  if (/password|account|login|كلمة المرور|حساب/.test(s)) return "account";
  return "general";
}

async function fillEmptyNotificationTypes() {
  if (!confirm(t("Fill the empty Type column automatically, based on each message? Types that are already set are not changed."))) return;

  const btn = document.getElementById("notifFillTypesBtn");
  setLoading(btn, true);
  let total = 0;

  try {
    for (let round = 0; round < 60; round++) {
      const { data, error } = await db
        .from("notifications")
        .select("id,title,message")
        .is("type", null)
        .range(0, 999);
      if (error) throw error;
      if (!data || !data.length) break;

      const groups = {};
      data.forEach(r => {
        const ty = inferNotificationType(r.title, r.message);
        (groups[ty] = groups[ty] || []).push(r.id);
      });

      let updated = 0;
      for (const [ty, ids] of Object.entries(groups)) {
        for (let i = 0; i < ids.length; i += 200) {
          const { data: upd, error: e2 } = await db
            .from("notifications")
            .update({ type: ty })
            .in("id", ids.slice(i, i + 200))
            .select("id");
          if (e2) throw e2;
          updated += (upd || []).length;
        }
      }
      if (!updated) {
        alert(t("Nothing was updated — check your Supabase RLS UPDATE policy for this table."));
        break;
      }
      total += updated;
      if (data.length < 1000) break;
    }

    showToast(total ? `${total} ${t("notification(s) updated ✅")}` : t("No empty types found"));
    await loadNotificationTypes();
    await reloadNotifications();
  } catch (e) {
    console.error("fillEmptyNotificationTypes error:", e);
    alert(t("Failed to update notification. See console."));
  } finally {
    setLoading(btn, false);
  }
}

/* ---------- send a custom notification ---------- */
const sendNotifState = { students: [] };

function notifResolveStudent(input) {
  const v = String(input || "").trim().toLowerCase();
  if (!v) return null;
  const list = sendNotifState.students;
  const exact = list.find(s => `${s.fullname} (${s.matric_number})`.toLowerCase() === v)
             || list.find(s => String(s.matric_number).toLowerCase() === v);
  if (exact) return exact;
  const byName = list.filter(s => String(s.fullname || "").toLowerCase() === v);
  return byName.length === 1 ? byName[0] : null;
}

function notifSendRecipients() {
  const audience = document.getElementById("sendNotifAudience").value;
  const all = sendNotifState.students;
  if (audience === "all") return all;
  if (audience === "group") {
    const level = document.getElementById("sendNotifLevel").value;
    const batch = document.getElementById("sendNotifBatch").value;
    return all.filter(s => (!level || s.level_arabic === level) && (!batch || s.batch === batch));
  }
  const one = notifResolveStudent(document.getElementById("sendNotifStudent").value);
  return one ? [one] : [];
}

function notifAudienceChanged() {
  const audience = document.getElementById("sendNotifAudience").value;
  document.getElementById("sendNotifOneRow").style.display = audience === "one" ? "" : "none";
  document.getElementById("sendNotifGroupRow").style.display = audience === "group" ? "" : "none";
  notifUpdateRecipientInfo();
}

function notifUpdateRecipientInfo() {
  const el = document.getElementById("sendNotifRecipientInfo");
  if (!el) return;
  const audience = document.getElementById("sendNotifAudience").value;
  const list = notifSendRecipients();
  if (audience === "one") {
    const typed = document.getElementById("sendNotifStudent").value.trim();
    el.textContent = !typed ? "" : list.length ? `✔ ${list[0].fullname} (${list[0].matric_number})` : t("Student not found");
    return;
  }
  el.textContent = `${t("This will be sent to")} ${list.length} ${t("student(s)")}`;
}

async function openSendNotificationModal() {
  openModal("sendNotificationModal");

  const students = await loadStudentsCache();
  sendNotifState.students = students || [];

  const levels = [...new Set(sendNotifState.students.map(s => s.level_arabic).filter(Boolean))].sort();
  const batches = [...new Set(sendNotifState.students.map(s => s.batch).filter(Boolean))].sort();
  document.getElementById("sendNotifLevel").innerHTML =
    `<option value="">${t("All Levels")}</option>` + levels.map(l => `<option value="${notifEsc(l)}">${notifEsc(l)}</option>`).join("");
  document.getElementById("sendNotifBatch").innerHTML =
    `<option value="">${t("All Batches")}</option>` + batches.map(b => `<option value="${notifEsc(b)}">${notifEsc(b)}</option>`).join("");
  document.getElementById("sendNotifStudentList").innerHTML =
    sendNotifState.students.map(s => `<option value="${notifEsc(s.fullname)} (${notifEsc(s.matric_number)})"></option>`).join("");

  document.getElementById("sendNotifAudience").value = "one";
  document.getElementById("sendNotifStudent").value = "";
  document.getElementById("sendNotifTitle").value = "";
  document.getElementById("sendNotifMessage").value = "";
  document.getElementById("sendNotifType").value = "announcement";
  notifAudienceChanged();
}

async function sendCustomNotification() {
  const title = document.getElementById("sendNotifTitle").value.trim();
  const message = document.getElementById("sendNotifMessage").value.trim();
  const type = document.getElementById("sendNotifType").value.trim() || "general";

  if (!title) { alert(t("Title is required")); return; }
  if (!message) { alert(t("Message is required")); return; }
  // A message that is valid JSON (e.g. just "123") would be misread by the student dashboard
  try { JSON.parse(message); alert(t("Please write a real message, not just a number or code.")); return; } catch (e) { /* plain text: fine */ }

  const recipients = notifSendRecipients();
  if (!recipients.length) { alert(t("No students match.")); return; }
  if (recipients.length > 1 &&
      !confirm(`${t("Send to")} ${recipients.length} ${t("student(s)")}?`)) return;

  const btn = document.getElementById("sendNotificationBtn");
  setLoading(btn, true);

  try {
    const now = new Date().toISOString();
    const rows = recipients.map(s => ({
      matric_number: s.matric_number, title, message, type, created_at: now
    }));
    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await db.from("notifications").insert(rows.slice(i, i + 200));
      if (error) throw error;
    }

    closeModal("sendNotificationModal");
    showToast(`${t("Sent to")} ${rows.length} ${t("student(s)")} ✅`);
    await loadNotificationTypes();
    await reloadNotifications();
  } catch (e) {
    console.error("sendCustomNotification error:", e);
    alert(t("Failed to send notifications. See console."));
  } finally {
    setLoading(btn, false);
  }
}

/* ---------- selection ---------- */
function toggleNotificationSelected(id, checked) {
  if (checked) notifState.selected.add(id); else notifState.selected.delete(id);
  updateNotifSelectionUI();
}
function toggleSelectAllNotifications(checked) {
  notifState.selected.clear();
  if (checked) notifState.rows.forEach(n => notifState.selected.add(n.id));
  document.querySelectorAll("#notifications-body .notif-check").forEach(cb => { cb.checked = checked; });
  updateNotifSelectionUI();
}
function updateNotifSelectionUI() {
  const n = notifState.selected.size;
  const btn = document.getElementById("notifBulkDeleteBtn");
  const cnt = document.getElementById("notifSelectedCount");
  const all = document.getElementById("notifSelectAll");
  if (cnt) cnt.textContent = n;
  if (btn) btn.style.display = n ? "" : "none";
  if (all) all.checked = notifState.rows.length > 0 && n === notifState.rows.length;
}

/* ---------- edit ---------- */
// Templated messages: the admin edits the *values* (amount, month, course...)
// and the key stays, so the message keeps translating for the student.
function notifCollectData() {
  const out = {};
  document.querySelectorAll("#notifEditFields [data-key]").forEach(inp => {
    const k = inp.dataset.key;
    const kind = inp.dataset.kind;
    const v = inp.value;
    if (kind === "number") {
      const num = Number(String(v).replace(/,/g, ""));
      out[k] = (v.trim() !== "" && Number.isFinite(num)) ? num : v;
    } else if (kind === "boolean") {
      out[k] = v.trim().toLowerCase() === "true";
    } else if (kind === "object") {
      try { out[k] = JSON.parse(v); } catch (e) { out[k] = v; }
    } else {
      out[k] = v;
    }
  });
  return out;
}

function notifUpdatePreview() {
  const ed = notifState.editing;
  const el = document.getElementById("notifEditPreview");
  if (!ed || !el || ed.mode !== "template") return;
  el.textContent = notifRenderMessage(JSON.stringify({ key: ed.key, data: notifCollectData() }));
}

function notifSwitchToPlain() {
  const ed = notifState.editing;
  if (!ed) return;
  if (!confirm(t("Replace this with plain text? It will no longer be translated for the student."))) return;
  document.getElementById("notifEditMessage").value = document.getElementById("notifEditPreview").textContent;
  document.getElementById("notifEditTemplateBox").style.display = "none";
  document.getElementById("notifEditMessage").style.display = "";
  ed.mode = "plain";
}

async function editNotification(id) {
  const n = notifState.rows.find(r => r.id === id);
  if (!n) return;

  const parsed = notifParse(n.message);
  notifState.editing = {
    id: n.id,
    matric_number: n.matric_number,
    key: parsed ? parsed.key : null,
    mode: parsed ? "template" : "plain"
  };

  openModal("notificationModal");   // resets + enables fields

  const students = await loadStudentsCache();
  const studentName = (students || []).find(s => s.matric_number === n.matric_number)?.fullname;
  document.getElementById("notifEditStudent").value = studentName ? `${studentName} (${n.matric_number})` : n.matric_number;
  document.getElementById("notifEditTitle").value = n.title || "";
  document.getElementById("notifEditType").value = n.type || "";

  const tplBox = document.getElementById("notifEditTemplateBox");
  const plain = document.getElementById("notifEditMessage");

  if (parsed) {
    tplBox.style.display = "";
    plain.style.display = "none";
    plain.value = "";
    document.getElementById("notifEditFields").innerHTML = Object.entries(parsed.data).map(([k, v]) => {
      const kind = (v !== null && typeof v === "object") ? "object" : typeof v === "number" ? "number" : typeof v === "boolean" ? "boolean" : "string";
      const val = kind === "object" ? JSON.stringify(v) : String(v == null ? "" : v);
      return `
        <div class="notif-tpl-field">
          <label>${notifEsc(k)}</label>
          <input type="text" data-key="${notifEsc(k)}" data-kind="${kind}" value="${notifEsc(val)}" oninput="notifUpdatePreview()">
        </div>`;
    }).join("") || `<p style="color:#888;font-size:13px;margin:6px 0;">${t("This message has no editable values.")}</p>`;
    notifUpdatePreview();
  } else {
    tplBox.style.display = "none";
    plain.style.display = "";
    plain.value = n.message || "";
  }
}

async function saveNotificationEdit() {
  const ed = notifState.editing;
  if (!ed) return;

  const title = document.getElementById("notifEditTitle").value.trim();
  const type = document.getElementById("notifEditType").value.trim();
  if (!title) { alert(t("Title is required")); return; }

  let message;
  if (ed.mode === "template") {
    message = JSON.stringify({ key: ed.key, data: notifCollectData() });
  } else {
    message = document.getElementById("notifEditMessage").value.trim();
    if (!message) { alert(t("Message is required")); return; }
  }

  const btn = document.getElementById("saveNotificationBtn");
  setLoading(btn, true);

  try {
    const { data, error } = await db
      .from("notifications")
      .update({ title, message, type: type || null })
      .eq("id", ed.id)
      .eq("matric_number", ed.matric_number)
      .select();

    if (error) throw error;
    if (!data || data.length === 0) {
      alert(t("Nothing was updated — check your Supabase RLS UPDATE policy for this table."));
      return;
    }

    const idx = notifState.rows.findIndex(r => r.id === ed.id);
    if (idx !== -1) notifState.rows[idx] = { ...notifState.rows[idx], ...data[0] };

    closeModal("notificationModal");
    notifState.editing = null;
    showToast(t("Notification updated ✅"));
    renderNotificationsTable();
    loadNotificationTypes();
  } catch (e) {
    console.error("saveNotificationEdit error:", e);
    alert(t("Failed to update notification. See console."));
  } finally {
    setLoading(btn, false);
  }
}

/* ---------- delete (soft, undoable) ---------- */
function deleteNotification(id) {
  const n = notifState.rows.find(r => r.id === id);
  if (!n) return;
  softDelete({
    table: "notifications",
    match: { id: n.id, matric_number: n.matric_number },
    label: t("notification"),
    reloadFn: () => reloadNotifications()
  });
}

async function deleteSelectedNotifications() {
  const ids = [...notifState.selected];
  if (!ids.length) return;
  if (!confirm(`${t("Delete")} ${ids.length} ${t("notification(s)?")} ${t("You can restore them from the Trash Bin.")}`)) return;

  try {
    const { data, error } = await db
      .from("notifications")
      .update({ deleted: true })
      .in("id", ids)
      .select();

    if (error) throw error;
    if (!data || data.length === 0) {
      alert(t("Nothing was deleted — check your Supabase RLS UPDATE policy for this table."));
      return;
    }

    showToast(`${data.length} ${t("notification(s) deleted 🗑️")}`);
    reloadNotifications();
  } catch (e) {
    console.error("deleteSelectedNotifications error:", e);
    alert(t("Failed to delete. See console."));
  }
}

async function toggleStatus(matric, month, currentStatus) {
  const newStatus = currentStatus === "paid" ? "unpaid" : "paid";
  await db
    .from("student_fee_status")
    .update({ status: newStatus })
    .eq("matric_number", matric)
    .eq("month", month);
  loadFees();
}

// NOTE: Delete / Permanent Delete for fee records is now handled by the
// generic softDelete()/permanentDelete() helpers — see DELETE ACTIONS
// section (window.deleteFee / window.permanentDeleteFee).

function filterFees() {
  const query = document.getElementById("search").value.toLowerCase();
  const levelVal = document.getElementById("feesLevelFilter")?.value || "";
  const batchVal = document.getElementById("feesBatchFilter")?.value || "";
  const monthVal = document.getElementById("feesMonthFilter")?.value || "";

  const filtered = (allFees || []).filter(row => {
    const meta = window.feeStudentMeta?.[row.matric_number] || {};
    const matchesSearch = row.matric_number.toLowerCase().includes(query);
    const matchesLevel = !levelVal || meta.level === levelVal;
    const matchesBatch = !batchVal || meta.batch === batchVal;
    const matchesMonth = !monthVal || row.month === monthVal;
    return matchesSearch && matchesLevel && matchesBatch && matchesMonth;
  });
  renderFees(filtered);
}

function renderFees(data) {
  const container = document.getElementById("feeTable");

  if (!data.length) {
    container.innerHTML = `<p>${t("No records found")}</p>`;
    return;
  }

  container.innerHTML = `
    <table>
      <tr>
        <th>${t("Matric Number")}</th>
        <th>${t("Month")}</th>
        <th>${t("Amount")}</th>
        <th>${t("Status")}</th>
        <th>${t("Actions")}</th>
      </tr>
      ${data.map(row => `
        <tr>
          <td>${row.matric_number}</td>
          <td>${row.month}</td>
          <td>${formatMoney(row.amount_due, row.currency)}</td>
          <td class="status-${row.status}">
            ${row.status === "paid" ? t("✅ Paid") : t("❌ Unpaid")}
          </td>
          <td>
            <button class="btn btn-edit"
              onclick="editFee('${row.matric_number}', '${row.month}', ${row.amount_due}, '${row.currency || "NGN"}', '${row.status}')">
              ${t("Edit")}
            </button>
            <button class="action-btn toggle1-btn"
              onclick="toggleStatus('${row.matric_number}', '${row.month}', '${row.status}')">
              ${t("Toggle")}
            </button>
            <button class="action-btn delete-btn"
              onclick="deleteFee('${row.matric_number}', '${row.month}')">
              ${t("Delete")}
            </button>
            <button class="action-btn permadelete-btn"
              onclick="permanentDeleteFee('${row.matric_number}', '${row.month}')" title="${t('Permanently Delete')}">
              🗑️
            </button>
          </td>
        </tr>
      `).join("")}
    </table>
  `;
}

/* -------------------------------------------------------
   GRADES
------------------------------------------------------- */

// Shared by all three "pick a course" dropdowns (grades, schedule,
// assessments). A course can now have several course_sections (teacher +
// batch pairs), so instead of the old single courses.batch value, this
// builds a short label: the one batch if there's only one, "N batches"
// if there's more than one, or nothing if the course has no sections yet.
async function fetchSectionBatchesByCourse(courseIds) {
  if (!courseIds.length) return {};

  const { data, error } = await db
    .from("course_sections")
    .select("course_id, batch")
    .in("course_id", courseIds);

  if (error) { console.error("Load course_sections error:", error); return {}; }

  const byCourse = {};
  (data || []).forEach(row => {
    if (!byCourse[row.course_id]) byCourse[row.course_id] = [];
    byCourse[row.course_id].push(row.batch || t("All Batches"));
  });
  return byCourse;
}

function batchLabelFor(courseId, sectionBatchesByCourse) {
  const batches = [...new Set(sectionBatchesByCourse[courseId] || [])];
  if (!batches.length) return "";
  if (batches.length === 1) return ` (${batches[0]})`;
  return ` (${batches.length} ${t("batches")})`;
}

// Populates #gradeCourse from live `courses` data, same pattern as
// loadCoursesForAssessmentForm(). Grades has no course_id column, so
// the option value is the course name itself (what addGrade() saves).
async function loadCoursesForGradeForm() {
  const { data, error } = await db
    .from("courses")
    .select("id, course_name, level")
    .eq("deleted", false)
    .order("course_name");

  if (error) { console.error(error); return; }

  const sectionBatchesByCourse = await fetchSectionBatchesByCourse(data.map(c => c.id));

  const select = document.getElementById("gradeCourse");
  if (!select) return;

  select.innerHTML = `<option value="">${t("Select Course")}</option>`;

  data.forEach(c => {
    const option = document.createElement("option");
    option.value = c.course_name;
    option.textContent = `${c.course_name}${c.level ? " — " + c.level : ""}${batchLabelFor(c.id, sectionBatchesByCourse)}`;
    option.dataset.courseName = c.course_name;
    option.dataset.courseId = c.id;
    select.appendChild(option);
  });
}

// Once BOTH a student and a course are chosen in the grade form, look up
// that exact (matric_number, course_id) pair in course_registrations and
// use ITS level/batch — the snapshot from when they actually registered
// for that course — rather than the student's current global level/batch,
// which may have moved on since (e.g. after a promotion). Falls back to
// the student's current level/batch with a visible note if no matching
// registration exists (e.g. legacy data, or a course added after the fact).
async function autofillGradeLevelBatch() {
  const studentSelect = document.getElementById("gradeStudent");
  const courseSelect = document.getElementById("gradeCourse");
  const levelSelect = document.getElementById("gradeLevel");
  const batchField = document.getElementById("gradeBatch");
  const warning = document.getElementById("gradeLevelBatchWarning");
  if (!studentSelect || !courseSelect || !levelSelect || !batchField) return;

  const matric = studentSelect.value;
  const courseId = courseSelect.selectedOptions[0]?.dataset.courseId;

  if (warning) warning.style.display = "none";
  if (!matric || !courseId) return;

  try {
    const { data: reg, error } = await db
      .from("course_registrations")
      .select("level, batch")
      .eq("matric_number", matric)
      .eq("course_id", courseId)
      .limit(1);

    if (error) throw error;

    if (reg && reg.length > 0) {
      levelSelect.value = reg[0].level || "";
      batchField.value = reg[0].batch || "";
    } else if (warning) {
      // No registration on file for this exact course — student's current
      // level/batch (already set by autofillStudentLevel) is being used as
      // a fallback, but flag it so the admin can double-check/correct it.
      warning.textContent = t("No registration found for this course — using student's current level/batch. Please verify.");
      warning.style.display = "block";
    }
  } catch (e) {
    console.error("autofillGradeLevelBatch error:", e);
  }
}

// "" -> null (not graded yet).  "0" -> 0.  "12" -> 12.
function parseGradeScore(raw) {
  const s = String(raw ?? "").trim();
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Both empty -> null. Otherwise add what exists (an empty one counts as nothing).
function sumGradeScores(a, b) {
  if (a === null && b === null) return null;
  return (a ?? 0) + (b ?? 0);
}

async function addGrade() {
  try {
    const matric_number = document.getElementById("gradeStudent")?.value;
    const course = document.getElementById("gradeCourse")?.value;
    // .value, not .textContent — the placeholder option ("Select Semester")
    // has value="" but non-empty textContent, so reading textContent let a
    // left-on-the-placeholder dropdown silently save the literal string
    // "Select Semester" into the semester column instead of failing
    // validation.
    const semester = document.getElementById("gradeSemester")?.value;
    const level_arabic = document.getElementById("gradeLevel")?.value;
    const batch = document.getElementById("gradeBatch")?.value;
    // Empty box = NULL ("not graded yet"). Only a typed 0 is saved as 0.
    const a = parseGradeScore(document.getElementById("gradeAssessment")?.value);
    const b = parseGradeScore(document.getElementById("gradeExams")?.value);
    const total_score = sumGradeScores(a, b);
    const status = document.getElementById("gradeStatus")?.value;
    const remark = document.getElementById("gradeRemark")?.value;

    const btn = document.getElementById("addGradeBtn");
    setLoading(btn, true);

    if (!matric_number || !course || !semester) {
      alert(t("Fill all required fields"));
      return;
    }

    const gradeData = {
      matric_number, level_arabic, batch, course, semester,
      assessment_score: a, exam_score: b, total_score, status, remark
    };

    if (window.editingGradeId) {
      const { error } = await db.from("grades").update(gradeData).eq("id", window.editingGradeId);
      if (error) throw error;

      showToast(t("Grade updated"));
      window.editingGradeId = null;
    } else {
      const { data: newGrade, error } = await db.from("grades").insert([gradeData]).select("id").single();
      if (error) throw error;

      await sendNotification(
        matric_number,
        t("New Grade Posted"),
        JSON.stringify({ key: "GRADE_RELEASED", data: { course } }),
        undefined,
        newGrade ? { table: "grades", id: newGrade.id } : null
      );
      showToast(t("Grade added"));
    }

    closeModal("gradeModal");
    await loadGrades();
  } catch (e) {
    console.error("Add/Edit grade error:", e?.message || e?.details || e?.hint || e);
    alert(t("Failed to save grade") + ": " + (e?.message || e?.details || t("See console.")));
  } finally {
    setLoading(document.getElementById("addGradeBtn"), false);
  }
}

async function loadGrades() {
  try {
    const students = await loadStudentsCache();

    const { data: grades, error } = await db
      .from("grades")
      .select("id, matric_number, level_arabic, batch, course, semester, assessment_score, exam_score, total_score, status, remark, released, created_at")
      .eq("deleted", false)
      .order("created_at", { ascending: false });

    if (error) throw error;

    window.gradesRowCache = grades || [];
    populateBatchFilterOptions("gradesBatchFilter", window.gradesRowCache);

    const tbody = document.querySelector("#grades-table tbody");
    if (!tbody) return;

    if (!window.editingGradeId) {
      // Same 3 course-completion states used everywhere else (assessments,
      // schedule), mapped onto the shared .badge system already used for
      // payments/referrals elsewhere in this file.
      const gradeStatusClass = { completed: "badge-success", loading: "badge-info", cancelled: "badge-danger" };

      renderTableRowsDiff(tbody, grades, "id", g => {
        const student = students.find(s => s.matric_number === g.matric_number) || {};
        return {
          dataset: { level: g.level_arabic || "", batch: g.batch || "", semester: g.semester || "" },
          html: `
          <td>${student.fullname || ""}</td>
          <td>${g.matric_number}</td>
          <td>${g.level_arabic || ""}</td>
          <td>${g.batch || ""}</td>
          <td>${g.course}</td>
          <td>${g.semester}</td>
          <td>${g.assessment_score ?? "—"}</td>
          <td>${g.exam_score ?? "—"}</td>
          <td><strong>${g.total_score ?? "—"}</strong></td>
          <td><span class="badge ${gradeStatusClass[g.status] || "badge-default"}">${t(g.status)}</span></td>
          <td><span class="remark-badge remark-${g.remark}">${t(g.remark)}</span></td>
          <td>
            <label class="switch">
              <input type="checkbox" ${g.released ? "checked" : ""} onchange="toggleReleased('${g.id}', this.checked)">
              <span class="slider round"></span>
            </label>
          </td>
          <td><button class="btn btn-edit" onclick="editGrade('${g.id}')">${t("Edit")}</button></td>
          <td>
            <div class="table-row-actions">
              <button class="btn btn-delete" onclick="deleteGrade('${g.id}')">${t("Delete")}</button>
              <button class="btn btn-danger btn-icon-only" onclick="permanentDeleteGrade('${g.id}')" title="${t('Permanently Delete')}">🗑️</button>
            </div>
          </td>
        `
        };
      });
    }
    document.getElementById("grades-table")?._applyRowFilters?.();
    updateReleaseFilteredCount();
    window.reTranslate?.();
  } catch (e) {
    console.error("Failed to load grades:", e);
  }
}

function enableGradeAutoTotal() {
  const assessment = document.getElementById("gradeAssessment");
  const exams = document.getElementById("gradeExams");
  const total = document.getElementById("gradeTotal");
  if (!assessment || !exams || !total) return;

  function calculate() {
    const s = sumGradeScores(parseGradeScore(assessment.value), parseGradeScore(exams.value));
    total.value = s === null ? "" : s;
  }
  assessment.addEventListener("input", calculate);
  exams.addEventListener("input", calculate);
}

async function editGrade(id) {
  try {
    const cached = (window.gradesRowCache || []).find(x => x.id === id);
    const { data: g, error } = cached
      ? { data: cached, error: null }
      : await db.from("grades").select("*").eq("id", id).single();
    if (error || !g) return;

    window.editingGradeId = id;

    // Show the modal right away — same as "Add Grade" — instead of making
    // the user wait on the course-dropdown fetch below before anything
    // appears. Fields (including the course select) fill in a moment later.
    document.getElementById("gradeModal").classList.add("show");

    document.getElementById("gradeStudent").value = g.matric_number;
    document.getElementById("gradeLevel").value = g.level_arabic;
    document.getElementById("gradeBatch").value = g.batch || "";

    // Course dropdown must be populated before we can select the right option
    await loadCoursesForGradeForm();

    const gradeCourseSelect = document.getElementById("gradeCourse");
    gradeCourseSelect.value = g.course;
    if (gradeCourseSelect.value !== g.course && g.course) {
      // Stored course name no longer matches a live course (renamed/deleted) —
      // keep it selectable so editing doesn't silently discard the value.
      const opt = document.createElement("option");
      opt.value = g.course;
      opt.textContent = `${g.course} (${t("no longer listed")})`;
      gradeCourseSelect.appendChild(opt);
      gradeCourseSelect.value = g.course;
    }

    document.getElementById("gradeSemester").value = g.semester;
    document.getElementById("gradeAssessment").value = g.assessment_score ?? "";
    document.getElementById("gradeExams").value = g.exam_score ?? "";
    document.getElementById("gradeTotal").value = g.total_score ?? "";
    document.getElementById("gradeStatus").value = g.status;
    document.getElementById("gradeRemark").value = g.remark;
  } catch (e) {
    console.error("Edit grade error:", e);
  }
}

/* -------------------------------------------------------
   SCHEDULE
------------------------------------------------------- */

// Populates #classCourse from live `courses` data, same pattern as
// loadCoursesForAssessmentForm(). Schedule has no course_id column, so
// the option value is the course name itself (what addSchedule() saves).
async function loadCoursesForScheduleForm() {
  const { data, error } = await db
    .from("courses")
    .select("id, course_name, level")
    .eq("deleted", false)
    .order("course_name");

  if (error) { console.error(error); return; }

  const sectionBatchesByCourse = await fetchSectionBatchesByCourse(data.map(c => c.id));

  const select = document.getElementById("classCourse");
  if (!select) return;

  select.innerHTML = `<option value="">${t("Select Course")}</option>`;

  data.forEach(c => {
    const option = document.createElement("option");
    option.value = c.course_name;
    option.textContent = `${c.course_name}${c.level ? " — " + c.level : ""}${batchLabelFor(c.id, sectionBatchesByCourse)}`;
    option.dataset.courseName = c.course_name;
    select.appendChild(option);
  });
}

// Populates the schedule modal's Instructor <select> from staff who can
// teach (profiles where role = teacher OR admissions_officer — an
// Admissions Officer can be handed a class while keeping their role) —
// same source as the Courses tab's instructor dropdown, so names are
// picked, not retyped. The `schedule` table only ever stored the
// instructor's plain name (no instructor_id column), so the option value
// here is the name itself, same as before — this doesn't require a
// schema change or touch any existing row.
async function loadTeachersForScheduleForm() {
  const { data, error } = await db
    .from("profiles")
    .select("id, full_name")
    .in("role", ["teacher", "admissions_officer"])
    .order("full_name");

  if (error) { console.error(error); return; }

  const select = document.getElementById("Instructor");
  if (!select) return;

  select.innerHTML = `<option value="">${t("Select Instructor")}</option>`;

  data.forEach(teacher => {
    const option = document.createElement("option");
    option.value = teacher.full_name;
    option.textContent = teacher.full_name;
    select.appendChild(option);
  });
}

async function addSchedule() {
  const btn = document.getElementById("addScheduleBtn");
  setLoading(btn, true);

  try {
    const level_arabic = document.getElementById("classLevel").value;
    const batch = document.getElementById("classBatch").value;
    const course = document.getElementById("classCourse").value;
    const instructor = document.getElementById("Instructor").value;
    const class_date = document.getElementById("classDate").value;
    const class_time = document.getElementById("classTime").value;
    const meeting_link = document.getElementById("classLink").value;
    const status = document.getElementById("classStatus").value;

    if (!level_arabic || !course || !instructor || !class_date || !class_time || !meeting_link || !status) {
      alert(t("Fill all fields"));
      return;
    }

    if (window.editingScheduleId) {
      await db.from("schedule")
        .update({ level_arabic, batch, course, instructor, class_date, class_time, meeting_link, status })
        .eq("id", window.editingScheduleId);

      showToast(t("Schedule updated"));
      window.editingScheduleId = null;
    } else {
      const { data: newSchedule } = await db.from("schedule").insert([{
        level_arabic, batch, course, instructor, class_date, class_time, meeting_link, status
      }]).select("id").single();

      // Only the class's own level (and batch, when the class has one) is notified
      let studentsQuery = db.from("students").select("matric_number").eq("deleted", false);
      if (level_arabic) studentsQuery = studentsQuery.eq("level_arabic", level_arabic);
      if (batch) studentsQuery = studentsQuery.eq("batch", batch);
      const { data: students } = await studentsQuery;

      const notified = await sendNotificationToMany(
        (students || []).map(s => s.matric_number),
        t("New Class Scheduled"),
        JSON.stringify({ key: "CLASS_SCHEDULED", data: { course, date: class_date, time: class_time } }),
        undefined,
        newSchedule ? { table: "schedule", id: newSchedule.id } : null
      );

      showToast(`${t("Schedule added")} — ${notified} ${t("student(s) notified")}`);
    }

    closeModal("scheduleModal");
    loadSchedule();
  } catch (e) {
    console.error("Add/Edit schedule error:", e);
    alert(t("Failed to save schedule. See console."));
  } finally {
    setLoading(btn, false);
  }
}

async function loadSchedule() {
  try {
    const { data } = await db.from("schedule").select("*").eq("deleted", false).order("class_date");
    window.scheduleRowCache = data || [];
    populateBatchFilterOptions("scheduleBatchFilter", window.scheduleRowCache);
    const tbody = document.querySelector("#schedule-table tbody");
    if (!tbody) return;

    if (!window.editingScheduleId) {
      renderTableRowsDiff(tbody, data, "id", c => ({
        dataset: { level: c.level_arabic || "", batch: c.batch || "" },
        html: `
          <td>${c.level_arabic}</td>
          <td>${c.batch || "—"}</td>
          <td>${c.course}</td>
          <td>${c.instructor}</td>
          <td>${c.class_date}</td>
          <td>${c.class_time}</td>
          <td><a href="${c.meeting_link}" target="_blank" class="join-btn">${t("Join")}</a></td>
          <td>${t(c.status)}</td>
          <td><button class="btn btn-edit" onclick="editSchedule('${c.id}')">${t("Edit")}</button></td>
          <td>
            <div class="table-row-actions">
              <button class="btn btn-delete" onclick="deleteSchedule('${c.id}')">${t("Delete")}</button>
              <button class="btn btn-danger btn-icon-only" onclick="permanentDeleteSchedule('${c.id}')" title="${t('Permanently Delete')}">🗑️</button>
            </div>
          </td>
        `
      }));
    }
    document.getElementById("schedule-table")?._applyRowFilters?.();
    window.reTranslate?.();
  } catch (e) {
    console.error("Load schedule error:", e);
  }
}

async function editSchedule(id) {
  const cached = (window.scheduleRowCache || []).find(x => x.id === id);
  const { data: c, error } = cached
    ? { data: cached, error: null }
    : await db.from("schedule").select("*").eq("id", id).single();
  if (error || !c) return;

  window.editingScheduleId = id;

  // Show the modal right away instead of waiting on the course-dropdown
  // fetch below — same behavior as "Add Class".
  document.getElementById("scheduleModal").classList.add("show");

  document.getElementById("classLevel").value = c.level_arabic;
  document.getElementById("classBatch").value = c.batch || "";

  // Course/Instructor dropdowns must be populated before we can select the right option
  await Promise.all([loadCoursesForScheduleForm(), loadTeachersForScheduleForm()]);

  const classCourseSelect = document.getElementById("classCourse");
  classCourseSelect.value = c.course;
  if (classCourseSelect.value !== c.course && c.course) {
    // Stored course name no longer matches a live course (renamed/deleted) —
    // keep it selectable so editing doesn't silently discard the value.
    const opt = document.createElement("option");
    opt.value = c.course;
    opt.textContent = `${c.course} (${t("no longer listed")})`;
    classCourseSelect.appendChild(opt);
    classCourseSelect.value = c.course;
  }

  const instructorSelect = document.getElementById("Instructor");
  instructorSelect.value = c.instructor;
  if (instructorSelect.value !== c.instructor && c.instructor) {
    // Stored instructor name no longer matches current staff (renamed/left) —
    // keep it selectable so editing doesn't silently discard the value.
    const opt = document.createElement("option");
    opt.value = c.instructor;
    opt.textContent = `${c.instructor} (${t("no longer listed")})`;
    instructorSelect.appendChild(opt);
    instructorSelect.value = c.instructor;
  }

  document.getElementById("classDate").value = c.class_date;
  document.getElementById("classTime").value = c.class_time;
  document.getElementById("classLink").value = c.meeting_link;
  document.getElementById("classStatus").value = c.status;
}

window.editingAssessmentId = null;

/* -------------------------------------------------------
   ASSESSMENTS
------------------------------------------------------- */
async function loadCoursesForAssessmentForm() {
  const { data, error } = await db
    .from("courses")
    .select("id, course_name, level")
    .eq("deleted", false)
    .order("course_name");

  if (error) { console.error(error); return; }

  const sectionBatchesByCourse = await fetchSectionBatchesByCourse(data.map(c => c.id));

  const select = document.getElementById("assessmentCourse");
  select.innerHTML = `<option value="">Select Course</option>`;

  data.forEach(c => {
    const option = document.createElement("option");
    option.value = c.id; // course_id (uuid)
    option.textContent = `${c.course_name}${c.level ? " — " + c.level : ""}${batchLabelFor(c.id, sectionBatchesByCourse)}`;
    option.dataset.courseName = c.course_name;
    select.appendChild(option);
  });
}

async function addAssessment() {
  const btn = document.getElementById("addAssessmentBtn");
  setLoading(btn, true);

  try {
    const description = document.getElementById("assessmentDescription").value;
    const title = document.getElementById("assessmentTitle").value;
    const level_arabic = document.getElementById("assessmentLevel").value || null; // blank = open to every level registered for this course
    const batch = document.getElementById("assessmentBatch").value;
    const courseSelect = document.getElementById("assessmentCourse");
    const course_id = courseSelect.value;
    const course = courseSelect.selectedOptions[0]?.dataset.courseName || "";
    const semester = document.getElementById("assessmentSemester").value;
    const type = document.getElementById("assessmentType").value;
    const max_score = document.getElementById("assessmentScore").value;
    const duration_minutes = document.getElementById("assessmentDuration").value;
    const start_time = document.getElementById("assessmentStart").value;
    const end_time = document.getElementById("assessmentEnd").value;

    if (isNaN(new Date(start_time))) {
      alert(t("Invalid start date"));
      return;
    }
    if (isNaN(new Date(end_time))) {
      alert(t("Invalid end date"));
      return;
    }

    const startUTC = new Date(start_time).toISOString();
    const endUTC = new Date(end_time).toISOString();
    const note = document.getElementById("assessmentNote").value;
    const status = document.getElementById("assessmentStatus").value;

    if (!description || !title || !course_id || !semester || !type || !max_score || !duration_minutes || !start_time || !end_time || !note || !status) {
      alert(t("Fill all fields"));
      setLoading(btn, false);
      return;
    }

    if (window.editingAssessmentId) {
      const { error } = await db.from("assessments").update({
        description, title, level_arabic, batch, course, course_id, semester, type,
        max_score, duration_minutes: parseInt(duration_minutes),
        start_time: startUTC, end_time: endUTC, note,
        status, is_active: status === "active"
      }).eq("id", window.editingAssessmentId);

      if (error) throw error;
      showToast(t("Assessment updated"));
      window.editingAssessmentId = null;
    } else {
      const { error } = await db.from("assessments").insert([{
        description, title, level_arabic, batch, course, course_id, semester, type,
        max_score, duration_minutes: parseInt(duration_minutes),
        start_time: startUTC, end_time: endUTC, note,
        status, is_active: status === "active"
      }]);

      if (error) { console.error("Insert error:", error); throw error; }
      showToast(t("Assessment added"));
    }

    closeModal("assessmentModal");
    loadAssessments();
  } catch (e) {
    console.error("Add/Edit assessment error:", e);
    alert(t("Failed to save assessment"));
  } finally {
    setLoading(btn, false);
  }
}

async function editAssessment(id) {
  const cached = (window.assessmentsRowCache || []).find(x => x.id === id);
  const { data: a, error } = cached
    ? { data: cached, error: null }
    : await db.from("assessments").select("*").eq("id", id).single();
  if (error || !a) return;

  window.editingAssessmentId = id;

  // Show the modal right away instead of waiting on the course-dropdown
  // fetch below — same behavior as "Add Assessment".
  document.getElementById("assessmentModal").classList.add("show");

  document.getElementById("assessmentDescription").value = a.description;
  document.getElementById("assessmentTitle").value = a.title;
  document.getElementById("assessmentLevel").value = a.level_arabic;
  document.getElementById("assessmentBatch").value = a.batch || "";
  document.getElementById("assessmentSemester").value = a.semester;
  document.getElementById("assessmentType").value = a.type;
  document.getElementById("assessmentScore").value = a.max_score;
  document.getElementById("assessmentDuration").value = a.duration_minutes;
  document.getElementById("assessmentStart").value = a.start_time ? formatForInput(a.start_time) : "";
  document.getElementById("assessmentEnd").value = a.end_time ? formatForInput(a.end_time) : "";
  document.getElementById("assessmentNote").value = a.note;
  document.getElementById("assessmentStatus").value = a.status;

  // Course dropdown must be populated before we can select the right option
  await loadCoursesForAssessmentForm();
  document.getElementById("assessmentCourse").value = a.course_id || "";
}

function isAssessmentExpired(a) {
  return new Date(a.end_time) < new Date();
}

async function loadAssessments() {
  try {
    const { data } = await db.from("assessments").select("*").eq("deleted", false).order("start_time");
    window.assessmentsRowCache = data || [];
    populateBatchFilterOptions("assessmentsBatchFilter", window.assessmentsRowCache);
    const tbody = document.querySelector("#assessments-table tbody");
    if (!tbody) return;

    if (!window.editingAssessmentId) {
      renderTableRowsDiff(tbody, data, "id", a => ({
        dataset: { level: a.level_arabic || "", batch: a.batch || "", semester: a.semester || "" },
        html: `
          <td>${a.description}</td>
          <td>${a.title}</td>
          <td>${a.level_arabic}</td>
          <td>${a.batch || "—"}</td>
          <td>${a.course}</td>
          <td>${a.semester}</td>
          <td>${t(a.type)}</td>
          <td>${a.max_score}</td>
          <td>${a.duration_minutes}</td>
          <td>${formatDate(a.start_time)}</td>
          <td>${formatDate(a.end_time)}</td>
          <td>${a.note}</td>
          <td>${t(a.status)}</td>
          <td>
            <label class="switch">
              <input type="checkbox"
                ${a.is_active && !isAssessmentExpired(a) ? "checked" : ""}
                ${isAssessmentExpired(a) ? "disabled" : ""}
                onchange="toggleAssessment('${a.id}', this.checked)">
              <span class="slider"></span>
            </label>
            ${isAssessmentExpired(a) ? `<div class="tw-ended-tag" style="color:#c0392b;font-size:12px;margin-top:4px;">${t("Ended")}</div>` : ""}
          </td>
          <td>
            <div class="table-row-actions">
              <button class="btn btn-edit" onclick="editAssessment('${a.id}')">${t("Edit")}</button>
              <button class="btn btn-access" onclick="openAssessmentAccessModal('${a.id}', '${escapeForAttr(a.title)}')">${t("Access")}</button>
              <button class="btn btn-edit btn-icon-only" onclick="copyAssessmentLink('${a.id}')" title="${t('Copy student link')}"><i class="fa-solid fa-link"></i></button>
              <button class="btn btn-delete" onclick="deleteAssessment('${a.id}')">${t("Delete")}</button>
              <button class="btn btn-danger btn-icon-only" onclick="permanentDeleteAssessment('${a.id}')" title="${t('Permanently Delete')}">🗑️</button>
            </div>
          </td>
        `
      }));
    }
    document.getElementById("assessments-table")?._applyRowFilters?.();
  } catch (e) {
    console.error("Load assessments error:", e);
  }
}

function formatDate(dateString) {
  if (!dateString) return "-";
  return new Date(dateString).toLocaleString();
}

function formatForInput(dateString) {
  const d = new Date(dateString);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hours = String(d.getHours()).padStart(2, "0");
  const minutes = String(d.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

/* -------------------------------------------------------
   REGISTRATION LOCK
------------------------------------------------------- */
async function loadRegistrationLockStatus() {
  const { data, error } = await db
    .from("app_settings")
    .select("registration_locked, locked_message")
    .eq("id", 1)
    .single();

  const btn = document.getElementById("regLockToggleBtn");
  const msgInput = document.getElementById("regLockMessage");
  if (error) {
    console.error("Load registration lock status error:", error);
    if (btn) btn.disabled = true;
    return;
  }

  window.registrationLocked = !!data?.registration_locked;
  if (msgInput) msgInput.value = data?.locked_message || "";
  if (btn) btn.disabled = false;
  renderRegistrationLockUI();
}

function renderRegistrationLockUI() {
  const statusEl = document.getElementById("regLockStatus");
  const btn = document.getElementById("regLockToggleBtn");
  const card = document.getElementById("registrationLockCard");
  if (!statusEl || !btn) return;

  if (window.registrationLocked) {
    statusEl.innerHTML = `🔴 ${t("Registration is LOCKED — students cannot register or unregister")}`;
    btn.innerHTML = `<i class="fa-solid fa-toggle-on"></i> <span>${t("Unlock Registration")}</span>`;
    if (card) card.style.borderLeftColor = "#dc3545";
  } else {
    statusEl.innerHTML = `🟢 ${t("Registration is OPEN")}`;
    btn.innerHTML = `<i class="fa-solid fa-toggle-off"></i> <span>${t("Lock Registration")}</span>`;
    if (card) card.style.borderLeftColor = "#28a745";
  }
}

async function toggleRegistrationLock() {
  const btn = document.getElementById("regLockToggleBtn");
  const msgInput = document.getElementById("regLockMessage");
  const newState = !window.registrationLocked;

  const confirmMsg = newState
    ? t("Lock course registration? Students will be unable to register or unregister until you unlock it.")
    : t("Unlock course registration? Students will be able to register again.");
  if (!confirm(confirmMsg)) return;

  btn.disabled = true;
  const { error } = await db
    .from("app_settings")
    .update({
      registration_locked: newState,
      locked_message: msgInput?.value.trim() || null,
      updated_at: new Date().toISOString(),
      updated_by: window.currentUserId || null
    })
    .eq("id", 1);

  btn.disabled = false;

  if (error) {
    console.error("Toggle registration lock error:", error);
    showToast(t("Error updating registration lock: ") + error.message, "error");
    return;
  }

  window.registrationLocked = newState;
  renderRegistrationLockUI();
  showToast(newState ? t("Registration locked 🔒") : t("Registration unlocked 🔓"), "success");
}

/* -------------------------------------------------------
   COURSES
------------------------------------------------------- */
// Loads staff who can teach (role = teacher OR admissions_officer) into
// window.teacherCache. Used to build the instructor <select> inline in
// each course card when adding a section (see loadCoursesAdmin() /
// addCourseSection()), rather than a single static dropdown — a course
// can now have several instructor+batch sections, so each course card
// gets its own "add section" row.
async function loadTeachers() {
  const { data, error } = await db
    .from("profiles")
    .select("id, full_name")
    .in("role", ["teacher", "admissions_officer"])
    .order("full_name");

  if (error) {
    console.error(error);
    return;
  }

  window.teacherCache = data || [];
}

async function addCourse() {
  const name = document.getElementById("courseName").value.trim();
  const levels = Array.from(document.querySelectorAll(".courseLevelCheckbox:checked")).map(cb => cb.value);

  if (!name) {
    alert(t("Course name is required"));
    return;
  }

  if (!levels.length) {
    alert(t("Select at least one level"));
    return;
  }

  // Instructor + batch no longer live on the course itself — a course can
  // have several teacher/batch sections, added from its card in the list
  // below (see addCourseSection()). This form only creates the course
  // shell: name + level(s).
  const payload = {
    course_name: name,
    level: levels[0] // kept for backward-compat display; course_levels is the real source of truth now
  };

  let courseId = window.editingCourseId;

  if (courseId) {
    const { error } = await db
      .from("courses")
      .update(payload)
      .eq("id", courseId);

    if (error) {
      console.error(error);
      alert(t("Error updating course"));
      return;
    }

    showToast(t("Course updated ✅"));

  } else {
    const { data, error } = await db
      .from("courses")
      .insert([payload])
      .select()
      .single();

    if (error) {
      console.error(error);
      alert(t("Error adding course"));
      return;
    }

    courseId = data.id;
    showToast(t("Course added ✅"));
  }

  // Sync course_levels: clear and re-insert the selected set
  const { error: delErr } = await db.from("course_levels").delete().eq("course_id", courseId);
  if (delErr) console.error("Level sync (delete) error:", delErr);

  const { error: insErr } = await db
    .from("course_levels")
    .insert(levels.map(level => ({ course_id: courseId, level })));
  if (insErr) console.error("Level sync (insert) error:", insErr);

  window.editingCourseId = null;

  document.getElementById("courseName").value = "";
  document.querySelectorAll(".courseLevelCheckbox").forEach(cb => cb.checked = false);

  const addBtn = document.querySelector("[onclick='addCourse()']");
  if (addBtn) addBtn.innerHTML = `<i class="fa-solid fa-plus"></i> <span data-translate="Add Course">${t("Add Course")}</span>`;

  loadCoursesAdmin();
}

async function loadCoursesAdmin() {
  const container = document.getElementById("adminCoursesList");

  const { data, error } = await db
    .from("courses")
    .select("*")
    .eq("deleted", false)
    .order("created_at", { ascending: false });

  if (error) { console.error(error); return; }

  if (!data.length) {
    container.innerHTML = `<p>${t("No courses yet")}</p>`;
    return;
  }

  const { data: levelRows, error: levelErr } = await db
    .from("course_levels")
    .select("course_id, level");

  if (levelErr) console.error("Load course_levels error:", levelErr);

  const levelsByCourse = {};
  (levelRows || []).forEach(row => {
    if (!levelsByCourse[row.course_id]) levelsByCourse[row.course_id] = [];
    levelsByCourse[row.course_id].push(row.level);
  });

  // Each course can now have several instructor+batch sections (e.g. two
  // private teachers running the same course/level on different batches)
  // instead of exactly one instructor/batch baked into the course row.
  const { data: sectionRows, error: sectionErr } = await db
    .from("course_sections")
    .select("id, course_id, instructor_id, instructor, batch")
    .order("created_at", { ascending: true });

  if (sectionErr) console.error("Load course_sections error:", sectionErr);

  const sectionsByCourse = {};
  (sectionRows || []).forEach(row => {
    if (!sectionsByCourse[row.course_id]) sectionsByCourse[row.course_id] = [];
    sectionsByCourse[row.course_id].push(row);
  });

  const teacherOptions = (window.teacherCache || [])
    .map(tc => `<option value="${tc.id}">${tc.full_name}</option>`)
    .join("");

  container.innerHTML = data.map(course => {
    const levels = levelsByCourse[course.id] || (course.level ? [course.level] : []);
    const sections = sectionsByCourse[course.id] || [];

    const sectionsHtml = sections.length
      ? sections.map(s => `
        <div class="course-section-row">
          <span>${(s.instructor || t("No instructor"))}${s.batch ? " — " + s.batch : " — " + t("all batches")}</span>
          <button class="btn btn-delete btn-icon-only" onclick="deleteCourseSection('${s.id}', '${course.id}')" title="${t('Remove')}">🗑️</button>
        </div>
      `).join("")
      : `<p class="course-section-empty">${t("No teachers/batches added yet")}</p>`;

    return `
    <div class="course-item">
      <div>
        <strong>${course.course_name}</strong>
        <span class="course-meta">
          ${levels.length ? `${t("Levels:")}: ${levels.join(", ")}` : ""}
        </span>
        <div class="course-sections-list">
          ${sectionsHtml}
        </div>
        <div class="course-section-add">
          <select id="sectionInstructor-${course.id}">
            <option value="">${t("Select Instructor")}</option>
            ${teacherOptions}
          </select>
          <input type="text" id="sectionBatch-${course.id}"
                 placeholder="${t("Batch (e.g. June 2026) — leave blank for all batches")}">
          <button class="btn btn-primary" onclick="addCourseSection('${course.id}')">
            <i class="fa-solid fa-plus"></i> ${t("Add Teacher/Batch")}
          </button>
        </div>
      </div>
      <div class="course-item-actions">
        <button class="btn btn-edit"
          onclick="editCourse('${course.id}', '${course.course_name.replace(/'/g, "\\'")}', '${(course.level || "").replace(/'/g, "\\'")}')">
          ${t("Edit")}
        </button>
        <button class="btn btn-delete" onclick="deleteCourse('${course.id}')">
          ${t("Delete")}
        </button>
        <button class="btn btn-danger btn-icon-only" onclick="permanentDeleteCourse('${course.id}')" title="${t('Permanently Delete')}">
          🗑️
        </button>
      </div>
    </div>
  `;
  }).join("");
}

// Adds one instructor+batch section to a course. A course can have as many
// of these as needed — e.g. two private teachers on the same course/level
// running different batches — without splitting the course itself.
async function addCourseSection(courseId) {
  const instructorSelect = document.getElementById(`sectionInstructor-${courseId}`);
  const batchInput = document.getElementById(`sectionBatch-${courseId}`);

  const instructor_id = instructorSelect?.value;
  const instructor_name = instructorSelect?.options[instructorSelect.selectedIndex]?.text;
  const batch = batchInput?.value.trim();

  if (!instructor_id) {
    alert(t("Please select an instructor"));
    return;
  }

  const { error } = await db.from("course_sections").insert([{
    course_id: courseId,
    instructor_id,
    instructor: instructor_name,
    batch: batch || null // blank = open to every batch
  }]);

  if (error) {
    console.error(error);
    alert(t("Error adding teacher/batch"));
    return;
  }

  showToast(t("Teacher/batch added ✅"));
  loadCoursesAdmin();
}

async function deleteCourseSection(sectionId, courseId) {
  if (!confirm(t("Remove this teacher/batch from the course?"))) return;

  const { error } = await db.from("course_sections").delete().eq("id", sectionId);

  if (error) {
    console.error(error);
    alert(t("Error removing teacher/batch"));
    return;
  }

  showToast(t("Removed ✅"));
  loadCoursesAdmin();
}


/* -------------------------------------------------------
   PASSWORDS
------------------------------------------------------- */
async function changeMyPassword() {
  const newPassword = document.getElementById("newPassword").value;

  if (!newPassword || newPassword.length < 6) {
    alert(t("Password must be at least 6 characters"));
    return;
  }

  try {
    const { error } = await db.auth.updateUser({ password: newPassword });
    if (error) throw error;

    alert(t("Password updated successfully 🔐"));
    document.getElementById("oldPassword").value = "";
    document.getElementById("newPassword").value = "";
  } catch (err) {
    console.error(err);
    alert(t("Failed to update password"));
  }
}

async function resetStudentPassword() {
  const matric = document.getElementById("passwordStudentSelect").value;
  const passwordInput = document.getElementById("newStudentPassword");
  const newPassword = passwordInput.value.trim();

  if (!matric || !newPassword) {
    alert(t("Select student and enter password"));
    return;
  }

  if (newPassword.length < 6) {
    alert(t("Password must be at least 6 characters"));
    return;
  }

  const btn = document.activeElement;
  setLoading(btn, true);

  try {
    const { data: success, error } = await db.rpc("admin_set_student_password", {
      p_matric: matric,
      p_new_password: newPassword
    });

    if (error) throw error;
    if (success !== true) throw new Error("The password could not be updated for this student.");

    await sendNotification(
      matric,
      t("Password Updated"),
      t("Your account password has been updated by the administration. Please log in with your new password.")
    );

    passwordInput.value = "";
    alert(t("Password updated successfully 🔐"));
    showToast(t("Password updated successfully"));
  } catch (e) {
    console.error(e);
    alert(e.message || t("Failed to update password"));
  } finally {
    setLoading(btn, false);
  }
}

async function loadPasswordStudentDropdown() {
  const { data } = await db.from("students").select("matric_number, fullname");
  const select = document.getElementById("passwordStudentSelect");
  if (!select) return;

  select.innerHTML = `<option value="">${t("Select student")}</option>` +
    data.map(s => `<option value="${s.matric_number}">${s.fullname} (${s.matric_number})</option>`).join("");
}

/* -------------------------------------------------------
   DELETE ACTIONS
   - softDelete()    -> reversible. Sets deleted = true, hides the row,
                        and arms the navbar Undo button for 10s.
   - permanentDelete()-> irreversible. Actually removes the row from
                        Supabase so it stops piling up unwanted data.
   Both accept either a simple `id`, or a `match` object for tables
   that use a composite key (e.g. student_fee_status).
------------------------------------------------------- */
async function softDelete({ table, id, match, reloadFn, label, extraReload }) {
  if (!confirm(`${t("Delete this")} ${label}? ${t("You can undo this.")}`)) return;

  const lookup = match || { id };
  let query = db.from(table).update({ deleted: true }).select();
  Object.entries(lookup).forEach(([col, val]) => { query = query.eq(col, val); });

  const { data, error } = await query;
  if (error) {
    console.error(`Soft delete (${table}) error:`, error);
    alert(t("Failed to delete. See console."));
    return;
  }

  if (!data || data.length === 0) {
    alert(t("Nothing was deleted — check your Supabase RLS UPDATE policy for this table."));
    return;
  }

  window.lastDeleted = { table, match: lookup, reloadFn, extraReload };

  showToast(`${label} ${t("deleted. Undo?")}`);
  reloadFn();
  if (typeof extraReload === "function") extraReload();

  // Undo stays available for 60s -- long enough to notice a mistake and
  // react, without pretending to be a full undo history (it only ever
  // remembers the single most recent delete either way).
  setTimeout(() => { window.lastDeleted = null; }, 60000);
}

window.deleteStudent = id =>
  softDelete({ table: "students", id, reloadFn: loadStudents, label: t("student"), extraReload: loadDeletedStudents });

window.deletePayment = id =>
  softDelete({ table: "payments", id, reloadFn: loadPayments, label: t("payment") });

window.deleteGrade = id =>
  softDelete({ table: "grades", id, reloadFn: loadGrades, label: t("grade") });

window.deleteSchedule = id =>
  softDelete({ table: "schedule", id, reloadFn: loadSchedule, label: t("class") });

window.deleteAssessment = id =>
  softDelete({ table: "assessments", id, reloadFn: loadAssessments, label: t("assessment") });

window.deleteCourse = id =>
  softDelete({ table: "courses", id, reloadFn: loadCoursesAdmin, label: t("course") });

window.deleteAttendanceSession = id =>
  softDelete({ table: "attendance_sessions", id, reloadFn: loadAttendanceSessions, label: t("attendance session") });

window.deleteFee = (matric, month) =>
  softDelete({
    table: "student_fee_status",
    match: { matric_number: matric, month },
    reloadFn: loadFees,
    label: t("fee record")
  });

/* -------------------------------------------------------
   PERMANENT DELETE (generic) — actually removes the row.
------------------------------------------------------- */
async function permanentDelete({ table, id, match, reloadFn, label, beforeDelete }) {
  if (!confirm(`${t("Permanently delete this")} ${label}? ${t("This cannot be undone.")}`)) return;

  try {
    if (typeof beforeDelete === "function") {
      await beforeDelete();
    }

    const lookup = match || { id };
    let query = db.from(table).delete().select();
    Object.entries(lookup).forEach(([col, val]) => { query = query.eq(col, val); });

    const { data, error } = await query;
    if (error) throw error;

    if (!data || data.length === 0) {
      // No error, but nothing was actually deleted — almost always an RLS
      // policy silently blocking the row (Supabase doesn't error on this).
      alert(t("Nothing was deleted — check your Supabase RLS DELETE policy for this table."));
      return;
    }

    showToast(`${label} ${t("permanently deleted")} 🗑️`);
    reloadFn();
  } catch (e) {
    console.error(`Permanent delete (${table}) error:`, e);
    alert(t("Failed to permanently delete. See console."));
  }
}

window.permanentDeletePayment = id =>
  permanentDelete({
    table: "payments",
    id,
    reloadFn: loadPayments,
    label: t("payment"),
    beforeDelete: async () => {
      const { data: payment } = await db
        .from("payments")
        .select("receipt_url")
        .eq("id", id)
        .single();

      const path = extractStoragePath(payment?.receipt_url);
      if (path) {
        const { error: storageError } = await db.storage
          .from("payment_receipts")
          .remove([path]);
        if (storageError) console.error("Receipt delete failed:", storageError);
      }
    }
  });

window.permanentDeleteGrade = id =>
  permanentDelete({ table: "grades", id, reloadFn: loadGrades, label: t("grade") });

window.permanentDeleteSchedule = id =>
  permanentDelete({ table: "schedule", id, reloadFn: loadSchedule, label: t("class") });

window.permanentDeleteAssessment = id =>
  permanentDelete({ table: "assessments", id, reloadFn: loadAssessments, label: t("assessment") });

window.permanentDeleteCourse = id =>
  permanentDelete({ table: "courses", id, reloadFn: loadCoursesAdmin, label: t("course") });

window.permanentDeleteAttendanceSession = id =>
  permanentDelete({
    table: "attendance_sessions",
    id,
    reloadFn: loadAttendanceSessions,
    label: t("attendance session"),
    // Clean up related records first so they don't become orphaned data
    beforeDelete: async () => { await db.from("attendance_records").delete().eq("session_id", id); }
  });

window.permanentDeleteFee = (matric, month) =>
  permanentDelete({
    table: "student_fee_status",
    match: { matric_number: matric, month },
    reloadFn: loadFees,
    label: t("fee record")
  });

/* -------------------------------------------------------
   RESTORE (generic) — used by the consolidated Trash Bin tab.
   Sets deleted = false and refreshes both the trash view and
   that table's main "active" list, if it's currently loaded.
------------------------------------------------------- */
const TRASH_SYNC_RELOAD = {
  students: () => typeof loadStudents === "function" && loadStudents(),
  payments: () => typeof loadPayments === "function" && loadPayments(),
  grades: () => typeof loadGrades === "function" && loadGrades(),
  schedule: () => typeof loadSchedule === "function" && loadSchedule(),
  assessments: () => typeof loadAssessments === "function" && loadAssessments(),
  courses: () => typeof loadCoursesAdmin === "function" && loadCoursesAdmin(),
  attendance_sessions: () => typeof loadAttendanceSessions === "function" && loadAttendanceSessions(),
  student_fee_status: () => typeof loadFees === "function" && loadFees(),
  certificates: () => typeof loadCertificatesRegistryData === "function" && loadCertificatesRegistryData(),
  notifications: () => typeof loadNotificationsList === "function" && loadNotificationsList()
};

async function restoreDeleted({ table, match, reloadFn }) {
  let query = db.from(table).update({ deleted: false }).select();
  Object.entries(match).forEach(([col, val]) => { query = query.eq(col, val); });

  const { data, error } = await query;
  if (error) {
    console.error(`Restore (${table}) error:`, error);
    alert(t("Failed to restore. See console."));
    return;
  }

  if (!data || data.length === 0) {
    alert(t("Nothing was restored — check your Supabase RLS UPDATE policy for this table."));
    return;
  }

  showToast(t("Item restored ✅"));
  if (typeof reloadFn === "function") reloadFn();
  if (typeof TRASH_SYNC_RELOAD[table] === "function") TRASH_SYNC_RELOAD[table]();
}

/* -------------------------------------------------------
   UNDO
------------------------------------------------------- */
async function undoDelete() {
  if (!window.lastDeleted) {
    alert(t("Nothing to undo"));
    return;
  }

  const { table, match, reloadFn, extraReload } = window.lastDeleted;
  let query = db.from(table).update({ deleted: false }).select();
  Object.entries(match).forEach(([col, val]) => { query = query.eq(col, val); });
  const { data, error } = await query;

  window.lastDeleted = null;

  if (error || !data || data.length === 0) {
    console.error(`Undo (${table}) error:`, error);
    alert(t("Failed to undo. See console."));
    return;
  }

  reloadFn();
  if (typeof extraReload === "function") extraReload();
  showToast(t("Undo successful"));
}

async function permanentDeleteStudent(id) {

  if (!confirm(t("This will permanently delete the student and ALL related data. Continue?"))) {
    return;
  }

  try {

    /* 1. Get student (matric + passport) */
    const { data: student, error: fetchError } = await db
      .from("students")
      .select("matric_number, passport_path")
      .eq("id", id)
      .single();

    if (fetchError) throw fetchError;

    const matric = student?.matric_number;

    /* 2. Delete related tables first */
    if (matric) {

      // Fetch receipt files before wiping the payments rows, so we
      // can clean up storage too — the row's the only place these
      // filenames are recorded (receipt_url only, no separate path column).
      const { data: paymentsToClean } = await db
        .from("payments")
        .select("receipt_url")
        .eq("matric_number", matric);

      await db.from("notifications").delete().eq("matric_number", matric);
      await db.from("grades").delete().eq("matric_number", matric);
      await db.from("payments").delete().eq("matric_number", matric);
      await db.from("student_fee_status").delete().eq("matric_number", matric);
      await db.from("certificates").delete().eq("matric_number", matric);
      await db.from("course_registrations").delete().eq("matric_number", matric);
      await db.from("attendance_records").delete().eq("student_matric", id);

      const receiptPaths = (paymentsToClean || [])
        .map(p => extractStoragePath(p.receipt_url))
        .filter(Boolean);

      if (receiptPaths.length) {
        const { error: receiptStorageError } = await db.storage
          .from("payment_receipts")
          .remove(receiptPaths);
        if (receiptStorageError) console.error("Receipt cleanup failed:", receiptStorageError);
      }

    }

    /* 3. Delete passport from storage */
    if (student?.passport_path) {

      const { error: storageError } = await db.storage
        .from("passports")
        .remove([student.passport_path]);

      if (storageError) {
        console.error("Passport delete failed:", storageError);
      }
    }

    /* 4. Delete student */
    const { error: deleteError } = await db
      .from("students")
      .delete()
      .eq("id", id);

    if (deleteError) throw deleteError;

    showToast(t("Student permanently deleted"));

    loadStudents();
    loadStats();

  } catch (err) {

    console.error("Permanent delete error:", err);
    alert(t("Failed to permanently delete student"));

  }
}

window.permanentDeleteStudent = permanentDeleteStudent;


// NOTE: the dashboard's real "Deleted" trash panel lives in #trashTabPanelBody
// (see loadDeletedTabPanelContent below) — #students-trash-table doesn't exist
// in the HTML. This wrapper just keeps the function name stable for the
// existing call sites (softDelete's extraReload, undoDelete, boot sequence)
// while actually refreshing the real, visible trash panel.
async function loadDeletedStudents() {
  if (typeof loadDeletedTabPanelContent === "function") {
    await loadDeletedTabPanelContent();
  }
}

async function restoreStudent(id) {
  const { error } = await db
    .from("students")
    .update({ deleted: false })
    .eq("id", id);

  if (error) {
    console.error(error);
    alert(t("Restore failed"));
    return;
  }

  showToast(t("Student restored successfully"));

  loadStudents();          // active list
  loadDeletedStudents();   // trash list
}

window.restoreStudent = restoreStudent;

async function restoreAllStudents() {
  const { error } = await db
    .from("students")
    .update({ deleted: false })
    .eq("deleted", true);

  if (error) return alert("Failed");

  loadStudents();
  loadDeletedStudents();
  showToast("All students restored");
}

/* -------------------------------------------------------
   RELEASED / TOGGLE
------------------------------------------------------- */
async function toggleReleased(gradeId, isReleased) {
  try {
    await db.from("grades").update({ released: isReleased }).eq("id", gradeId);
    showToast(isReleased ? t("Grade released") : t("Grade hidden"));
    updateReleaseFilteredCount();
  } catch (e) {
    console.error("Error toggling released:", e);
  }
}

/* -------------------------------------------------------
   RELEASE FILTERED GRADES
   Releases every grade the Grades table is currently *showing*
   (i.e. after the Level / Batch / Semester filters and the search box).
   Rows hidden by a filter are never touched.
------------------------------------------------------- */
function getVisibleGradeRows() {
  return Array.from(document.querySelectorAll("#grades-table tbody tr"))
    .filter(tr => tr.dataset.rowKey && tr.style.display !== "none");
}

function getVisibleUnreleasedGradeRows() {
  return getVisibleGradeRows().filter(tr => !tr.querySelector('input[type="checkbox"]')?.checked);
}

function updateReleaseFilteredCount() {
  const countEl = document.getElementById("releaseFilteredCount");
  const btn = document.getElementById("releaseFilteredBtn");
  if (!countEl || !btn) return;
  const pending = getVisibleUnreleasedGradeRows().length;
  countEl.textContent = pending;
  btn.disabled = pending === 0;
}

// Keep the count on the button in step with the filters / search box.
// setTimeout(0) so it always runs after the table's own filter handler.
(function wireReleaseFilteredCount() {
  const hook = () => {
    ["searchGrades", "gradesLevelFilter", "gradesBatchFilter", "gradesSemesterFilter"].forEach(id => {
      const el = document.getElementById(id);
      if (!el || el.dataset.releaseWired) return;
      el.dataset.releaseWired = "1";
      el.addEventListener(id === "searchGrades" ? "keyup" : "change", () => setTimeout(updateReleaseFilteredCount, 0));
    });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", hook);
  else hook();
})();

async function releaseFilteredGrades() {
  const shown = getVisibleGradeRows();
  if (!shown.length) { alert(t("No grades are shown in the table.")); return; }

  const pendingRows = getVisibleUnreleasedGradeRows();
  if (!pendingRows.length) { alert(t("All the grades shown are already released.")); return; }

  // Spell out exactly which filters are active so nothing is released by surprise
  const describe = (id, label) => {
    const sel = document.getElementById(id);
    return sel && sel.value ? `${t(label)}: ${sel.selectedOptions[0]?.textContent.trim() || sel.value}` : null;
  };
  const search = (document.getElementById("searchGrades")?.value || "").trim();
  const parts = [
    describe("gradesLevelFilter", "Level"),
    describe("gradesBatchFilter", "Batch"),
    describe("gradesSemesterFilter", "Semester"),
    search ? `${t("Search")}: ${search}` : null
  ].filter(Boolean);
  const scope = parts.length ? parts.join("  •  ") : t("No filters — this is ALL grades");

  if (!confirm(`${t("Release")} ${pendingRows.length} ${t("grade(s) currently shown in the table?")}\n\n${scope}`)) return;

  const btn = document.getElementById("releaseFilteredBtn");
  setLoading(btn, true);

  try {
    const ids = pendingRows.map(tr => tr.dataset.rowKey);
    let released = 0;

    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await db
        .from("grades")
        .update({ released: true })
        .in("id", ids.slice(i, i + 200))
        .select("id");
      if (error) throw error;
      released += (data || []).length;
    }

    if (!released) {
      alert(t("Nothing was updated — check your Supabase RLS UPDATE policy for this table."));
      return;
    }

    showToast(`${released} ${t("grade(s) released ✅")}`);
    await loadGrades();
  } catch (e) {
    console.error("releaseFilteredGrades error:", e);
    alert(t("Failed to release grades. See console."));
  } finally {
    setLoading(btn, false);
    updateReleaseFilteredCount();
  }
}

/* -------------------------------------------------------
   COPY DIRECT CBT LINK
   Link opens the student's test welcome page straight on this assessment.
   Not logged in -> login -> back to the exam page (see login.js).
------------------------------------------------------- */
async function copyAssessmentLink(id) {
  const url = new URL("test-welcome.html", window.location.href);
  url.searchParams.set("exam", id);
  const link = url.href;
  try {
    await navigator.clipboard.writeText(link);
    showToast(t("Student link copied ✅"));
  } catch (e) {
    window.prompt(t("Copy this link:"), link);
  }
}

async function toggleAssessment(id, isActive) {
  const { error } = await db
    .from("assessments")
    .update({ is_active: isActive, status: isActive ? "active" : "inactive" })
    .eq("id", id);

  if (error) {
    console.error("Error updating assessment:", error);
    alert(t("Failed to update assessment"));
    return;
  }
  loadAssessments();
}

/* -------------------------------------------------------
   APPROVE STUDENT
------------------------------------------------------- */
async function approveStudent(studentId) {
  const { error } = await db
    .from("students")
    .update({ admission_approved: true })
    .eq("id", studentId);

  if (error) {
    alert(t("Error approving student:") + " " + error.message);
  } else {
    alert(t("Student admission approved!"));
    loadStudents();
  }
}

/* -------------------------------------------------------
   SEARCH & SORT
------------------------------------------------------- */
function enableTableSearch(inputId, tableId) {
  const input = document.getElementById(inputId);
  const table = document.getElementById(tableId);
  if (!input || !table) return;

  input.addEventListener("keyup", () => {
    const filter = input.value.toLowerCase();
    table.querySelectorAll("tbody tr").forEach(row => {
      row.style.display = row.textContent.toLowerCase().includes(filter) ? "" : "none";
    });
  });
}

// Combines the plain text search above with one or more dropdown filters
// (Level / Batch / Semester). Each row carries the raw underlying value in
// a data-* attribute (set when the row is built, e.g. tr.dataset.level =
// s.level_arabic) so filtering matches the real value rather than however
// it happens to be displayed/translated in the cell — same approach
// already used for the bulk-fee and promote-students pickers.
//
// Keyed diff renderer: instead of wiping <tbody> and rebuilding every row
// on every reload (which is what was resetting scroll position and
// flashing the full unfiltered list back into view for a moment on every
// single edit/toggle/delete), this reconciles the existing rows against
// the fresh data by id:
//   - rows whose html hasn't changed are left completely untouched
//   - rows that changed get their innerHTML/dataset updated in place
//     (same <tr> node, so its scroll position/identity is preserved)
//   - rows no longer in the data are removed
//   - new rows are inserted
// so an active search/filter (which just toggles row.style.display) is
// never disturbed, and the admin's scroll position survives a reload.
//
// tbody: the <tbody> element to reconcile
// data: fresh array of row objects from the DB
// keyField: property that uniquely identifies a row (usually "id")
// buildRow(item): returns { html, dataset } for that item — `dataset` is
//   the { level, batch, semester, month, ... } object used by the filter
//   dropdowns (same keys as the `dataKey` values passed to enableTableFiltering)
function renderTableRowsDiff(tbody, data, keyField, buildRow) {
  if (!tbody) return;

  const existing = new Map();
  Array.from(tbody.children).forEach(tr => {
    if (tr.dataset.rowKey) existing.set(tr.dataset.rowKey, tr);
  });

  let anchor = tbody.firstChild;

  (data || []).forEach(item => {
    const key = String(item[keyField]);
    const { html, dataset } = buildRow(item);
    let tr = existing.get(key);

    if (tr) {
      existing.delete(key);
      if (tr.__lastHtml !== html) {
        tr.innerHTML = html;
        tr.__lastHtml = html;
      }
    } else {
      tr = document.createElement("tr");
      tr.dataset.rowKey = key;
      tr.innerHTML = html;
      tr.__lastHtml = html;
    }

    Object.entries(dataset || {}).forEach(([k, v]) => { tr.dataset[k] = v ?? ""; });

    if (tr !== anchor) {
      tbody.insertBefore(tr, anchor);
    } else {
      anchor = anchor.nextSibling;
    }
  });

  // Anything left in `existing` is no longer in the fresh data — remove it
  existing.forEach(tr => tr.remove());
}

// config: { searchInputId?, filters: [{ selectId, dataKey }] }
// Call again (or rely on the returned applyFilters, stashed on the table
// as _applyRowFilters) after re-rendering the tbody so an active filter
// stays applied across reloads.
function enableTableFiltering(tableId, config) {
  const table = document.getElementById(tableId);
  if (!table) return;

  function applyFilters() {
    const query = config.searchInputId
      ? (document.getElementById(config.searchInputId)?.value || "").trim().toLowerCase()
      : "";

    const active = (config.filters || []).map(f => ({
      key: f.dataKey,
      value: document.getElementById(f.selectId)?.value || "",
      match: f.match
    }));

    table.querySelectorAll("tbody tr").forEach(row => {
      if (row.querySelector("td.empty-row")) return; // leave "no data yet" row alone

      const matchesSearch = !query || row.textContent.toLowerCase().includes(query);
      const matchesFilters = active.every(f => !f.value || (f.match ? f.match(row, f.value) : (row.dataset[f.key] || "") === f.value));
      row.style.display = (matchesSearch && matchesFilters) ? "" : "none";
    });
  }

  if (config.searchInputId) {
    document.getElementById(config.searchInputId)?.addEventListener("keyup", applyFilters);
  }
  (config.filters || []).forEach(f => {
    document.getElementById(f.selectId)?.addEventListener("change", applyFilters);
  });

  table._applyRowFilters = applyFilters;
  applyFilters();
}

// Each tab builds its Batch dropdown from the rows loaded from its own
// table. This keeps historical/promoted batches filterable even when they
// no longer exist in the current students table.
function populateBatchFilterOptions(selectId, rows) {
  const select = document.getElementById(selectId);
  if (!select) return;

  const batches = [...new Set((rows || [])
    .map(row => String(row.batch || "").trim())
    .filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));

  const current = select.value;
  select.innerHTML =
    `<option value="" data-translate="All Batches">${t("All Batches")}</option>` +
    batches.map(batch =>
      `<option value="${escHtml(batch)}">${escHtml(batch)}</option>`
    ).join("");

  if (batches.includes(current)) select.value = current;
  window.reTranslate?.();
}

function enableTableSorting(tableId) {
  const table = document.getElementById(tableId);
  if (!table) return;

  table.querySelectorAll("th").forEach((th, idx) => {
    let asc = true;
    th.addEventListener("click", () => {
      const rows = Array.from(table.querySelectorAll("tbody tr"));
      rows.sort((a, b) => {
        const A = a.children[idx].innerText.toLowerCase();
        const B = b.children[idx].innerText.toLowerCase();
        return asc ? A.localeCompare(B) : B.localeCompare(A);
      });
      asc = !asc;
      rows.forEach(r => table.querySelector("tbody").appendChild(r));
    });
  });
}

/* -------------------------------------------------------
   WELCOME EMAILS
------------------------------------------------------- */
document.addEventListener("DOMContentLoaded", () => {
  const db = window.supabaseClient;
  if (!db) { console.error("Supabase client not found"); return; }

  const btn = document.getElementById("sendWelcomeEmails");
  if (!btn) return;

  btn.addEventListener("click", async () => {
    const originalText = btn.innerText;
    try {
      btn.disabled = true;
      btn.innerText = t("Sending... ⏳");

      const { data: students, error } = await db
        .from("students")
        .select("id, email, matric_number, fullname")
        .or("welcome_email_sent.is.false,welcome_email_sent.is.null");

      if (error) {
        console.error(error);
        alert(t("Failed to fetch students"));
        return;
      }

      if (!students.length) {
        alert(t("No pending welcome emails 🙂"));
        return;
      }

      let sent = 0;
      let failed = 0;
      updateEmailProgress(sent, failed, students.length);

      for (const student of students) {
        try {
          const response = await fetch(
            "https://cjrpjekmqrckozrbtwps.supabase.co/functions/v1/send-welcome-email",
            {
              method: "POST",
              headers: { "Content-Type": "application/json", "apikey": SUPABASE_PUBLISHABLE_KEY },
              body: JSON.stringify({
                email: student.email,
                fullName: student.fullname,
                matricNumber: student.matric_number
              })
            }
          );

          if (!response.ok) {
            const errData = await response.json();
            throw new Error(errData.error || errData.message || "Email failed");
          }

          await db.from("students").update({ welcome_email_sent: true }).eq("id", student.id);
          sent++;
        } catch (err) {
          console.error("Failed:", student.email, err);
          failed++;
        }
        updateEmailProgress(sent, failed, students.length);
      }

      if (failed === 0) {
        alert(t("All welcome emails sent successfully 🎉"));
      } else if (sent === 0) {
        alert(t("All emails failed to send 😢"));
      } else {
        alert(`${t("Completed 🙂")}\n${t("Sent")}: ${sent}\n${t("Failed")}: ${failed}`);
      }

    } catch (err) {
      console.error(err);
      alert(t("Unexpected error occurred"));
    } finally {
      btn.disabled = false;
      btn.innerText = originalText;
    }
  });
});

async function sendSingleEmail(student) {
  try {
    const response = await fetch(
      "https://cjrpjekmqrckozrbtwps.supabase.co/functions/v1/send-welcome-email",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "apikey": SUPABASE_PUBLISHABLE_KEY },
        body: JSON.stringify({
          email: student.email,
          fullName: student.fullname,
          matricNumber: student.matric_number
        })
      }
    );

    if (!response.ok) {
      const err = await response.json();
      throw new Error(err.message || "Email failed");
    }

    await db.from("students").update({ welcome_email_sent: true }).eq("id", student.id);
    alert(`${t("Email sent to")} ${student.fullname}`);
  } catch (err) {
    console.error(err);
    alert(`${t("Failed to send email to")} ${student.fullname}`);
  }
}

/* -------------------------------------------------------
   LOGOUT
------------------------------------------------------- */
const logoutBtn = document.getElementById("logoutBtn");
if (logoutBtn) {
  logoutBtn.addEventListener("click", async () => {
    await db.auth.signOut();
    sessionStorage.clear();
    localStorage.removeItem("rememberedEmail");
    localStorage.removeItem("loginTime");
    window.location.href = "login.html";
  });
}

/* -------------------------------------------------------
   EMAIL PROGRESS
------------------------------------------------------- */
function updateEmailProgress(sent, failed, total) {
  let box = document.getElementById("emailProgressBox");

  if (!box) {
    box = document.createElement("div");
    box.id = "emailProgressBox";
    box.style.cssText = `
      margin-top: 40px; padding: 12px; border: 1px solid #ddd;
      border-radius: 8px; background: #f9f9f9; color: #161616;
      position: fixed; top: 80px; right: 20px; width: 280px; z-index: 99999;
    `;
    document.getElementById("sendWelcomeEmails").after(box);
  }

  box.innerHTML = `
    <button id="closeEmailProgress" style="
      position: absolute; top: 6px; right: 8px; border: none;
      background: #e74c3c; color: white; width: 28px; height: 28px;
      border-radius: 50%; font-size: 16px; cursor: pointer;
      display: flex; align-items: center; justify-content: center;">
      ×
    </button>
    <strong>${t("Email Progress")}</strong><br><br>
    ✅ ${t("Sent")}: ${sent}<br>
    ❌ ${t("Failed")}: ${failed}<br>
    📊 ${t("Total")}: ${total}
  `;

  const closeBtn = document.getElementById("closeEmailProgress");
  if (closeBtn) {
    closeBtn.onclick = () => box.remove();
    closeBtn.onmouseover = () => { closeBtn.style.background = "#c0392b"; };
    closeBtn.onmouseout = () => { closeBtn.style.background = "#e74c3c"; };
  }
}

window.addEventListener("load", () => {
  updateUnreadCounter();
  setInterval(updateUnreadCounter, 10000);
});

/* -------------------------------------------------------
   CERTIFICATES
------------------------------------------------------- */
async function openCertificateModal(studentId, matric, fullname, level, batch) {
  document.getElementById("certStudentName").value = fullname;
  document.getElementById("certMatric").value = matric;
  document.getElementById("certLevel").value = level;
  document.getElementById("certBatch").value = batch || "";

  // Reset to the Per-Level tab, clear both track checkboxes, and clear the
  // Programme fields each time the modal opens, so a leftover state from
  // the last student doesn't carry over.
  switchCertModalTab("level");
  document.getElementById("certGradeNote").value = "";
  document.querySelectorAll(".certCourseCheckbox").forEach(cb => cb.checked = false);
  const programmeNameInput = document.getElementById("certProgrammeName");
  if (programmeNameInput) programmeNameInput.value = "Arabic and Islamic Studies";
  const programmeGradeInput = document.getElementById("certProgrammeGradeNote");
  if (programmeGradeInput) programmeGradeInput.value = "";
  const programmeAvgHint = document.getElementById("certProgrammeAvgHint");
  if (programmeAvgHint) programmeAvgHint.textContent = "";

  window.certStudentData = { studentId, matric, fullname, level, batch };

  // Show the modal right away — the track checkboxes are static HTML, no
  // fetch needed for them anymore. Only the certs-history list below still
  // needs a Supabase round trip.
  openModal("certificateModal");

  // Fire-and-forget: pulls this student's released grades for this level
  // and drops the average % straight into the Grade Note field, so the
  // admin doesn't have to look it up and retype it by hand. Runs alongside
  // the certs-history fetch below rather than blocking on it.
  autofillCertGradeNote(matric, level);

  // Same idea, but for the Full Programme tab: averages every released
  // grade across ALL of this student's levels (not just the current one)
  // and maps that onto a Distinction/Merit/Credit/Pass classification.
  autofillProgrammeGradeNote(matric);

  const { data: existing } = await db
    .from("certificates")
    .select("id, course_name, grade_note, revoked, cert_type, issued_at")
    .eq("matric_number", matric)
    .eq("deleted", false);

  renderExistingCerts(existing || []);
}

// Classification cutoffs, agreed with the institute:
//   Distinction >= 70%, Merit >= 60%, Credit >= 50%, Pass otherwise
// (including below 40% — a completed programme is still a completed
// programme, so nobody who finishes ends up with no classification at all).
function classifyOverallAverage(average) {
  if (average >= 70) return "Distinction";
  if (average >= 60) return "Merit";
  if (average >= 50) return "Credit";
  return "Pass";
}

// Computes "sum(total_score) / count" across EVERY released grade this
// student has, across every level — the cumulative programme average —
// and writes the resulting classification word into
// #certProgrammeGradeNote (e.g. "Distinction"). The programme certificate
// template (my-certificate.html) renders this raw, bold and large as
// "with DISTINCTION" — it expects a word, not a percentage, unlike the
// per-level cert's numeric grade note.
async function autofillProgrammeGradeNote(matric) {
  const noteField = document.getElementById("certProgrammeGradeNote");
  const hintField = document.getElementById("certProgrammeAvgHint");
  if (!noteField || !matric) return;

  try {
    const { data: grades, error } = await db
      .from("grades")
      .select("total_score")
      .eq("matric_number", matric)
      .eq("released", true);

    if (error) throw error;

    // Same staleness/overwrite guards as the per-level version: bail if the
    // modal's moved on to a different student, or the admin already typed
    // something in while this was loading.
    if (window.certStudentData?.matric !== matric) return;
    if (noteField.value.trim() !== "") return;

    if (!grades || grades.length === 0) return; // nothing released yet — leave blank for manual entry

    const total = grades.reduce((sum, g) => sum + (Number(g.total_score) || 0), 0);
    const average = total / grades.length;
    const classification = classifyOverallAverage(average);

    noteField.value = classification;
    if (hintField) {
      hintField.textContent =
        `${t("Based on an overall average of")} ${average.toFixed(2)}% ${t("across")} ${grades.length} ${t("released grade(s), all levels combined.")}`;
    }
  } catch (err) {
    console.error("Auto-fill programme grade note error:", err);
    // Fails silently — the admin can still type the note in by hand.
  }
}

// Computes "sum(total_score) / count" across every RELEASED grade row this
// student has for this level — First + Second semester combined, matching
// the same "Level Average" math the transcript PDF already uses — and
// writes it into #certGradeNote as a plain "85.20%" value. The certificate
// template (my-certificate.html) already wraps this in
// "with a total score of ___", so no extra wording belongs here; typing
// a custom note starting with "with..." still overrides it downstream.
async function autofillCertGradeNote(matric, level) {
  const noteField = document.getElementById("certGradeNote");
  if (!noteField || !matric || !level) return;

  try {
    const { data: grades, error } = await db
      .from("grades")
      .select("total_score")
      .eq("matric_number", matric)
      .eq("level_arabic", level)
      .eq("released", true);

    if (error) throw error;

    // The admin may have already closed this modal / opened a different
    // student before this resolves — only apply the result if it's still
    // relevant, and never stomp text the admin has started typing meanwhile.
    if (window.certStudentData?.matric !== matric || window.certStudentData?.level !== level) return;
    if (noteField.value.trim() !== "") return;

    if (!grades || grades.length === 0) return; // nothing released yet — leave blank for manual entry

    const total = grades.reduce((sum, g) => sum + (Number(g.total_score) || 0), 0);
    const average = total / grades.length;
    noteField.value = `${average.toFixed(2)}%`;
  } catch (err) {
    console.error("Auto-fill grade note error:", err);
    // Fails silently — the admin can still type the note in by hand.
  }
}

// Toggles which certificate-type panel is shown inside the Issue
// Certificate modal (Per-Level vs Full Programme), without affecting the
// shared student-info fields or the certs-history list below it.
function switchCertModalTab(tab) {
  document.querySelectorAll("#certificateModal .cert-type-tab").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.certTab === tab);
  });
  document.getElementById("certLevelPanel").classList.toggle("active", tab === "level");
  document.getElementById("certProgrammePanel").classList.toggle("active", tab === "programme");
}
window.switchCertModalTab = switchCertModalTab;

function renderExistingCerts(certs) {
  const old = document.getElementById("existingCertsList");
  if (old) old.remove();
  if (!certs || certs.length === 0) return;

  const container = document.getElementById("certHistoryScroll");
  if (!container) return;
  const div = document.createElement("div");
  div.id = "existingCertsList";

  div.innerHTML = `
    <h3 class="cert-history-title">${t("Issued Certificates")}</h3>
    <div class="table-container cert-history-table-wrap">
      <table class="cert-history-table">
        <thead>
          <tr>
            <th>${t("Type")}</th>
            <th>${t("Course")}</th>
            <th>${t("Grade Note")}</th>
            <th>${t("Status")}</th>
            <th>${t("Actions")}</th>
          </tr>
        </thead>
        <tbody>
          ${certs.map(c => `
            <tr>
              <td>${c.cert_type === "programme"
                  ? `<span class="badge badge-type-programme" style="font-size:0.75rem;">${t("Programme")}</span>`
                  : `<span class="badge badge-info" style="font-size:0.75rem;">${t("Level")}</span>`
                }</td>
              <td>${c.course_name}</td>
              <td class="cert-grade-note">${c.grade_note || "—"}</td>
              <td>
                ${c.revoked
                  ? `<span class="badge badge-danger">${t("Revoked")}</span>`
                  : `<span class="badge badge-success">${t("Active")}</span>`
                }
              </td>
              <td>
                <div class="table-row-actions">
                  ${c.revoked ? "" : `
                    <button class="btn btn-small" onclick="downloadCertificateAsAdmin(this, '${c.id}', '${c.cert_type}', '${c.course_name.replace(/'/g, "\\'")}', '${(c.grade_note || "").replace(/'/g, "\\'")}', '${c.issued_at}')">
                      ⬇️ ${t("Download")}
                    </button>
                  `}
                  ${c.revoked
                    ? `<button class="btn btn-save btn-small" onclick="restoreCertificate('${c.id}')">${t("Restore")}</button>`
                    : `<button class="btn btn-edit btn-small"
                        onclick="editCertificate('${c.id}', '${c.course_name.replace(/'/g, "\\'")}', '${(c.grade_note || "").replace(/'/g, "\\'")}')">
                        ${t("Edit")}
                      </button>
                      <button class="btn btn-delete btn-small" onclick="revokeCertificate('${c.id}')">
                        ${t("Revoke")}
                      </button>`
                  }
                  <button class="btn btn-delete btn-icon-only" onclick="deleteCertificate('${c.id}')" title="${t('Move to Trash')}">
                    🚮
                  </button>
                  <button class="btn btn-danger btn-icon-only" onclick="permanentDeleteCertificate('${c.id}')" title="${t('Permanently Delete')}">
                    🗑️
                  </button>
                </div>
              </td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;

  container.appendChild(div);
}

// Entry point for the "Issue Certificate" button — dispatches to the
// Per-Level or Full Programme flow based on whichever tab is active.
async function issueCertificate() {
  const activeTab = document.querySelector("#certificateModal .cert-type-tab.active")?.dataset.certTab || "level";
  if (activeTab === "programme") {
    await issueFullProgrammeCertificate();
  } else {
    await issueLevelCertificate();
  }
}

async function issueLevelCertificate() {
  const { matric, fullname, level, batch } = window.certStudentData || {};
  const checkedCourses = Array.from(document.querySelectorAll(".certCourseCheckbox:checked"))
    .map(cb => cb.value)
    .sort(); // canonical order so duplicate-detection isn't fooled by checkbox click order
  const course_name = checkedCourses.join(", ");

  if (!matric || !fullname || !level || checkedCourses.length === 0) {
    alert(t("Please select at least one track (Arabic and/or Islamic) before issuing."));
    return;
  }

  const { data: freshCerts } = await db
    .from("certificates")
    .select("id, course_name, revoked")
    .eq("matric_number", matric)
    .eq("cert_type", "level")
    .eq("deleted", false);

  const alreadyIssued = (freshCerts || []).find(
    c => c.course_name === course_name && !c.revoked
  );

  if (alreadyIssued) {
    alert(`${t("An active certificate for")} "${course_name}" ${t("already exists for this student.")}`);
    return;
  }

  const grade_note = document.getElementById("certGradeNote")?.value.trim() || "";

  // Insert only the real columns that exist in the certificates table
  const { data: newCert, error } = await db.from("certificates").insert([{
    matric_number: matric,
    student_name: fullname,
    course_name: course_name,
    level: level,
    batch: batch || null,
    issued_by: "Al-Bayan Arabic Institute Online",
    grade_note: grade_note,
    cert_type: "level",
    deleted: false
  }]).select("id").single();

  if (error) {
    console.error("Certificate insert error:", error);
    alert(t("Failed to issue certificate. See console."));
    return;
  }

  await sendNotification(
    matric,
    t("Certificate Issued"),
    JSON.stringify({ key: "CERTIFICATE_LEVEL_ISSUED", data: { level } }),
    undefined,
    newCert ? { table: "certificates", id: newCert.id } : null
  );

  closeModal("certificateModal");
  showToast(`${t("Certificate issued to")} ${fullname} ✅`);
}

async function issueFullProgrammeCertificate() {
  const { matric, fullname, batch } = window.certStudentData || {};
  const programme_name = document.getElementById("certProgrammeName")?.value.trim();

  if (!matric || !fullname || !programme_name) {
    alert(t("Please enter a programme name before issuing."));
    return;
  }

  // At most one active Full Programme certificate per student — it's a
  // one-time award, unlike per-level certs which can stack up.
  const { data: freshCerts } = await db
    .from("certificates")
    .select("id, revoked")
    .eq("matric_number", matric)
    .eq("cert_type", "programme")
    .eq("deleted", false);

  const alreadyIssued = (freshCerts || []).find(c => !c.revoked);

  if (alreadyIssued) {
    alert(t("An active Full Programme certificate already exists for this student."));
    return;
  }

  const grade_note = document.getElementById("certProgrammeGradeNote")?.value.trim() || "";

  const { data: newCert, error } = await db.from("certificates").insert([{
    matric_number: matric,
    student_name: fullname,
    course_name: programme_name,
    level: "Full Programme",
    batch: batch || null,
    issued_by: "Al-Bayan Arabic Institute Online",
    grade_note: grade_note,
    cert_type: "programme",
    deleted: false
  }]).select("id").single();

  if (error) {
    console.error("Programme certificate insert error:", error);
    alert(t("Failed to issue certificate. See console."));
    return;
  }

  await sendNotification(
    matric,
    t("Certificate Issued"),
    JSON.stringify({ key: "CERTIFICATE_ISSUED", data: { course: programme_name } }),
    undefined,
    newCert ? { table: "certificates", id: newCert.id } : null
  );

  closeModal("certificateModal");
  showToast(`${t("Full Programme certificate issued to")} ${fullname} ✅`);
}

// Generates the exact same PDF the student portal would, for a student who
// can't access the portal themselves. Uses window.certStudentData (set when
// the certificate modal opened) for name/matric/level/batch — the same
// fields the student-side download buttons rely on. Works on whichever
// student's modal is currently open, since that's the data available here.
async function downloadCertificateAsAdmin(btn, certId, certType, courseName, gradeNote, issuedAt) {
  const { matric, fullname, level, batch } = window.certStudentData || {};
  if (!matric || !fullname) {
    alert(t("Reopen this student's certificate tab first, then try downloading again."));
    return;
  }
  if (typeof downloadCertificate !== "function" || typeof downloadFullProgrammeCertificate !== "function") {
    alert(t("Certificate PDF generator failed to load. Check your connection and refresh."));
    return;
  }

  await withButtonLoading(btn, `⏳ ${t("Generating...")}`, async () => {
    try {
      if (certType === "programme") {
        await downloadFullProgrammeCertificate(certId, fullname, matric, courseName, batch, issuedAt, gradeNote);
      } else {
        await downloadCertificate(certId, fullname, matric, courseName, level, batch, issuedAt, gradeNote);
      }
    } catch (e) {
      console.error("Admin certificate download failed:", e);
      alert(t("Failed to generate the certificate PDF. See console."));
    }
  });
}

// Puts a button into a disabled "loading" state for the duration of an
// async action, then restores its original content/state no matter how
// the action ends (success, error, or thrown). Used by the certificate
// download buttons, which can take a moment (Arabic font load, image
// embed) with nothing else on screen to show it's working.
async function withButtonLoading(btn, loadingLabel, action) {
  if (!btn) { await action(); return; }

  const originalHTML = btn.innerHTML;
  const originalDisabled = btn.disabled;
  btn.disabled = true;
  btn.innerHTML = loadingLabel;

  try {
    await action();
  } finally {
    btn.innerHTML = originalHTML;
    btn.disabled = originalDisabled;
  }
}

async function revokeCertificate(certId) {
  if (!confirm(t("Revoke this certificate? The student will no longer see it."))) return;

  const { error } = await db.from("certificates").update({ revoked: true }).eq("id", certId);

  if (error) { alert(t("Failed to revoke certificate.")); return; }

  showToast(t("Certificate revoked."));
  await refreshCertViews();
}

async function restoreCertificate(certId) {
  if (!confirm(t("Restore this certificate? The student will see it again."))) return;

  const { error } = await db.from("certificates").update({ revoked: false }).eq("id", certId);

  if (error) { alert(t("Failed to restore certificate.")); return; }

  showToast(t("Certificate restored ✅"));
  await refreshCertViews();
}

function editCertificate(certId, currentCourse, currentGradeNote, studentLabel) {
  const old = document.getElementById("certEditForm");
  if (old) old.remove();

  // Modal open (editing from a student record) -> inline into its history
  // list, as before. Otherwise (editing from the Certificates tab's own
  // registry) -> inline into that table's own edit slot instead.
  const modalOpen = document.getElementById("certificateModal")?.classList.contains("show");
  const container = modalOpen
    ? document.getElementById("certHistoryScroll")
    : document.getElementById("certRegistryEditSlot");
  if (!container) return;

  const form = document.createElement("div");
  form.id = "certEditForm";
  form.style.cssText = `
    margin-top: 16px; padding: 16px;
    background: var(--surface-color);
    border: 1px solid var(--border-color); border-radius: 8px;
  `;

  form.innerHTML = `
    <h3 style="margin-bottom:12px; font-size:1rem;">${t("Edit Certificate")}${studentLabel ? ` — ${studentLabel}` : ""}</h3>
    <label style="font-weight:600; font-size:0.9rem;">${t("Course Name(s)")}</label>
    <input type="text" id="editCertCourse" value="${currentCourse}"
      placeholder="${t("For multiple courses, separate with a comma")}"
      style="width:100%; padding:8px; margin:6px 0 12px; border-radius:6px; border:1px solid #ccc; font-size:0.9rem;">
    <label style="font-weight:600; font-size:0.9rem;">${t("Grade Note")}</label>
    <input type="text" id="editCertGradeNote" value="${currentGradeNote}"
      placeholder="${t("e.g. with a total score of 85%")}"
      style="width:100%; padding:8px; margin:6px 0 12px; border-radius:6px; border:1px solid #ccc; font-size:0.9rem;">
    <div style="display:flex; gap:10px;">
      <button class="btn btn-save" style="font-size:0.85rem;" onclick="saveCertificateEdit('${certId}')">
        ${t("Save Changes")}
      </button>
      <button class="btn btn-cancel" style="font-size:0.85rem;"
        onclick="document.getElementById('certEditForm').remove()">
        ${t("Cancel")}
      </button>
    </div>
  `;

  container.appendChild(form);
  form.scrollIntoView({ behavior: "smooth" });
}

async function saveCertificateEdit(certId) {
  const course_name = document.getElementById("editCertCourse")?.value.trim();
  const grade_note = document.getElementById("editCertGradeNote")?.value.trim();

  if (!course_name) {
    alert(t("Course name cannot be empty."));
    return;
  }

  const { error } = await db
    .from("certificates")
    .update({ course_name, grade_note })
    .eq("id", certId);

  if (error) {
    console.error("Edit certificate error:", error);
    alert(t("Failed to update certificate."));
    return;
  }

  showToast(t("Certificate updated ✅"));
  document.getElementById("certEditForm")?.remove();

  await refreshCertViews();
}

// Soft delete — moves the certificate to trash (hidden from views, but
// still in Supabase, recoverable). Previously this function's confirm/
// toast text incorrectly said "permanently deleted" even though it only
// set deleted = true — fixed below. Use permanentDeleteCertificate() for
// an actual, irreversible delete.
async function deleteCertificate(certId) {
  if (!confirm(t("Move this certificate to Trash?\n\nIt will be hidden from the student and this list. Use the permanent delete (🗑️) option to remove it from Supabase for good."))) return;

  const { data, error } = await db
    .from("certificates")
    .update({ deleted: true })
    .eq("id", certId)
    .select();

  if (error) {
    console.error("Delete certificate error:", error);
    alert(t("Failed to delete certificate.") + " " + error.message);
    return;
  }

  if (!data || data.length === 0) {
    alert(t("Nothing was updated — check RLS policies in Supabase."));
    return;
  }

  showToast(t("Certificate moved to trash 🗑"));
  await refreshCertViews();
}

// Permanent delete — actually removes the row from Supabase.
async function permanentDeleteCertificate(certId) {
  if (!confirm(t("Permanently delete this certificate?\n\nThis cannot be undone."))) return;

  const { data, error } = await db.from("certificates").delete().eq("id", certId).select();

  if (error) {
    console.error("Permanent delete certificate error:", error);
    alert(t("Failed to permanently delete certificate.") + " " + error.message);
    return;
  }

  if (!data || data.length === 0) {
    alert(t("Nothing was deleted — check your Supabase RLS DELETE policy for this table."));
    return;
  }

  showToast(t("Certificate permanently deleted 🗑"));
  await refreshCertViews();
}
window.permanentDeleteCertificate = permanentDeleteCertificate;

// Refreshes whichever certificate view is currently relevant — the
// student's certificate modal (if open) and/or the registry tab table.
async function refreshCertViews() {
  if (window.certStudentData) {
    const { studentId, matric, fullname, level, batch } = window.certStudentData;
    closeModal("certificateModal");
    await openCertificateModal(studentId, matric, fullname, level, batch);
  }
  if (typeof loadCertificatesRegistryData === "function") {
    loadCertificatesRegistryData();
  }
}

/* -------------------------------------------------------
   COURSES — EDIT
   (Delete / Permanent Delete now handled by the generic
   softDelete()/permanentDelete() helpers — see DELETE ACTIONS section)
------------------------------------------------------- */
async function editCourse(id, currentName, currentLevel) {
  document.getElementById("courseName").value = currentName;

  document.querySelectorAll(".courseLevelCheckbox").forEach(cb => cb.checked = false);

  const { data: levelRows, error } = await db
    .from("course_levels")
    .select("level")
    .eq("course_id", id);

  if (error) console.error("Load course levels error:", error);

  const levels = (levelRows && levelRows.length)
    ? levelRows.map(r => r.level)
    : (currentLevel ? [currentLevel] : []); // fallback for courses not yet backfilled

  levels.forEach(lvl => {
    const cb = document.querySelector(`.courseLevelCheckbox[value="${lvl}"]`);
    if (cb) cb.checked = true;
  });

  window.editingCourseId = id;

  const btn = document.querySelector("[onclick='addCourse()']");
  if (btn) btn.innerHTML = `<i class="fa-solid fa-pen"></i> <span>${t("Update Course")}</span>`;

  document.getElementById("courseName").scrollIntoView({ behavior: "smooth" });
}

/* -------------------------------------------------------
   ADMIN MY PROFILE
------------------------------------------------------- */
async function loadAdminProfile() {
  try {
    const { data: { user } } = await db.auth.getUser();
    if (!user) return;

    const { data: profile, error } = await db
      .from("profiles")
      .select("full_name, role, staff_type, department, phone, country, state, address, email, passport_url")
      .eq("id", user.id)
      .single();

    if (error || !profile) return;

    // Profile card
    const photoEl = document.getElementById("adminProfilePhoto");
    if (photoEl) photoEl.src = profile.passport_url || "passport-placeholder.png";

    const nameEl = document.getElementById("adminProfileName");
    if (nameEl) nameEl.textContent = profile.full_name || "—";

    const typeDeptEl = document.getElementById("adminProfileTypeDept");
    if (typeDeptEl) {
      const dept = profile.department
        ? profile.department.charAt(0).toUpperCase() + profile.department.slice(1)
        : "";
      typeDeptEl.textContent = dept || profile.role || "";
    }

    const roleTagEl = document.getElementById("adminRoleTag");
    if (roleTagEl) {
      const tagMap = {
        mudeer: "#Director", assistant_mudeer: "#Asst. Director",
        h_o_d: "#Head of Department",
        bursar: "#Bursar", registrar: "#Registrar", teacher: "#Teacher"
      };
      const classMap = {
        mudeer: "badge-success", assistant_mudeer: "badge-info",
        h_o_d: "badge-info",
        bursar: "badge-warning", registrar: "badge-default", teacher: "badge-teacher"
      };
      roleTagEl.textContent = tagMap[profile.role] || "#Staff";
      roleTagEl.className = `badge admin-role-badge ${classMap[profile.role] || "badge-default"}`;
    }

    // Form fields
    const fnEl = document.getElementById("adminFullName");
    if (fnEl) fnEl.value = profile.full_name || "";

    const emailEl = document.getElementById("adminEmail");
    if (emailEl) emailEl.value = user.email || profile.email || "";

    const phoneEl = document.getElementById("adminPhone");
    if (phoneEl) phoneEl.value = profile.phone || "";

    const countryEl = document.getElementById("adminCountry");
    if (countryEl) countryEl.value = profile.country || "";

    const stateEl = document.getElementById("adminState");
    if (stateEl) stateEl.value = profile.state || "";

    const addressEl = document.getElementById("adminAddress");
    if (addressEl) addressEl.value = profile.address || "";

    const deptEl = document.getElementById("adminDepartment");
    if (deptEl) deptEl.value = profile.department || "";

  } catch (e) {
    console.error("loadAdminProfile error:", e);
  }
}

async function saveAdminProfile() {
  const btn = document.getElementById("saveAdminProfileBtn");
  setLoading(btn, true);

  try {
    const { data: { user } } = await db.auth.getUser();
    if (!user) return;

    const full_name = document.getElementById("adminFullName")?.value.trim();
    const phone = document.getElementById("adminPhone")?.value.trim();
    const country = document.getElementById("adminCountry")?.value.trim();
    const state = document.getElementById("adminState")?.value.trim();
    const address = document.getElementById("adminAddress")?.value.trim();
    const department = document.getElementById("adminDepartment")?.value;
    const passportFile = document.getElementById("adminPassportFile")?.files[0];

    if (!full_name) {
      alert(t("Full name is required"));
      return;
    }

    let passport_url = null;
    let passport_path = null;

    if (passportFile) {
      if (!passportFile.type.startsWith("image/")) {
        alert(t("Only image files are allowed"));
        return;
      }
      if (passportFile.size > 8 * 1024 * 1024) {
        alert(t("Passport image is too large (max 8MB)"));
        return;
      }

      let uploadFile;
      try {
        uploadFile = await compressImageFile(passportFile, {
          maxWidth: 500,
          maxHeight: 500,
          quality: 0.75,
          maxSizeKB: 150
        });
      } catch (compressErr) {
        console.warn("Passport compression failed, uploading original:", compressErr);
        uploadFile = passportFile;
      }

      const fileName = `admin_${Date.now()}_${Math.floor(Math.random() * 9999)}.jpg`;

      const { error: uploadError } = await db.storage
        .from("passports")
        .upload(fileName, uploadFile, {
          cacheControl: "31536000", // filenames are unique per upload, safe to cache for a year
          contentType: "image/jpeg"
        });

      if (uploadError) throw uploadError;

      const { data: publicData } = db.storage
        .from("passports")
        .getPublicUrl(fileName);

      passport_url = publicData.publicUrl;
      passport_path = fileName;
    }

    const updatePayload = {
      full_name,
      phone,
      // Only touch these when the input exists on the page, so a missing
      // input can never wipe saved values.
      ...(document.getElementById("adminCountry") ? { country: country || null } : {}),
      ...(document.getElementById("adminState")   ? { state:   state   || null } : {}),
      ...(document.getElementById("adminAddress") ? { address: address || null } : {}),
      department,
      ...(passport_url ? { passport_url, passport_path } : {})
    };

    const { error } = await db
      .from("profiles")
      .update(updatePayload)
      .eq("id", user.id);

    if (error) throw error;

    // Update session name
    sessionStorage.setItem("full_name", full_name);

    showToast(t("Profile updated successfully"));
    loadAdminProfile();
    setDashboardGreeting();

  } catch (e) {
    console.error("saveAdminProfile error:", e);
    alert(t("Failed to save profile. See console."));
  } finally {
    setLoading(btn, false);
  }
}

/* -------------------------------------------------------
   ADMIN MY PAYMENTS TAB
------------------------------------------------------- */
async function loadAdminMyPayments() {
  const tbody = document.getElementById("adminMyPaymentsBody");
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="7" class="empty-row">
    <i class="fa-solid fa-spinner fa-spin"></i> ${t("Loading payments...")}
  </td></tr>`;

  try {
    const { data: { user } } = await db.auth.getUser();
    if (!user) return;

    // Fetch salary from profiles
    const { data: profile } = await db
      .from("profiles")
      .select("monthly_salary")
      .eq("id", user.id)
      .single();

    const monthlySalary = profile?.monthly_salary || 0;
    const monthlyEl = document.getElementById("adminPaySummaryMonthly");
    if (monthlyEl) monthlyEl.textContent = "₦" + Number(monthlySalary).toLocaleString();

    // Fetch payment records
    const { data, error } = await db
      .from("staff_payments")
      .select("*")
      .eq("staff_id", user.id)
      .order("year",  { ascending: false })
      .order("month", { ascending: false });

    if (error) throw error;

    const paidCountEl = document.getElementById("adminPaySummaryPaidCount");
    const totalEl     = document.getElementById("adminPaySummaryTotal");

    if (!data || data.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-row">${t("No payment records yet.")}</td></tr>`;
      if (paidCountEl) paidCountEl.textContent = "0";
      if (totalEl)     totalEl.textContent     = "₦0";
      return;
    }

    const months  = ["","January","February","March","April","May","June",
                     "July","August","September","October","November","December"];
    const symbols = { NGN:"₦", USD:"$", EUR:"€", GBP:"£" };
    const statusClass = { paid:"badge-success", partial:"badge-warning", unpaid:"badge-danger" };

    const paidRows  = data.filter(p => p.status === "paid" || p.status === "partial");
    const totalPaid = paidRows.reduce((sum, p) => sum + Number(p.amount_paid || 0), 0);

    if (paidCountEl) paidCountEl.textContent = paidRows.length;
    if (totalEl)     totalEl.textContent     = "₦" + Math.round(totalPaid).toLocaleString();

    tbody.innerHTML = data.map(p => `
      <tr>
        <td>${t(months[p.month] || String(p.month))}</td>
        <td>${p.year}</td>
        <td>${(symbols[p.currency] || p.currency || "₦") + Number(p.amount_paid || 0).toLocaleString()}</td>
        <td>${p.currency || "NGN"}</td>
        <td><span class="badge ${statusClass[p.status] || "badge-default"}">${t(p.status)}</span></td>
        <td>${p.paid_on || "—"}</td>
        <td>${p.note   || "—"}</td>
      </tr>
    `).join("");

    window.reTranslate?.();

  } catch (e) {
    console.error("loadAdminMyPayments error:", e);
    const tbody = document.getElementById("adminMyPaymentsBody");
    if (tbody) tbody.innerHTML = `<tr><td colspan="7" class="empty-row">${t("Failed to load payments.")}</td></tr>`;
  }
}


/* -------------------------------------------------------
   POPULATE CERTIFICATE TAB MAIN TABLE
   Real columns: id, matric_number, student_name, course_name,
                 level, issued_by, issued_at, deleted, revoked, grade_note
------------------------------------------------------- */
async function loadCertificatesRegistryData() {
  try {
    const { data, error } = await window.supabaseClient
      .from('certificates')
      .select('id, matric_number, student_name, course_name, level, batch, issued_by, issued_at, revoked, grade_note, cert_type')
      .eq('deleted', false)
      .order('issued_at', { ascending: false });

    const tbody = document.getElementById("certRegistryTabBody");
    if (!tbody) return;

    if (error) {
      console.error("Error reading certificates table:", error);
      tbody.innerHTML = `<tr><td colspan="9" class="empty-row" style="color:red;">${t("Error loading certificate records.")}</td></tr>`;
      return;
    }

    // Cached full set so filter-chip clicks re-render instantly without
    // a fresh round trip to Supabase.
    window.certRegistryData = data || [];

    const activeChip = document.querySelector(".cert-filter-chip.active");
    renderCertRegistryRows(activeChip?.dataset.registryFilter || "all");

    window.reTranslate?.();
  } catch (err) {
    console.error("Cert dashboard view render failure:", err);
  }
}

// Renders the registry table body from the cached data, filtered by
// cert_type ("all" | "level" | "programme").
function renderCertRegistryRows(filter) {
  const tbody = document.getElementById("certRegistryTabBody");
  if (!tbody) return;

  const all = window.certRegistryData || [];
  const data = filter === "all" ? all : all.filter(c => (c.cert_type || "level") === filter);

  populateCertBatchFilter();
  const certTable = document.getElementById("cert-registry-table");
  if (certTable && !certTable.dataset.filteringBound) {
    certTable.dataset.filteringBound = "1";
    enableTableFiltering("cert-registry-table", {
      searchInputId: "searchCertRegistry",
      filters: [
        { selectId: "certLevelFilter", dataKey: "level" },
        { selectId: "certBatchFilter", dataKey: "batch" },
        { selectId: "certStatusFilter", dataKey: "status" }
      ]
    });
  }

  if (data.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="empty-row">${t("No certificates issued yet.")}</td></tr>`;
    return;
  }

  tbody.innerHTML = data.map(c => {
    const formattedDate = c.issued_at ? new Date(c.issued_at).toLocaleDateString() : "—";
    const statusBadge = c.revoked
      ? `<span class="badge badge-danger" style="font-size:0.75rem;">${t("Revoked")}</span>`
      : `<span class="badge badge-success" style="font-size:0.75rem;">${t("Active")}</span>`;
    const typeBadge = c.cert_type === "programme"
      ? `<span class="badge badge-type-programme" style="font-size:0.75rem;">${t("Programme")}</span>`
      : `<span class="badge badge-info" style="font-size:0.75rem;">${t("Level")}</span>`;
    return `
      <tr data-level="${c.level || ""}" data-batch="${c.batch || ""}" data-status="${c.revoked ? "revoked" : "active"}">
        <td><strong>${c.student_name || "—"}</strong></td>
        <td><code style="font-size:0.85rem;">${c.matric_number || "—"}</code></td>
        <td>${typeBadge}</td>
        <td>${c.course_name || "—"}</td>
        <td><span class="badge badge-info">${c.level || "—"}</span></td>
        <td>${c.batch || "—"}</td>
        <td>${statusBadge}</td>
        <td>${formattedDate}</td>
        <td>
          <div class="table-row-actions">
            ${c.revoked
              ? `<button class="btn btn-save btn-small" onclick="restoreCertificate('${c.id}')">${t("Restore")}</button>`
              : `
                <button class="btn btn-icon-only" onclick="downloadCertificateFromRegistry(this, '${c.id}')" title="${t('Download')}">
                  ⬇️
                </button>
                <button class="btn btn-edit btn-icon-only"
                  onclick="editCertificate('${c.id}', '${c.course_name.replace(/'/g, "\\'")}', '${(c.grade_note || "").replace(/'/g, "\\'")}', '${(c.student_name || "").replace(/'/g, "\\'")}')"
                  title="${t('Edit')}">
                  ✏️
                </button>
                <button class="btn btn-delete btn-small" onclick="revokeCertificate('${c.id}')">
                  ${t("Revoke")}
                </button>
              `
            }
            <button class="btn btn-delete btn-icon-only" onclick="deleteCertificate('${c.id}')" title="${t('Move to Trash')}">
              🚮
            </button>
            <button class="btn btn-danger btn-icon-only" onclick="permanentDeleteCertificate('${c.id}')" title="${t('Permanently Delete')}">
              🗑️
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join("");

  certTable?._applyRowFilters?.();
}

// Generates the certificate PDF straight from the Certificates tab's own
// registry row -- no need to open the student's record first. Every field
// the PDF needs (name, matric, level, batch, course, grade note, date) is
// already in window.certRegistryData from the last load, so this looks the
// row up by id instead of re-fetching.
async function downloadCertificateFromRegistry(btn, certId) {
  const c = (window.certRegistryData || []).find(row => String(row.id) === String(certId));
  if (!c) {
    alert(t("Couldn't find that certificate. Refresh the Certificates tab and try again."));
    return;
  }
  if (typeof downloadCertificate !== "function" || typeof downloadFullProgrammeCertificate !== "function") {
    alert(t("Certificate PDF generator failed to load. Check your connection and refresh."));
    return;
  }

  await withButtonLoading(btn, "⏳", async () => {
    try {
      if (c.cert_type === "programme") {
        await downloadFullProgrammeCertificate(c.id, c.student_name, c.matric_number, c.course_name, c.batch, c.issued_at, c.grade_note);
      } else {
        await downloadCertificate(c.id, c.student_name, c.matric_number, c.course_name, c.level, c.batch, c.issued_at, c.grade_note);
      }
    } catch (e) {
      console.error("Registry certificate download failed:", e);
      alert(t("Failed to generate the certificate PDF. See console."));
    }
  });
}

// Batch options come from the certificates themselves (so you only ever
// see batches that actually have certificates), and the current
// selection is kept if it still exists.
function populateCertBatchFilter() {
  const select = document.getElementById("certBatchFilter");
  if (!select) return;
  const batches = [...new Set((window.certRegistryData || []).map(c => c.batch).filter(Boolean))].sort();
  const current = select.value;
  select.innerHTML = `<option value="" data-translate="All Batches">${t("All Batches")}</option>` +
    batches.map(b => `<option value="${b}">${b}</option>`).join("");
  if (batches.includes(current)) select.value = current;
}

// Filter-chip click handler — All / Per-Level / Full Programme, above the
// Issued Certificates History table.
function filterCertRegistry(filter, btnEl) {
  document.querySelectorAll(".cert-filter-chip").forEach(chip => chip.classList.remove("active"));
  btnEl.classList.add("active");
  renderCertRegistryRows(filter);
}
window.filterCertRegistry = filterCertRegistry;

// Bind it to the window scope so your switchDashTab handles it instantly
window.fetchAndRenderCertRegistry = loadCertificatesRegistryData;


/* -------------------------------------------------------
   AUTONOMOUS DELETED TAB PANEL (STANDALONE TRASH BIN)
------------------------------------------------------- */
/* -------------------------------------------------------
   CONSOLIDATED TRASH BIN (tab-deleted)
   One panel, one table — switch which entity's soft-deleted
   rows are shown using the category chips. Each category
   defines its own columns + how to read each row's "match" key
   (a plain id for most tables, matric_number+month for fees).
------------------------------------------------------- */
const TRASH_CATEGORIES = {
  students: {
    labelKey: "Students",
    table: "students",
    orderCol: "fullname",
    ascending: true,
    headers: () => [t("Photo"), t("Matric"), t("Name"), t("Email"), t("Country"), t("Level"), t("Batch")],
    row: s => `
      <td><img src="${s.passport_url || 'passport-placeholder.png'}" class="passport-thumb" loading="lazy" style="width:35px;height:35px;border-radius:50%;object-fit:cover;"></td>
      <td>${s.matric_number || "—"}</td>
      <td><strong>${s.fullname || "—"}</strong></td>
      <td>${s.email || "—"}</td>
      <td>${s.country || "—"}</td>
      <td>${s.level_arabic || "—"}</td>
      <td>${s.batch || "—"}</td>
    `,
    match: s => ({ id: s.id })
  },
  payments: {
    labelKey: "Payments",
    table: "payments",
    orderCol: "created_at",
    ascending: false,
    headers: () => [t("Student Name"), t("Matric Number"), t("Amount"), t("Month"), t("Batch")],
    row: p => `
      <td>${p.student_name || "—"}</td>
      <td>${p.matric_number || "—"}</td>
      <td>${p.amount != null ? Number(p.amount).toLocaleString() : "—"}</td>
      <td>${p.month || "—"}</td>
      <td>${p.batch || "—"}</td>
    `,
    match: p => ({ id: p.id })
  },
  grades: {
    labelKey: "Grades",
    table: "grades",
    orderCol: "created_at",
    ascending: false,
    headers: () => [t("Student Name"), t("Matric Number"), t("Course"), t("Semester"), t("Batch")],
    row: g => `
      <td>${g.student_name || "—"}</td>
      <td>${g.matric_number || "—"}</td>
      <td>${g.course || "—"}</td>
      <td>${g.semester || "—"}</td>
      <td>${g.batch || "—"}</td>
    `,
    match: g => ({ id: g.id })
  },
  schedule: {
    labelKey: "Schedule",
    table: "schedule",
    orderCol: "created_at",
    ascending: false,
    headers: () => [t("Course"), t("Level"), t("Batch"), t("Date"), t("Time")],
    row: c => `
      <td>${c.course || "—"}</td>
      <td>${c.level || "—"}</td>
      <td>${c.batch || "—"}</td>
      <td>${c.date || "—"}</td>
      <td>${c.time || "—"}</td>
    `,
    match: c => ({ id: c.id })
  },
  assessments: {
    labelKey: "Assessments",
    table: "assessments",
    orderCol: "created_at",
    ascending: false,
    headers: () => [t("Title"), t("Course"), t("Level"), t("Batch"), t("Start Time")],
    row: a => `
      <td>${a.title || "—"}</td>
      <td>${a.course || "—"}</td>
      <td>${a.level || "—"}</td>
      <td>${a.batch || "—"}</td>
      <td>${a.start_time || "—"}</td>
    `,
    match: a => ({ id: a.id })
  },
  courses: {
    labelKey: "Courses",
    table: "courses",
    orderCol: "created_at",
    ascending: false,
    headers: () => [t("Course Name"), t("Level"), t("Batch"), t("Instructor")],
    row: c => `
      <td>${c.course_name || "—"}</td>
      <td>${c.level || "—"}</td>
      <td>${c.batch || "—"}</td>
      <td>${c.instructor || "—"}</td>
    `,
    match: c => ({ id: c.id })
  },
  attendance_sessions: {
    labelKey: "Attendance",
    table: "attendance_sessions",
    orderCol: "opens_at",
    ascending: false,
    headers: () => [t("Title"), t("Level"), t("Batch"), t("Opens"), t("Closes")],
    row: s => `
      <td>${s.title || "—"}</td>
      <td>${s.level || "—"}</td>
      <td>${s.batch || "—"}</td>
      <td>${s.opens_at ? new Date(s.opens_at).toLocaleString() : "—"}</td>
      <td>${s.closes_at ? new Date(s.closes_at).toLocaleString() : "—"}</td>
    `,
    match: s => ({ id: s.id })
  },
  student_fee_status: {
    labelKey: "Fees",
    table: "student_fee_status",
    orderCol: "created_at",
    ascending: false,
    headers: () => [t("Matric Number"), t("Month"), t("Amount"), t("Status")],
    row: f => `
      <td>${f.matric_number || "—"}</td>
      <td>${f.month || "—"}</td>
      <td>${formatMoney(f.amount_due, f.currency)}</td>
      <td>${f.status === "paid" ? t("✅ Paid") : t("❌ Unpaid")}</td>
    `,
    match: f => ({ matric_number: f.matric_number, month: f.month })
  },
  certificates: {
    labelKey: "Certificates",
    table: "certificates",
    orderCol: "issued_at",
    ascending: false,
    headers: () => [t("Student Name"), t("Matric Number"), t("Course"), t("Batch"), t("Date Issued")],
    row: c => `
      <td>${c.student_name || "—"}</td>
      <td>${c.matric_number || "—"}</td>
      <td>${c.course_name || "—"}</td>
      <td>${c.batch || "—"}</td>
      <td>${c.issued_at ? new Date(c.issued_at).toLocaleDateString() : "—"}</td>
    `,
    match: c => ({ id: c.id })
  },
  notifications: {
    labelKey: "Notifications",
    table: "notifications",
    orderCol: "created_at",
    ascending: false,
    headers: () => [t("Matric Number"), t("Title"), t("Message"), t("Date")],
    row: n => `
      <td>${notifEsc(n.matric_number)}</td>
      <td><strong>${notifEsc(n.title)}</strong></td>
      <td>${notifEsc(notifShort(notifRenderMessage(n.message), 100))}</td>
      <td>${n.created_at ? new Date(n.created_at).toLocaleDateString() : "—"}</td>
    `,
    match: n => ({ id: n.id, matric_number: n.matric_number })
  }
};

window.currentTrashCategory = window.currentTrashCategory || "students";

function renderTrashCategoryChips() {
  const wrap = document.getElementById("trashCategoryChips");
  if (!wrap) return;

  wrap.innerHTML = Object.entries(TRASH_CATEGORIES).map(([key, cat]) => `
    <button type="button" class="trash-chip ${key === window.currentTrashCategory ? "active" : ""}"
      onclick="switchTrashCategory('${key}')">
      ${t(cat.labelKey)}
    </button>
  `).join("");
}

window.switchTrashCategory = function (key) {
  if (!TRASH_CATEGORIES[key]) return;
  window.currentTrashCategory = key;
  const searchInput = document.getElementById("searchTrashTab");
  if (searchInput) searchInput.value = "";
  loadDeletedTabPanelContent(key);
};

async function loadDeletedTabPanelContent(category) {
  category = category || window.currentTrashCategory || "students";
  window.currentTrashCategory = category;

  const cat = TRASH_CATEGORIES[category];
  if (!cat) return;

  renderTrashCategoryChips();

  const thead = document.getElementById("trashTabPanelHead");
  const tbody = document.getElementById("trashTabPanelBody");
  if (!tbody) return;

  const headerLabels = cat.headers();
  const colCount = headerLabels.length + 2; // + checkbox + Actions columns

  if (thead) {
    thead.innerHTML = `<tr><th class="trash-check-col"><input type="checkbox" id="trashSelectAll" onchange="toggleSelectAllTrash(this.checked)"></th>${headerLabels.map(h => `<th>${h}</th>`).join("")}<th>${t("Actions")}</th></tr>`;
  }

  try {
    const { data, error } = await db
      .from(cat.table)
      .select("*")
      .eq("deleted", true)
      .order(cat.orderCol, { ascending: cat.ascending });

    if (error) {
      console.error("Trash bin fetch error:", error);
      tbody.innerHTML = `<tr><td colspan="${colCount}" class="empty-row" style="color:red;">${t("Error parsing trash data.")}</td></tr>`;
      return;
    }

    if (!data || data.length === 0) {
      tbody.innerHTML = `<tr><td colspan="${colCount}" class="empty-row">${t("Trash bin is empty.")}</td></tr>`;
      return;
    }

    tbody.innerHTML = data.map(row => {
      const matchAttr = JSON.stringify(cat.match(row)).replace(/'/g, "&#39;");
      return `
        <tr>
          <td><input type="checkbox" class="trash-check" data-match='${matchAttr}' onchange="updateTrashSelectionUI()"></td>
          ${cat.row(row)}
          <td>
            <div class="table-row-actions">
              <button class="btn btn-save btn-small" data-trash-action="restore" data-table="${cat.table}" data-match='${matchAttr}'>
                <i class="fa-solid fa-trash-arrow-up"></i> ${t("Restore")}
              </button>
              <button class="btn btn-danger btn-icon-only" data-trash-action="permanent" data-table="${cat.table}" data-label-key="${cat.labelKey}" data-match='${matchAttr}' title="${t('Permanently Delete')}">
                🗑️
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join("");

    if (!window._trashSearchWired) {
      enableTableSearch("searchTrashTab", "students-trash-panel-table");
      document.getElementById("searchTrashTab")?.addEventListener("input", () => setTimeout(updateTrashSelectionUI, 0));
      window._trashSearchWired = true;
    }
    window.reTranslate?.();
  } catch (err) {
    console.error("Trash panel rendering failure:", err);
  } finally {
    updateTrashSelectionUI();
  }
}
window.fetchAndRenderTrashTab = loadDeletedTabPanelContent;

/* -------------------------------------------------------
   TRASH BIN: BULK SELECT
   Tick rows (or the header box for every row currently shown), then
   Restore Selected / Delete Selected. Only rows that are ticked AND still
   visible count, so a search filter can never act on rows you can't see.
------------------------------------------------------- */
function getTrashSelection() {
  const out = [];
  document.querySelectorAll("#trashTabPanelBody tr").forEach(tr => {
    const cb = tr.querySelector(".trash-check");
    if (!cb || !cb.checked || tr.style.display === "none") return;
    try { out.push(JSON.parse(cb.getAttribute("data-match"))); } catch (e) { /* skip bad row */ }
  });
  return out;
}

function updateTrashSelectionUI() {
  const rows = [...document.querySelectorAll("#trashTabPanelBody tr")]
    .filter(tr => tr.querySelector(".trash-check") && tr.style.display !== "none");
  const n = rows.filter(tr => tr.querySelector(".trash-check").checked).length;

  const restoreBtn = document.getElementById("trashBulkRestoreBtn");
  const deleteBtn = document.getElementById("trashBulkDeleteBtn");
  if (restoreBtn) restoreBtn.style.display = n ? "" : "none";
  if (deleteBtn) deleteBtn.style.display = n ? "" : "none";
  document.querySelectorAll(".trash-selected-count").forEach(el => { el.textContent = n; });

  const all = document.getElementById("trashSelectAll");
  if (all) all.checked = rows.length > 0 && n === rows.length;
}

function toggleSelectAllTrash(checked) {
  document.querySelectorAll("#trashTabPanelBody tr").forEach(tr => {
    const cb = tr.querySelector(".trash-check");
    if (cb && tr.style.display !== "none") cb.checked = checked;
  });
  updateTrashSelectionUI();
}

// Rows keyed by a lone "id" go in batches of 200; composite keys (fees, notifications)
// are done one by one, ten at a time. Returns how many rows were actually changed.
async function trashApply(table, matches, mode) {
  const base = () => mode === "restore"
    ? db.from(table).update({ deleted: false }).select()
    : db.from(table).delete().select();
  const run = async q => { const { data, error } = await q; if (error) throw error; return (data || []).length; };

  let done = 0;
  const idOnly = matches.every(m => Object.keys(m).length === 1 && m.id !== undefined);

  if (idOnly) {
    for (let i = 0; i < matches.length; i += 200) {
      done += await run(base().in("id", matches.slice(i, i + 200).map(m => m.id)));
    }
  } else {
    for (let i = 0; i < matches.length; i += 10) {
      const counts = await Promise.all(matches.slice(i, i + 10).map(m => {
        let q = base();
        Object.entries(m).forEach(([col, val]) => { q = q.eq(col, val); });
        return run(q);
      }));
      done += counts.reduce((a, b) => a + b, 0);
    }
  }
  return done;
}

async function bulkTrashAction(mode) {
  const cat = TRASH_CATEGORIES[window.currentTrashCategory];
  const matches = getTrashSelection();
  if (!cat || !matches.length) return;

  const msg = mode === "restore"
    ? `${t("Restore")} ${matches.length} ${t("item(s)?")}`
    : `${t("Permanently delete")} ${matches.length} ${t("item(s)?")} ${t("This cannot be undone.")}`;
  if (!confirm(msg)) return;

  const btn = document.getElementById(mode === "restore" ? "trashBulkRestoreBtn" : "trashBulkDeleteBtn");
  setLoading(btn, true);

  try {
    const done = await trashApply(cat.table, matches, mode);

    if (!done) {
      alert(mode === "restore"
        ? t("Nothing was restored — check your Supabase RLS UPDATE policy for this table.")
        : t("Nothing was deleted — check your Supabase RLS DELETE policy for this table."));
      return;
    }

    showToast(`${done} ${mode === "restore" ? t("item(s) restored ✅") : t("item(s) permanently deleted 🗑️")}`);
    if (done < matches.length) alert(`${matches.length - done} ${t("item(s) could not be processed")}`);

    if (mode === "restore" && typeof TRASH_SYNC_RELOAD[cat.table] === "function") TRASH_SYNC_RELOAD[cat.table]();
    await loadDeletedTabPanelContent();
  } catch (e) {
    console.error(`Bulk trash ${mode} (${cat.table}) error:`, e);
    alert(mode === "restore" ? t("Failed to restore. See console.") : t("Failed to permanently delete. See console."));
  } finally {
    setLoading(btn, false);
    updateTrashSelectionUI();
  }
}

// Single delegated listener handles Restore + Permanent Delete for every
// category — avoids the quote-escaping issues that inline onclick handlers
// run into with names/values that may contain apostrophes.
document.getElementById("trashTabPanelBody")?.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-trash-action]");
  if (!btn) return;

  const action = btn.dataset.trashAction;
  const table = btn.dataset.table;
  let match;
  try {
    match = JSON.parse(btn.getAttribute("data-match"));
  } catch {
    return;
  }

  if (action === "restore") {
    if (!confirm(t("Restore this item?"))) return;
    await restoreDeleted({ table, match, reloadFn: () => loadDeletedTabPanelContent() });
  } else if (action === "permanent") {
    const labelKey = btn.dataset.labelKey || table;
    await permanentDelete({
      table,
      match,
      reloadFn: () => loadDeletedTabPanelContent(),
      label: t(labelKey)
    });
  }
});

/* -------------------------------------------------------
   ATTENDANCE TAB
   Tables: attendance_sessions, attendance_records
   RPCs used elsewhere (student-facing): get_session_by_token, mark_attendance
------------------------------------------------------- */

function generateAttendanceToken() {
  // 24 hex chars, no DB round-trip needed just to preview the link
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function buildAttendanceUrl(token) {
  return `${window.location.origin}/attendance.html?token=${token}`;
}

async function loadAttendanceSessions() {
  const tbody = document.getElementById("attendance-sessions-body");
  if (!tbody) return;

  // Only show the loading spinner on the very first load — an empty-row
  // placeholder would otherwise wipe out an existing, already-filtered
  // list every time this reloads after an edit/toggle/delete.
  if (!tbody.querySelector("tr[data-row-key]")) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-row">
      <i class="fa-solid fa-spinner fa-spin"></i> ${t("Loading sessions...")}
    </td></tr>`;
  }

  try {
    const { data: sessions, error } = await db
      .from("attendance_sessions")
      .select("*")
      .eq("deleted", false)
      .order("opens_at", { ascending: false });

    if (error) throw error;

    window.attendanceSessionsRowCache = sessions || [];
    populateBatchFilterOptions("attendanceBatchFilter", window.attendanceSessionsRowCache);

    if (!sessions || sessions.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-row">${t("No attendance sessions yet")}</td></tr>`;
      return;
    }

    // Get present-counts for all sessions in one query instead of one-per-row
    const sessionIds = sessions.map(s => s.id);
    const { data: records } = await db
      .from("attendance_records")
      .select("session_id")
      .in("session_id", sessionIds);

    const countMap = {};
    (records || []).forEach(r => {
      countMap[r.session_id] = (countMap[r.session_id] || 0) + 1;
    });

    renderTableRowsDiff(tbody, sessions, "id", s => ({
      dataset: { level: s.level || "", batch: s.batch || "" },
      html: `
        <td>${s.title}</td>
        <td><span class="badge badge-info">${t(s.level)}</span></td>
        <td>${s.batch || "—"}</td>
        <td>${formatDate(s.opens_at)}</td>
        <td>${formatDate(s.closes_at)}</td>
        <td>
          <button class="btn btn-edit btn-small" onclick="viewAttendanceRecords('${s.id}', '${escapeForAttr(s.title)}')">
            ${countMap[s.id] || 0} <i class="fa-solid fa-eye"></i>
          </button>
        </td>
        <td>
          <label class="switch">
            <input type="checkbox" ${s.is_active ? "checked" : ""} onchange="toggleAttendanceSession('${s.id}', this.checked)">
            <span class="slider"></span>
          </label>
        </td>
        <td>
          <div class="table-row-actions">
            <button class="btn btn-edit btn-small" onclick="copySessionLinkDirect('${s.attendance_token}')" title="${t('Copy attendance link')}">
              <i class="fa-solid fa-link"></i>
            </button>
            <button class="btn btn-edit btn-small" onclick="quickDownloadAttendance('${s.id}')" title="${t('Download attendance list')}">
              <i class="fa-solid fa-download"></i>
            </button>
            <button class="btn btn-edit btn-small" onclick="quickShareAttendance('${s.id}')" title="${t('Share attendance list')}">
              <i class="fa-solid fa-share-nodes"></i>
            </button>
            <button class="btn btn-edit btn-small" onclick="editAttendanceSession('${s.id}')">
              ${t("Edit")}
            </button>
            <button class="btn btn-delete btn-icon-only" onclick="deleteAttendanceSession('${s.id}')" title="${t('Delete')}">
              <i class="fa-solid fa-trash"></i>
            </button>
            <button class="btn btn-danger btn-icon-only" onclick="permanentDeleteAttendanceSession('${s.id}')" title="${t('Permanently Delete')}">
              🗑️
            </button>
          </div>
        </td>
      `
    }));

    const attendanceTable = document.getElementById("attendance-sessions-table");
    if (attendanceTable && !attendanceTable.dataset.filteringBound) {
      attendanceTable.dataset.filteringBound = "1";
      enableTableFiltering("attendance-sessions-table", {
        searchInputId: "searchAttendance",
        filters: [
          { selectId: "attendanceLevelFilter", dataKey: "level" },
          { selectId: "attendanceBatchFilter", dataKey: "batch" }
        ]
      });
    } else {
      attendanceTable?._applyRowFilters?.();
    }
    window.reTranslate?.();

  } catch (e) {
    console.error("loadAttendanceSessions error:", e);
    tbody.innerHTML = `<tr><td colspan="8" class="empty-row" style="color:red;">${t("Failed to load attendance sessions.")}</td></tr>`;
  }
}

function escapeForAttr(str) {
  return String(str || "").replace(/'/g, "\\'");
}

// Single source of truth for currency symbols — used by Payments, Fees,
// and the trash bin, so "$59" / "₦25,000" render consistently everywhere.
// Symbol shown before the amount in formatMoney() below. Every currency in
// the dropdowns above has an entry here so amounts always show a real
// symbol instead of falling back to the bare currency code.
const CURRENCY_SYMBOLS = {
  NGN: "₦",
  // Africa
  GHS: "₵", ZAR: "R", KES: "KSh", UGX: "USh", TZS: "TSh", ZMW: "ZK",
  ZWG: "Z$", EGP: "E£", MAD: "DH", DZD: "DA", TND: "DT", LYD: "LD",
  ETB: "Br", RWF: "FRw", XOF: "CFA", XAF: "FCFA", SLE: "Le", LRD: "L$",
  GMD: "D", GNF: "FG", MWK: "MK", MZN: "MT", AOA: "Kz", BWP: "P",
  NAD: "N$", SZL: "E", LSL: "L", MUR: "₨", SCR: "₨", SOS: "Sh",
  SDG: "£", SSP: "£", DJF: "Fdj", ERN: "Nfk", CVE: "$", KMF: "CF",
  MGA: "Ar", BIF: "FBu", CDF: "FC", STN: "Db", MRU: "UM",
  // International
  USD: "$", EUR: "€", GBP: "£", CAD: "C$", AUD: "A$", NZD: "NZ$",
  CHF: "Fr", CNY: "¥", JPY: "¥", INR: "₹", PKR: "₨", BDT: "৳",
  AED: "د.إ", SAR: "﷼", QAR: "﷼", TRY: "₺", ILS: "₪", SGD: "S$",
  MYR: "RM", IDR: "Rp", PHP: "₱", THB: "฿", VND: "₫", KRW: "₩",
  HKD: "HK$", BRL: "R$", MXN: "$", SEK: "kr", NOK: "kr", DKK: "kr",
  PLN: "zł"
};

function formatMoney(amount, currency) {
  const symbol = CURRENCY_SYMBOLS[currency] || currency || "₦";
  return `${symbol}${Number(amount || 0).toLocaleString()}`;
}

/* -------------------------------------------------------
   STUDENT REWARDS (finance-tied quiz badge discounts)
   Read-only ledger + acknowledge/grant action.
   Does NOT touch payments/pricing — purely a record for
   the admin to know what to knock off a student's next payment.
------------------------------------------------------- */
let rewardsCache = [];

async function loadStudentRewards() {
  const tbody = document.getElementById("rewards-body");
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="8" class="empty-row">
    <i class="fa-solid fa-spinner fa-spin"></i> ${t("Loading rewards...")}
  </td></tr>`;

  try {
    const { data: rewards, error } = await db
      .from("student_rewards")
      .select("*")
      .eq("reward_type", "discount")
      .order("created_at", { ascending: false });

    if (error) throw error;

    if (!rewards || rewards.length === 0) {
      rewardsCache = [];
      tbody.innerHTML = `<tr><td colspan="8" class="empty-row">${t("No rewards yet")}</td></tr>`;
      document.getElementById("rewardsSummaryBar").innerHTML = "";
      return;
    }

    // Reuse the existing students cache instead of a duplicate query
    const students = await loadStudentsCache();
    const nameMap = {};
    (students || []).forEach(s => { nameMap[s.matric_number] = s.fullname; });

    rewardsCache = rewards.map(r => ({ ...r, student_name: nameMap[r.matric_number] || "" }));

    renderRewardsTable();

    enableTableSearch("searchRewards", "rewards-table");
    window.reTranslate?.();

    const filterEl = document.getElementById("rewardsStatusFilter");
    if (filterEl && !filterEl.dataset.bound) {
      filterEl.addEventListener("change", renderRewardsTable);
      filterEl.dataset.bound = "true";
    }

  } catch (e) {
    console.error("loadStudentRewards error:", e);
    tbody.innerHTML = `<tr><td colspan="8" class="empty-row" style="color:red;">${t("Failed to load rewards.")}</td></tr>`;
  }
}

function renderRewardsTable() {
  const tbody = document.getElementById("rewards-body");
  const summaryBar = document.getElementById("rewardsSummaryBar");
  if (!tbody) return;

  const filter = document.getElementById("rewardsStatusFilter")?.value || "active";

  const filtered = rewardsCache.filter(r => {
    if (filter === "active") return r.status === "unclaimed" || r.status === "pending";
    if (filter === "all") return true;
    return r.status === filter;
  });

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-row">${t("No rewards match this filter")}</td></tr>`;
    if (summaryBar) summaryBar.innerHTML = "";
    return;
  }

  // Quick summary of the amount currently sitting unclaimed/pending
  const actionable = rewardsCache.filter(r => r.status === "unclaimed" || r.status === "pending");
  const totalPending = actionable.reduce((sum, r) => sum + (parseFloat(r.reward_value) || 0), 0);
  if (summaryBar) {
    summaryBar.innerHTML = actionable.length
      ? `<i class="fa-solid fa-circle-info"></i> ${t("₦")}${totalPending.toLocaleString()} ${t("in unclaimed/pending discounts across")} ${actionable.length} ${t("reward(s)")}`
      : "";
  }

  tbody.innerHTML = filtered.map(r => {
    const statusClass = r.status === "granted" ? "badge-success" : r.status === "pending" ? "badge-warning" : "badge-info";
    const canGrant = r.status === "unclaimed" || r.status === "pending";
    return `
      <tr>
        <td>${escapeForAttr(r.student_name) || "—"}<br><span style="color:#888;font-size:12px;">${r.matric_number}</span></td>
        <td>${r.badge_name}</td>
        <td>${r.tier}</td>
        <td>₦${(parseFloat(r.reward_value) || 0).toLocaleString()}</td>
        <td><span class="badge ${statusClass}">${t(r.status)}</span></td>
        <td>${r.claimed_at ? formatDate(r.claimed_at) : "—"}</td>
        <td>${r.approved_by ? `${r.approved_by}<br><span style="color:#888;font-size:12px;">${formatDate(r.approved_at)}</span>` : "—"}</td>
        <td>
          ${canGrant
            ? `<button class="btn btn-save btn-small" onclick="grantStudentReward('${r.id}')">${t("Grant")}</button>`
            : `<span style="color:#888;">${t("—")}</span>`}
        </td>
      </tr>
    `;
  }).join("");
}

async function grantStudentReward(id) {
  const reward = rewardsCache.find(r => r.id === id);
  if (!reward) return;

  const confirmMsg = `${t("Grant")} ₦${(parseFloat(reward.reward_value) || 0).toLocaleString()} ${t("discount to")} ${reward.student_name || reward.matric_number}?`;
  if (!confirm(confirmMsg)) return;

  const adminName = sessionStorage.getItem("full_name") || "Admin";

  try {
    const { error } = await db
      .from("student_rewards")
      .update({
        status: "granted",
        approved_by: adminName,
        approved_at: new Date().toISOString()
      })
      .eq("id", id);

    if (error) throw error;

    showToast(t("Reward granted ✅"));
    loadStudentRewards();
  } catch (e) {
    console.error("grantStudentReward error:", e);
    alert(t("Failed to grant reward"));
  }
}

/* -------------------------------------------------------
   COURSE REGISTRATION BYPASS
   (course_access_overrides) — grants access to an entire
   course outside normal registration/level/batch. One-off
   exceptions only (e.g. carryover, transfer). For a whole
   level/batch sharing a course by design, use the
   course_levels checkboxes on the Courses tab instead.
------------------------------------------------------- */
let overridesCache = [];
let overrideCoursesCache = [];

async function loadCarryoverTab() {
  await Promise.all([
    populateOverrideStudentsList(),
    populateOverrideCourseSelect()
  ]);
  await loadCourseOverrides();
}

async function populateOverrideStudentsList() {
  const list = document.getElementById("overrideStudentsList");
  if (!list) return;

  const students = await loadStudentsCache();
  list.innerHTML = (students || [])
    .map(s => `<option value="${escapeForAttr(s.matric_number)}">${escapeForAttr(s.fullname || "")}</option>`)
    .join("");
}

async function populateOverrideCourseSelect() {
  const select = document.getElementById("overrideCourse");
  if (!select) return;

  const { data, error } = await db
    .from("courses")
    .select("id, course_name, level, batch")
    .eq("deleted", false)
    .order("course_name");

  if (error) { console.error("Load courses (override) error:", error); return; }

  overrideCoursesCache = data || [];

  select.innerHTML = `<option value="">${t("Select Course")}</option>` +
    overrideCoursesCache.map(c =>
      `<option value="${c.id}">${escapeForAttr(c.course_name)}${c.level ? " — " + c.level : ""}${c.batch ? " (" + c.batch + ")" : ""}</option>`
    ).join("");
}

async function loadCourseOverrides() {
  const tbody = document.getElementById("overrides-body");
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="5" class="empty-row">
    <i class="fa-solid fa-spinner fa-spin"></i> ${t("Loading overrides...")}
  </td></tr>`;

  try {
    const { data: overrides, error } = await db
      .from("course_access_overrides")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) throw error;

    if (!overrides || overrides.length === 0) {
      overridesCache = [];
      tbody.innerHTML = `<tr><td colspan="5" class="empty-row">${t("No overrides yet")}</td></tr>`;
      return;
    }

    const students = await loadStudentsCache();
    const nameMap = {};
    (students || []).forEach(s => { nameMap[s.matric_number] = s.fullname; });

    const courseMap = {};
    overrideCoursesCache.forEach(c => { courseMap[c.id] = c.course_name; });
    // In case a course wasn't in the cached select list (deleted course, etc.)
    const missingCourseIds = [...new Set(overrides.map(o => o.course_id))].filter(id => !courseMap[id]);
    if (missingCourseIds.length) {
      const { data: extraCourses } = await db.from("courses").select("id, course_name").in("id", missingCourseIds);
      (extraCourses || []).forEach(c => { courseMap[c.id] = c.course_name; });
    }

    overridesCache = overrides;

    tbody.innerHTML = overrides.map(o => `
      <tr>
        <td>${escapeForAttr(nameMap[o.matric_number]) || "—"}<br><span style="color:#888;font-size:12px;">${o.matric_number}</span></td>
        <td>${courseMap[o.course_id] || "—"}</td>
        <td>${o.reason || "—"}</td>
        <td>${formatDate(o.created_at)}</td>
        <td>
          <button class="btn btn-delete btn-small" onclick="revokeCourseOverride('${o.id}')">
            ${t("Revoke")}
          </button>
        </td>
      </tr>
    `).join("");

  } catch (e) {
    console.error("loadCourseOverrides error:", e);
    tbody.innerHTML = `<tr><td colspan="5" class="empty-row" style="color:red;">${t("Failed to load overrides.")}</td></tr>`;
  }
}

async function addCourseOverride() {
  const btn = document.getElementById("addOverrideBtn");
  const matricInput = document.getElementById("overrideMatric");
  const courseSelect = document.getElementById("overrideCourse");
  const reasonInput = document.getElementById("overrideReason");

  const matric = matricInput.value.trim();
  const course_id = courseSelect.value;
  const reason = reasonInput.value.trim();

  if (!matric) { alert(t("Enter the student's matric number")); return; }
  if (!course_id) { alert(t("Select a course")); return; }

  setLoading(btn, true);

  try {
    // Confirm the matric actually belongs to a real student before inserting
    const students = await loadStudentsCache();
    const studentExists = (students || []).some(s => s.matric_number === matric);
    if (!studentExists) {
      alert(t("No student found with that matric number"));
      setLoading(btn, false);
      return;
    }

    const { error } = await db
      .from("course_access_overrides")
      .insert([{ matric_number: matric, course_id, reason: reason || null }]);

    if (error) {
      if (error.code === "23505") {
        alert(t("This student already has access to that course"));
      } else {
        console.error(error);
        alert(t("Failed to grant access"));
      }
      setLoading(btn, false);
      return;
    }

    showToast(t("Access granted ✅"));
    matricInput.value = "";
    courseSelect.value = "";
    reasonInput.value = "";
    loadCourseOverrides();
  } catch (e) {
    console.error("addCourseOverride error:", e);
    alert(t("Failed to grant access"));
  } finally {
    setLoading(btn, false);
  }
}

async function revokeCourseOverride(id) {
  if (!confirm(t("Revoke this student's access to this course?"))) return;

  try {
    const { error } = await db
      .from("course_access_overrides")
      .delete()
      .eq("id", id);

    if (error) throw error;

    showToast(t("Access revoked"));
    loadCourseOverrides();
  } catch (e) {
    console.error("revokeCourseOverride error:", e);
    alert(t("Failed to revoke access"));
  }
}

/* -------------------------------------------------------
   PER-ASSESSMENT ACCESS RESTRICTION
   (assessment_access_overrides + assessments.access_mode)

   Two modes, set per assessment via access_mode:
   - "open" (default): normal eligibility (registration +
     level/batch + payment, etc.) applies to everyone as usual.
     Matric numbers listed here are EXTRA exceptions layered on
     top — e.g. a student with a payment issue you've cleared —
     without touching anyone else's access.
   - "restricted": locks the assessment down to ONLY the listed
     matric numbers, overriding normal eligibility for everyone
     else. Use this for resits/makeups: create a separate
     assessment row, then list only the specific student(s).

   Requires an `access_mode` text column on `assessments`
   (default 'open') — see assistant note for the migration SQL.
------------------------------------------------------- */
let currentAssessmentAccessId = null;

function openAssessmentAccessModal(assessmentId, assessmentTitle) {
  currentAssessmentAccessId = assessmentId;
  const subtitle = document.getElementById("assessmentAccessSubtitle");
  if (subtitle) subtitle.textContent = assessmentTitle ? `"${assessmentTitle}"` : "";

  document.getElementById("assessmentAccessMatric").value = "";

  const cached = (window.assessmentsRowCache || []).find(a => a.id === assessmentId);
  updateAssessmentAccessModeUI(cached?.access_mode || "open");

  openModal("assessmentAccessModal");
  populateOverrideStudentsList(); // reuse the same datalist as the course-access tab
  loadAssessmentAccessList();
}

function updateAssessmentAccessModeUI(mode) {
  const toggle = document.getElementById("assessmentAccessModeToggle");
  const hint = document.getElementById("assessmentAccessModeHint");
  const matricLabel = document.getElementById("assessmentAccessMatricLabel");
  const isRestricted = mode === "restricted";

  if (toggle) toggle.checked = isRestricted;

  if (hint) {
    hint.textContent = isRestricted
      ? t("ON: only the students listed below can see or launch this assessment — everyone else, even if normally eligible by level/batch, is blocked.")
      : t("OFF (default): this assessment behaves normally, open to everyone eligible. Students listed below get an EXTRA exception on top of that — e.g. a payment-issue student you've cleared — without affecting anyone else.");
  }

  if (matricLabel) {
    matricLabel.textContent = isRestricted
      ? t("Allowed student (Matric Number)")
      : t("Grant exception to (Matric Number)");
  }
}

async function setAssessmentAccessMode(isRestricted) {
  if (!currentAssessmentAccessId) return;
  const newMode = isRestricted ? "restricted" : "open";
  const toggle = document.getElementById("assessmentAccessModeToggle");

  try {
    const { error } = await db
      .from("assessments")
      .update({ access_mode: newMode })
      .eq("id", currentAssessmentAccessId);

    if (error) throw error;

    const cached = (window.assessmentsRowCache || []).find(a => a.id === currentAssessmentAccessId);
    if (cached) cached.access_mode = newMode;

    updateAssessmentAccessModeUI(newMode);
    showToast(isRestricted
      ? t("Assessment locked to listed students only")
      : t("Assessment reopened to everyone eligible"));
  } catch (e) {
    console.error("setAssessmentAccessMode error:", e);
    alert(t("Failed to update access mode"));
    if (toggle) toggle.checked = !isRestricted; // revert the visual toggle
  }
}

async function loadAssessmentAccessList() {
  const tbody = document.getElementById("assessment-access-body");
  if (!tbody || !currentAssessmentAccessId) return;

  tbody.innerHTML = `<tr><td colspan="3" class="empty-row">
    <i class="fa-solid fa-spinner fa-spin"></i> ${t("Loading...")}
  </td></tr>`;

  try {
    const { data: rows, error } = await db
      .from("assessment_access_overrides")
      .select("*")
      .eq("assessment_id", currentAssessmentAccessId)
      .order("created_at", { ascending: false });

    if (error) throw error;

    if (!rows || rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="3" class="empty-row" data-translate="No restrictions — open to everyone eligible">${t("No restrictions — open to everyone eligible")}</td></tr>`;
      return;
    }

    const students = await loadStudentsCache();
    const nameMap = {};
    (students || []).forEach(s => { nameMap[s.matric_number] = s.fullname; });

    tbody.innerHTML = rows.map(r => `
      <tr>
        <td>${escapeForAttr(nameMap[r.matric_number]) || "—"}<br><span style="color:#888;font-size:12px;">${r.matric_number}</span></td>
        <td>${formatDate(r.created_at)}</td>
        <td>
          <button class="btn btn-delete btn-small" onclick="revokeAssessmentAccess('${r.id}')">
            ${t("Revoke")}
          </button>
        </td>
      </tr>
    `).join("");

  } catch (e) {
    console.error("loadAssessmentAccessList error:", e);
    tbody.innerHTML = `<tr><td colspan="3" class="empty-row" style="color:red;">${t("Failed to load list.")}</td></tr>`;
  }
}

async function addAssessmentAccess() {
  const btn = document.getElementById("addAssessmentAccessBtn");
  const matricInput = document.getElementById("assessmentAccessMatric");
  const matric = matricInput.value.trim();

  if (!matric) { alert(t("Enter the student's matric number")); return; }
  if (!currentAssessmentAccessId) return;

  setLoading(btn, true);

  try {
    const students = await loadStudentsCache();
    const studentExists = (students || []).some(s => s.matric_number === matric);
    if (!studentExists) {
      alert(t("No student found with that matric number"));
      setLoading(btn, false);
      return;
    }

    const { error } = await db
      .from("assessment_access_overrides")
      .insert([{ matric_number: matric, assessment_id: currentAssessmentAccessId }]);

    if (error) {
      if (error.code === "23505") {
        alert(t("This student is already on the list"));
      } else {
        console.error(error);
        alert(t("Failed to add student"));
      }
      setLoading(btn, false);
      return;
    }

    showToast(t("Student added ✅"));
    matricInput.value = "";
    loadAssessmentAccessList();
  } catch (e) {
    console.error("addAssessmentAccess error:", e);
    alert(t("Failed to add student"));
  } finally {
    setLoading(btn, false);
  }
}

async function revokeAssessmentAccess(id) {
  if (!confirm(t("Remove this student from the list?"))) return;

  try {
    const { error } = await db
      .from("assessment_access_overrides")
      .delete()
      .eq("id", id);

    if (error) throw error;

    showToast(t("Removed"));
    loadAssessmentAccessList();
    // Keep the central "All Access Grants" list in sync if it's open too
    if (typeof loadAllAccessGrants === "function" && document.getElementById("allAccessGrantsModal")?.classList.contains("show")) {
      loadAllAccessGrants();
    }
  } catch (e) {
    console.error("revokeAssessmentAccess error:", e);
    alert(t("Failed to remove student"));
  }
}

/* -------------------------------------------------------
   CENTRAL "ALL ACCESS GRANTS" VIEW
   (assessment_access_overrides) — every per-assessment
   restriction across every assessment, in one place, with
   search, select-all, bulk revoke, and revoke-everything.
   Avoids having to open each assessment's Access modal one
   by one to remove students.
------------------------------------------------------- */
let allAccessGrantsCache = [];
let selectedAccessGrantIds = new Set();

async function openAllAccessGrantsModal() {
  const searchInput = document.getElementById("accessGrantsSearch");
  if (searchInput) searchInput.value = "";
  selectedAccessGrantIds.clear();
  openModal("allAccessGrantsModal");
  loadAllAccessGrants();
}

async function loadAllAccessGrants() {
  const tbody = document.getElementById("access-grants-body");
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="6" class="empty-row">
    <i class="fa-solid fa-spinner fa-spin"></i> ${t("Loading...")}
  </td></tr>`;

  try {
    const { data: rows, error } = await db
      .from("assessment_access_overrides")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) throw error;

    const students = await loadStudentsCache();
    const nameMap = {};
    (students || []).forEach(s => { nameMap[s.matric_number] = s.fullname; });

    const assessmentMap = {};
    (window.assessmentsRowCache || []).forEach(a => { assessmentMap[a.id] = a; });

    allAccessGrantsCache = (rows || []).map(r => ({
      ...r,
      studentName: nameMap[r.matric_number] || "—",
      assessmentTitle: assessmentMap[r.assessment_id]?.title || t("Deleted assessment"),
      assessmentCourse: assessmentMap[r.assessment_id]?.course || "—",
      accessMode: assessmentMap[r.assessment_id]?.access_mode || "open"
    }));

    // Drop any stale selections from a previous load
    const liveIds = new Set(allAccessGrantsCache.map(r => r.id));
    selectedAccessGrantIds.forEach(id => { if (!liveIds.has(id)) selectedAccessGrantIds.delete(id); });

    renderAccessGrants();
  } catch (e) {
    console.error("loadAllAccessGrants error:", e);
    tbody.innerHTML = `<tr><td colspan="6" class="empty-row" style="color:red;">${t("Failed to load list.")}</td></tr>`;
  }
}

function getFilteredAccessGrants() {
  const searchVal = (document.getElementById("accessGrantsSearch")?.value || "").trim().toLowerCase();
  if (!searchVal) return allAccessGrantsCache;
  return allAccessGrantsCache.filter(r =>
    (r.matric_number || "").toLowerCase().includes(searchVal) ||
    (r.studentName || "").toLowerCase().includes(searchVal) ||
    (r.assessmentTitle || "").toLowerCase().includes(searchVal)
  );
}

function renderAccessGrants() {
  const tbody = document.getElementById("access-grants-body");
  if (!tbody) return;
  const filtered = getFilteredAccessGrants();

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-row" data-translate="No access grants found">${t("No access grants found")}</td></tr>`;
    const selectAll = document.getElementById("selectAllAccessGrants");
    if (selectAll) selectAll.checked = false;
    updateAccessGrantsButtons(filtered.length);
    return;
  }

  tbody.innerHTML = filtered.map(r => `
    <tr>
      <td>
        <input type="checkbox" class="access-grant-checkbox" value="${r.id}"
          ${selectedAccessGrantIds.has(r.id) ? "checked" : ""}
          onchange="toggleAccessGrantSelection('${r.id}', this.checked)">
      </td>
      <td>${escapeForAttr(r.studentName)}<br><span style="color:#888;font-size:12px;">${escapeForAttr(r.matric_number)}</span></td>
      <td>${escapeForAttr(r.assessmentTitle)}<br><span style="color:#888;font-size:12px;">${escapeForAttr(r.assessmentCourse)}</span></td>
      <td>
        ${r.accessMode === "restricted"
          ? `<span class="status-badge badge-inactive" title="${t("Everyone else is blocked from this assessment")}">${t("Exclusive")}</span>`
          : `<span class="status-badge badge-active" title="${t("Assessment stays open to everyone eligible; this is an extra exception")}">${t("Exception")}</span>`}
      </td>
      <td>${formatDate(r.created_at)}</td>
      <td>
        <button class="btn btn-delete btn-small" onclick="revokeAccessGrant('${r.id}')">${t("Revoke")}</button>
      </td>
    </tr>
  `).join("");

  const selectAll = document.getElementById("selectAllAccessGrants");
  if (selectAll) selectAll.checked = filtered.every(r => selectedAccessGrantIds.has(r.id));

  updateAccessGrantsButtons(filtered.length);
}

function updateAccessGrantsButtons(filteredCount) {
  const revokeAllBtn = document.getElementById("revokeAllAccessGrantsBtn");
  const revokeSelectedBtn = document.getElementById("revokeSelectedAccessGrantsBtn");

  if (revokeAllBtn) {
    revokeAllBtn.querySelector(".count-label").textContent = filteredCount ? `(${filteredCount})` : "";
    revokeAllBtn.disabled = filteredCount === 0;
  }
  if (revokeSelectedBtn) {
    revokeSelectedBtn.querySelector(".count-label").textContent = selectedAccessGrantIds.size ? `(${selectedAccessGrantIds.size})` : "";
    revokeSelectedBtn.disabled = selectedAccessGrantIds.size === 0;
  }
}

function toggleAccessGrantSelection(id, checked) {
  if (checked) selectedAccessGrantIds.add(id);
  else selectedAccessGrantIds.delete(id);
  updateAccessGrantsButtons(getFilteredAccessGrants().length);
}

function toggleSelectAllAccessGrants(checked) {
  getFilteredAccessGrants().forEach(r => {
    if (checked) selectedAccessGrantIds.add(r.id);
    else selectedAccessGrantIds.delete(r.id);
  });
  renderAccessGrants();
}

async function revokeAccessGrant(id) {
  if (!confirm(t("Remove this student from the list?"))) return;
  await deleteAccessGrantRows([id]);
}

async function revokeSelectedAccessGrants() {
  const ids = Array.from(selectedAccessGrantIds);
  if (!ids.length) return;
  if (!confirm(t(`Revoke access for ${ids.length} selected student(s)?`))) return;
  await deleteAccessGrantRows(ids);
}

async function revokeAllAccessGrants() {
  const filtered = getFilteredAccessGrants();
  if (!filtered.length) return;
  const searchVal = document.getElementById("accessGrantsSearch")?.value?.trim();
  const confirmMsg = searchVal
    ? t(`Revoke ALL ${filtered.length} access grant(s) matching "${searchVal}"? This cannot be undone.`)
    : t(`Revoke ALL ${filtered.length} access grant(s) across every assessment? This cannot be undone.`);
  if (!confirm(confirmMsg)) return;
  await deleteAccessGrantRows(filtered.map(r => r.id));
}

async function deleteAccessGrantRows(ids) {
  try {
    const { error } = await db
      .from("assessment_access_overrides")
      .delete()
      .in("id", ids);

    if (error) throw error;

    ids.forEach(id => selectedAccessGrantIds.delete(id));
    showToast(t(`Revoked ${ids.length} access grant(s)`));
    loadAllAccessGrants();

    // Keep the per-assessment modal in sync if it's the one open
    if (currentAssessmentAccessId && typeof loadAssessmentAccessList === "function") {
      loadAssessmentAccessList();
    }
  } catch (e) {
    console.error("deleteAccessGrantRows error:", e);
    alert(t("Failed to revoke access"));
  }
}

async function addAttendanceSession() {
  const btn = document.getElementById("addAttendanceSessionBtn");
  setLoading(btn, true);

  try {
    const title = document.getElementById("attendanceTitle").value.trim();
    const level = document.getElementById("attendanceLevel").value;
    const batch = document.getElementById("attendanceBatch").value.trim();
    const opensAtRaw = document.getElementById("attendanceOpensAt").value;
    const closesAtRaw = document.getElementById("attendanceClosesAt").value;
    const platformLink = document.getElementById("attendancePlatformLink").value.trim();

    if (!title || !level || !opensAtRaw || !closesAtRaw) {
      alert(t("Fill all required fields"));
      setLoading(btn, false);
      return;
    }

    if (isNaN(new Date(opensAtRaw)) || isNaN(new Date(closesAtRaw))) {
      alert(t("Invalid date"));
      setLoading(btn, false);
      return;
    }

    const opensAt = new Date(opensAtRaw).toISOString();
    const closesAt = new Date(closesAtRaw).toISOString();

    if (new Date(closesAt) <= new Date(opensAt)) {
      alert(t("Closing time must be after opening time"));
      setLoading(btn, false);
      return;
    }

    if (window.editingAttendanceSessionId) {
      const { error } = await db.from("attendance_sessions").update({
        title, level, batch, opens_at: opensAt, closes_at: closesAt,
        platform_link: platformLink || null
      }).eq("id", window.editingAttendanceSessionId);

      if (error) throw error;
      showToast(t("Session updated"));
      window.editingAttendanceSessionId = null;
      closeModal("attendanceSessionModal");

    } else {
      const token = generateAttendanceToken();

      const { data: { user }, error: authError } = await db.auth.getUser();

if (authError || !user) {
  throw new Error("Unable to identify authenticated user.");
}

const { data, error } = await db.from("attendance_sessions").insert([{
  title, level, batch, opens_at: opensAt, closes_at: closesAt,
  platform_link: platformLink || null,
  attendance_token: token,
  is_active: true,
  created_by: user.id
}]).select().single();

if (error) {
  console.error("Attendance INSERT error:", error);
  throw error;
}

      showToast(t("Session created"));

      // Show the generated link instead of closing — admin needs to copy it
      const linkBox = document.getElementById("attendanceLinkBox");
      const linkInput = document.getElementById("attendanceGeneratedLink");
      linkInput.value = buildAttendanceUrl(data.attendance_token);
      linkBox.style.display = "block";
    }

    loadAttendanceSessions();

  } catch (e) {
  console.error("Attendance session error:", e.message, e);

  alert("Failed to save attendance session: " + e.message);
} finally {
  setLoading(btn, false);
}
}

async function editAttendanceSession(id) {
  const cached = (window.attendanceSessionsRowCache || []).find(x => x.id === id);
  const { data: s, error } = cached
    ? { data: cached, error: null }
    : await db.from("attendance_sessions").select("*").eq("id", id).single();
  if (error || !s) return;

  document.getElementById("attendanceModalTitle").textContent = t("Edit Attendance Session");
  document.getElementById("attendanceTitle").value = s.title;
  document.getElementById("attendanceLevel").value = s.level;
  document.getElementById("attendanceBatch").value = s.batch || "";
  document.getElementById("attendanceOpensAt").value = formatForInput(s.opens_at);
  document.getElementById("attendanceClosesAt").value = formatForInput(s.closes_at);
  document.getElementById("attendancePlatformLink").value = s.platform_link || "";

  const linkBox = document.getElementById("attendanceLinkBox");
  const linkInput = document.getElementById("attendanceGeneratedLink");
  linkInput.value = buildAttendanceUrl(s.attendance_token);
  linkBox.style.display = "block";

  window.editingAttendanceSessionId = id;
  document.getElementById("attendanceSessionModal").classList.add("show");
}

async function toggleAttendanceSession(id, isActive) {
  const { error } = await db.from("attendance_sessions")
    .update({ is_active: isActive })
    .eq("id", id);

  if (error) {
    alert(t("Failed to update session"));
    console.error(error);
    return;
  }
  showToast(isActive ? t("Session activated") : t("Session deactivated"));
}

function copySessionLinkDirect(token) {
  const url = buildAttendanceUrl(token);
  navigator.clipboard.writeText(url)
    .then(() => showToast(t("Link copied")))
    .catch(() => alert(url)); // fallback: show it so they can copy manually
}

function copyAttendanceLink() {
  const linkInput = document.getElementById("attendanceGeneratedLink");
  if (!linkInput || !linkInput.value) return;
  navigator.clipboard.writeText(linkInput.value)
    .then(() => showToast(t("Link copied")))
    .catch(() => alert(linkInput.value));
}

/* -------------------------------------------------------
   ATTENDANCE RECORDS + EXPORT (download / share / copy)
   - One shared loader used by the viewer modal AND the quick
     download/share buttons on each session row.
   - CSV is UTF-8 with BOM so Arabic names open correctly in Excel,
     values are properly quoted, and cells that start with = + - @
     are neutralised (spreadsheet formula injection).
------------------------------------------------------- */
let currentAttendanceRecords = [];   // rows currently shown in the modal
let currentAttendanceSession = null; // session meta for the modal

const attTr = k => (typeof t === "function" ? t(k) : k);

function escapeHtmlText(v) {
  return String(v ?? "").replace(/[&<>"']/g, c => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function getAttendanceSessionMeta(sessionId, fallbackTitle) {
  const cached = (window.attendanceSessionsRowCache || []).find(x => x.id === sessionId);
  return cached || { id: sessionId, title: fallbackTitle || "attendance" };
}

// Same as above, but if level/batch aren't in the cache, load the session from the DB.
async function ensureAttendanceSessionMeta(sessionId, fallbackTitle) {
  const meta = getAttendanceSessionMeta(sessionId, fallbackTitle);
  if (meta.level !== undefined) return meta;
  const { data } = await db.from("attendance_sessions").select("*").eq("id", sessionId).single();
  return data || meta;
}

// Fetch the present-list for one session, with student names resolved.
async function fetchAttendanceRows(sessionId) {
  const { data: records, error } = await db
    .from("attendance_records")
    .select("attended_at, student_matric")
    .eq("session_id", sessionId)
    .order("attended_at", { ascending: true });
  if (error) throw error;
  if (!records || records.length === 0) return [];

  const matrics = [...new Set(records.map(r => r.student_matric))];
  const { data: students, error: sErr } = await db
    .from("students")
    .select("matric_number, fullname")
    .in("matric_number", matrics);
  if (sErr) throw sErr;

  const map = {};
  (students || []).forEach(s => { map[s.matric_number] = s; });

  return records.map(r => {
    const s = map[r.student_matric] || {};
    return {
      matric_number: s.matric_number || r.student_matric || "—",
      fullname: s.fullname || "—",
      attended_at: r.attended_at
    };
  });
}

function csvCell(v) {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;      // block formula injection
  return `"${s.replace(/"/g, '""')}"`;
}

function attendanceFileBase(session) {
  const safe = String(session?.title || "attendance")
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60) || "attendance";
  const day = session?.opens_at ? new Date(session.opens_at).toISOString().slice(0, 10) : "";
  return `${safe}${day ? "_" + day : ""}_attendance`;
}

function buildAttendanceCsv(session, rows) {
  const meta = [
    [attTr("Session"), session?.title || ""],
    [attTr("Level"), session?.level || ""],
    [attTr("Batch"), session?.batch || ""],
    [attTr("Opens"), session?.opens_at ? formatDate(session.opens_at) : ""],
    [attTr("Total Present"), rows.length]
  ].map(r => r.map(csvCell).join(","));

  const header = ["#", attTr("Matric Number"), attTr("Name"), attTr("Level"), attTr("Batch"), attTr("Session"), attTr("Time")]
    .map(csvCell).join(",");

  const body = rows.map((r, i) =>
    [i + 1, r.matric_number, r.fullname, session?.level || "", session?.batch || "",
     session?.title || "", formatDate(r.attended_at)].map(csvCell).join(",")
  );

  return "\uFEFF" + [...meta, "", header, ...body].join("\r\n");
}

// WhatsApp-friendly plain text (also used by Copy).
function buildAttendanceText(session, rows) {
  const lines = [`*${session?.title || attTr("Attendance")}*`];
  lines.push(`${attTr("Level")}: ${session?.level || "—"}`);
  lines.push(`${attTr("Batch")}: ${session?.batch || "—"}`);
  if (session?.opens_at) lines.push(`${attTr("Date")}: ${formatDate(session.opens_at)}`);
  lines.push(`${attTr("Total Present")}: ${rows.length}`, "");
  rows.forEach((r, i) => lines.push(`${i + 1}. ${r.fullname} (${r.matric_number})`));
  return lines.join("\n");
}

function makeAttendanceFile(session, rows) {
  return new File([buildAttendanceCsv(session, rows)], `${attendanceFileBase(session)}.csv`,
    { type: "text/csv;charset=utf-8" });
}

function triggerFileDownload(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadAttendanceRows(session, rows) {
  if (!rows || rows.length === 0) {
    showToast(attTr("No one has marked attendance yet."));
    return;
  }
  triggerFileDownload(makeAttendanceFile(session, rows));
  showToast(attTr("Download started"));
}

// Share the CSV through the device share sheet (WhatsApp, Telegram, email...).
// Falls back to sharing plain text, then to a WhatsApp link on desktop.
async function shareAttendanceRows(session, rows) {
  if (!rows || rows.length === 0) {
    showToast(attTr("No one has marked attendance yet."));
    return;
  }
  const file = makeAttendanceFile(session, rows);
  const text = buildAttendanceText(session, rows);
  const title = `${session?.title || attTr("Attendance")} — ${attTr("Attendance")}`;

  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title, text });
    } else if (navigator.share) {
      await navigator.share({ title, text });
    } else {
      window.open("https://wa.me/?text=" + encodeURIComponent(text), "_blank", "noopener");
    }
  } catch (e) {
    if (e && e.name === "AbortError") return;           // user closed the share sheet
    console.error("shareAttendanceRows error:", e);
    // Last resort: let them at least get the file
    triggerFileDownload(file);
    showToast(attTr("Sharing not available — file downloaded instead"));
  }
}

function copyAttendanceRows(session, rows) {
  if (!rows || rows.length === 0) {
    showToast(attTr("No one has marked attendance yet."));
    return;
  }
  const text = buildAttendanceText(session, rows).replace(/\*/g, "");
  navigator.clipboard.writeText(text)
    .then(() => showToast(attTr("List copied")))
    .catch(() => alert(text));
}

// ---- Buttons inside the records modal (use the already-loaded list) ----
window.downloadAttendanceCsv = () => downloadAttendanceRows(currentAttendanceSession, currentAttendanceRecords);
window.shareAttendanceList   = () => shareAttendanceRows(currentAttendanceSession, currentAttendanceRecords);
window.copyAttendanceList    = () => copyAttendanceRows(currentAttendanceSession, currentAttendanceRecords);

// ---- Quick buttons on each session row (no need to open the modal) ----
async function quickDownloadAttendance(sessionId) {
  try {
    showToast(attTr("Preparing download..."));
    const [rows, session] = await Promise.all([
      fetchAttendanceRows(sessionId),
      ensureAttendanceSessionMeta(sessionId)
    ]);
    downloadAttendanceRows(session, rows);
  } catch (e) {
    console.error("quickDownloadAttendance error:", e);
    alert(attTr("Failed to load records."));
  }
}

async function quickShareAttendance(sessionId) {
  try {
    const [rows, session] = await Promise.all([
      fetchAttendanceRows(sessionId),
      ensureAttendanceSessionMeta(sessionId)
    ]);
    try {
      // Needs a fresh tap on some browsers; if blocked we open the viewer
      // where the Share button is a direct tap.
      if (navigator.canShare && navigator.canShare({ files: [makeAttendanceFile(session, rows)] }) && rows.length) {
        await navigator.share({
          files: [makeAttendanceFile(session, rows)],
          title: session.title,
          text: buildAttendanceText(session, rows)
        });
        return;
      }
    } catch (e) {
      if (e && e.name === "AbortError") return;
    }
    viewAttendanceRecords(sessionId, session.title);
  } catch (e) {
    console.error("quickShareAttendance error:", e);
    alert(attTr("Failed to load records."));
  }
}

async function viewAttendanceRecords(sessionId, sessionTitle) {
  currentAttendanceSession = getAttendanceSessionMeta(sessionId, sessionTitle);
  currentAttendanceRecords = [];
  const metaEl = document.getElementById("attendanceRecordsMeta");
  if (metaEl) metaEl.textContent = "";

  document.getElementById("attendanceRecordsTitle").textContent =
    `${t("Attendance Records")} — ${currentAttendanceSession.title}`;

  const countEl = document.getElementById("attendanceRecordsCount");
  if (countEl) countEl.textContent = "";
  document.querySelectorAll(".attendance-export-btn").forEach(b => { b.disabled = true; });

  const tbody = document.getElementById("attendance-records-body");
  tbody.innerHTML = `<tr><td colspan="3" class="empty-row">
    <i class="fa-solid fa-spinner fa-spin"></i> ${t("Loading...")}
  </td></tr>`;

  openModal("attendanceRecordsModal");

  try {
    const [rows, session] = await Promise.all([
      fetchAttendanceRows(sessionId),
      ensureAttendanceSessionMeta(sessionId, sessionTitle)
    ]);
    currentAttendanceSession = session;
    currentAttendanceRecords = rows;
    if (metaEl) {
      metaEl.textContent = `${attTr("Level")}: ${session.level || "—"}  •  ${attTr("Batch")}: ${session.batch || "—"}`;
    }

    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="3" class="empty-row">${t("No one has marked attendance yet.")}</td></tr>`;
      return;
    }

    if (countEl) countEl.textContent = `${attTr("Total Present")}: ${rows.length}`;
    document.querySelectorAll(".attendance-export-btn").forEach(b => { b.disabled = false; });

    tbody.innerHTML = rows.map(r => `
      <tr>
        <td>${escapeHtmlText(r.matric_number)}</td>
        <td>${escapeHtmlText(r.fullname)}</td>
        <td>${formatDate(r.attended_at)}</td>
      </tr>
    `).join("");

  } catch (e) {
    console.error("viewAttendanceRecords error:", e);
    tbody.innerHTML = `<tr><td colspan="3" class="empty-row" style="color:red;">${t("Failed to load records.")}</td></tr>`;
  }
}

window.quickDownloadAttendance = quickDownloadAttendance;
window.quickShareAttendance = quickShareAttendance;

window.loadAttendanceSessions = loadAttendanceSessions;

// =====================================================
// SNIPPET 4 — VIDEO LIBRARY ADMIN FUNCTIONS
// Paste anywhere near the bottom of admin-dashboard.js
// (before the closing of DOMContentLoaded or after all
//  other feature blocks — it doesn't matter where)
// =====================================================

// ===================================================
// VIDEO LIBRARY ADMIN (tab-videos)
// ===================================================

let vlBooks       = {}; // cache: bookId → book row (avoids re-fetch for edit)
let vlEditBookId  = null;
let vlEditVideoId = null;

// Called by switchDashTab whenever tab-videos is opened
async function loadVideoLibraryTab() {
  await vlPopulateCourseDropdowns();
  await vlLoadBooks();
  await vlLoadVideos();
}

// Fill every course <select> in the tab with current courses
async function vlPopulateCourseDropdowns() {
  const { data: courses } = await db
    .from("courses")
    .select("id, course_name")
    .eq("deleted", false)
    .order("created_at");

  const opts =
    `<option value="">Select Course</option>` +
    (courses || []).map(c => `<option value="${c.id}">${c.course_name}</option>`).join("");

  ["vl-book-course", "vl-video-filter-course", "vl-modal-course"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = opts;
  });
}


// ── BOOKS ─────────────────────────────────────────

async function vlLoadBooks() {
  const tbody = document.getElementById("vl-books-body");
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="5" class="empty-row">Loading...</td></tr>`;

  const { data: books, error } = await db
    .from("books")
    .select("id, title, order_index, course_id, courses(course_name)")
    .eq("deleted", false)
    .order("order_index");

  vlBooks = {};

  if (error || !books?.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty-row" data-translate="No books yet">No books yet</td></tr>`;
    return;
  }

  books.forEach(b => (vlBooks[b.id] = b));

  tbody.innerHTML = books.map(b => `
    <tr>
      <td>${b.courses?.course_name || "—"}</td>
      <td>${b.title}</td>
      <td>${b.order_index}</td>
      <td>
        <button class="btn btn-edit" onclick="vlEditBook('${b.id}')">
          <i class="fa-solid fa-pen"></i>
        </button>
      </td>
      <td>
        <button class="btn btn-delete" onclick="vlDeleteBook('${b.id}')">
          <i class="fa-solid fa-trash"></i>
        </button>
      </td>
    </tr>
  `).join("");
}

async function vlSaveBook() {
  const courseId = document.getElementById("vl-book-course").value;
  const title    = document.getElementById("vl-book-title").value.trim();
  const order    = parseInt(document.getElementById("vl-book-order").value) || 0;
  const btn      = document.getElementById("vl-save-book-btn");

  if (!courseId || !title) {
    showToast("Please select a course and enter a book title.", "error");
    return;
  }

  btn.disabled = true;
  const payload = { course_id: courseId, title, order_index: order };

  if (vlEditBookId) {
    // Update existing book
    const { error } = await db.from("books").update(payload).eq("id", vlEditBookId).select();
    if (error) { showToast("Error: " + error.message, "error"); btn.disabled = false; return; }
    showToast("Book updated.", "success");
  } else {
    // Insert new book — use RLS silent-failure check
    const { data, error } = await db.from("books").insert(payload).select();
    if (error) { showToast("Error: " + error.message, "error"); btn.disabled = false; return; }
    if (!data || data.length === 0) {
      showToast("Blocked by permissions. Check RLS policies.", "error");
      btn.disabled = false;
      return;
    }
    showToast("Book added.", "success");
  }

  // Reset form
  vlEditBookId = null;
  document.getElementById("vl-book-course").value = "";
  document.getElementById("vl-book-title").value  = "";
  document.getElementById("vl-book-order").value  = "";
  btn.innerHTML = `<i class="fa-solid fa-floppy-disk"></i> <span>Add Book</span>`;
  btn.disabled  = false;

  await vlLoadBooks();
  await vlRefreshModalBookDropdown(); // keep video modal book list fresh
}

function vlEditBook(id) {
  const b = vlBooks[id];
  if (!b) return;
  vlEditBookId = id;
  document.getElementById("vl-book-course").value = b.course_id;
  document.getElementById("vl-book-title").value  = b.title;
  document.getElementById("vl-book-order").value  = b.order_index;
  document.getElementById("vl-save-book-btn").innerHTML =
    `<i class="fa-solid fa-floppy-disk"></i> <span>Update Book</span>`;
  document.getElementById("vl-book-title").focus();
  // Scroll form into view on mobile
  document.getElementById("vl-book-title").scrollIntoView({ behavior: "smooth", block: "center" });
}

function vlCancelEditBook() {
  vlEditBookId = null;
  document.getElementById("vl-book-course").value = "";
  document.getElementById("vl-book-title").value  = "";
  document.getElementById("vl-book-order").value  = "";
  document.getElementById("vl-save-book-btn").innerHTML =
    `<i class="fa-solid fa-floppy-disk"></i> <span>Add Book</span>`;
}

async function vlDeleteBook(id) {
  if (!confirm("Soft-delete this book? It will be hidden from students but can be restored.")) return;
  const { error } = await db.from("books").update({ deleted: true }).eq("id", id);
  if (error) { showToast("Error: " + error.message, "error"); return; }
  showToast("Book deleted.", "success");
  await vlLoadBooks();
}


// ── VIDEO MODAL ────────────────────────────────────

// Called when course changes in the modal
async function vlLoadModalBooks() {
  const courseId = document.getElementById("vl-modal-course")?.value;
  const bookSel  = document.getElementById("vl-modal-book");
  if (!bookSel) return;

  if (!courseId) {
    bookSel.innerHTML = `<option value="">Select Course First</option>`;
    return;
  }

  const { data: books } = await db
    .from("books")
    .select("id, title")
    .eq("course_id", courseId)
    .eq("deleted", false)
    .order("order_index");

  bookSel.innerHTML =
    `<option value="">Select Book</option>` +
    (books || []).map(b => `<option value="${b.id}">${b.title}</option>`).join("");
}

// Silently refresh modal book dropdown (called after saving a book)
async function vlRefreshModalBookDropdown() {
  await vlLoadModalBooks();
}

function vlOpenAddVideo() {
  vlEditVideoId = null;
  document.getElementById("vl-modal-heading").textContent    = "Add Video";
  document.getElementById("vl-modal-course").value           = "";
  document.getElementById("vl-modal-book").innerHTML         = `<option value="">Select Course First</option>`;
  document.getElementById("vl-modal-title-input").value      = "";
  document.getElementById("vl-modal-language").value         = "english";
  document.getElementById("vl-modal-month").value            = "";
  document.getElementById("vl-modal-youtube").value          = "";
  document.getElementById("vl-modal-telegram").value         = "";
  openModal("videoLibModal");
}

async function vlEditVideo(id) {
  vlEditVideoId = id;
  document.getElementById("vl-modal-heading").textContent = "Edit Video";

  // Show the modal right away — same as "Add Video" — instead of making
  // the user wait on the fetches below before anything appears. Fields
  // fill in a moment later.
  openModal("videoLibModal");

  // videos.id is bigint so pass as number, not string
  const { data: v, error } = await db
    .from("videos")
    .select("*, books(course_id)")
    .eq("id", id)
    .single();

  if (error || !v) {
    showToast("Could not load video.", "error");
    closeModal("videoLibModal");
    return;
  }

  // Set course, load books for that course, then set the book
  document.getElementById("vl-modal-course").value = v.books?.course_id || "";
  await vlLoadModalBooks();
  document.getElementById("vl-modal-book").value          = v.book_id || "";
  document.getElementById("vl-modal-title-input").value   = v.title || "";
  document.getElementById("vl-modal-language").value      = v.language || "english";
  document.getElementById("vl-modal-month").value         = v.month || "";
  document.getElementById("vl-modal-youtube").value       = v.youtube_link || "";
  document.getElementById("vl-modal-telegram").value      = v.telegram_link || "";
}

async function vlSaveVideo() {
  const bookId   = document.getElementById("vl-modal-book").value;
  const title    = document.getElementById("vl-modal-title-input").value.trim();
  const language = document.getElementById("vl-modal-language").value;
  const month    = document.getElementById("vl-modal-month").value;
  const ytLink   = document.getElementById("vl-modal-youtube").value.trim();
  const tgLink   = document.getElementById("vl-modal-telegram").value.trim();
  const saveBtn  = document.getElementById("vl-modal-save-btn");

  if (!bookId || !title || !ytLink) {
    showToast("Book, title and YouTube ID are required.", "error");
    return;
  }

  saveBtn.disabled = true;
  const payload = {
    book_id: bookId,
    title,
    language,
    month,
    youtube_link: ytLink,
    telegram_link: tgLink || null
  };

  if (vlEditVideoId) {
    const { error } = await db.from("videos").update(payload).eq("id", vlEditVideoId).select();
    if (error) { showToast("Error: " + error.message, "error"); saveBtn.disabled = false; return; }
    showToast("Video updated.", "success");
  } else {
    const { data, error } = await db.from("videos").insert(payload).select();
    if (error) { showToast("Error: " + error.message, "error"); saveBtn.disabled = false; return; }
    // RLS silent-failure check
    if (!data || data.length === 0) {
      showToast("Blocked by permissions. Check RLS policies.", "error");
      saveBtn.disabled = false;
      return;
    }
    showToast("Video added.", "success");
  }

  saveBtn.disabled = false;
  closeModal("videoLibModal");
  await vlLoadVideos();
}

async function vlDeleteVideo(id) {
  if (!confirm("Permanently delete this video? This cannot be undone.")) return;
  const { error } = await db.from("videos").delete().eq("id", id);
  if (error) { showToast("Error: " + error.message, "error"); return; }
  showToast("Video deleted.", "success");
  await vlLoadVideos();
}


// ── VIDEOS TABLE ───────────────────────────────────

async function vlLoadVideos() {
  const courseFilter = document.getElementById("vl-video-filter-course")?.value;
  const bookFilter   = document.getElementById("vl-video-filter-book")?.value;
  const tbody = document.getElementById("vl-videos-body");
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="8" class="empty-row">Loading...</td></tr>`;

  let query = db
    .from("videos")
    .select("id, title, language, month, youtube_link, book_id, books(title, course_id, courses(course_name))")
    .not("book_id", "is", null)
    .order("created_at", { ascending: false });

  if (bookFilter) {
    query = query.eq("book_id", bookFilter);
  } else if (courseFilter) {
    // Filter by course: first get book IDs for that course
    const { data: bids } = await db
      .from("books")
      .select("id")
      .eq("course_id", courseFilter)
      .eq("deleted", false);

    if (bids?.length) {
      query = query.in("book_id", bids.map(b => b.id));
    } else {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-row">No videos found for this course</td></tr>`;
      return;
    }
  }

  const { data: videos, error } = await query;

  if (error || !videos?.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-row" data-translate="No videos yet">No videos yet</td></tr>`;
    return;
  }

  tbody.innerHTML = videos.map(v => `
    <tr>
      <td>${v.books?.courses?.course_name || "—"}</td>
      <td>${v.books?.title || "—"}</td>
      <td>${v.title || "—"}</td>
      <td>
        <span class="lang-pill ${v.language || ''}">
          ${v.language === "arabic" ? "Arabic" : v.language === "english" ? "English" : v.language || "—"}
        </span>
      </td>
      <td>${v.month || "—"}</td>
      <td>
        ${v.youtube_link
          ? `<a href="https://youtu.be/${v.youtube_link}" target="_blank" rel="noopener" class="link-small">▶ Preview</a>`
          : "—"}
      </td>
      <td>
        <button class="btn btn-edit" onclick="vlEditVideo(${v.id})">
          <i class="fa-solid fa-pen"></i>
        </button>
      </td>
      <td>
        <button class="btn btn-delete" onclick="vlDeleteVideo(${v.id})">
          <i class="fa-solid fa-trash"></i>
        </button>
      </td>
    </tr>
  `).join("");
}

// Called when course filter changes — refreshes book filter dropdown then reloads table
async function vlLoadFilterBooks() {
  const courseId = document.getElementById("vl-video-filter-course")?.value;
  const bookSel  = document.getElementById("vl-video-filter-book");
  if (!bookSel) return;

  if (!courseId) {
    bookSel.innerHTML = `<option value="">-- All Books --</option>`;
    await vlLoadVideos();
    return;
  }

  const { data: books } = await db
    .from("books")
    .select("id, title")
    .eq("course_id", courseId)
    .eq("deleted", false)
    .order("order_index");

  bookSel.innerHTML =
    `<option value="">-- All Books --</option>` +
    (books || []).map(b => `<option value="${b.id}">${b.title}</option>`).join("");

  await vlLoadVideos();
}

/* -------------------------------------------------------
   RESET ATTEMPTS (tab-resets)
   Mudeer / Assistant Mudeer / H.O.D only (also enforced in the
   database: the admin_* functions check profiles.role themselves).
   Talks to three RPCs: admin_attempts_preview,
   admin_reset_attempts, admin_reset_history.
------------------------------------------------------- */
let resetRows = [];
let resetStudentNames = {};

function resetEsc(v) {
  return String(v ?? "").replace(/[&<>"']/g, c => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

async function loadResetAttemptsTab() {
  await populateResetAssessments();
  await loadResetHistory();
}

let resetAssessments = [];
let resetPickedId = "";

async function populateResetAssessments() {
  const { data, error } = await db
    .from("assessments")
    .select("id, title, course, type, level_arabic, batch, semester, start_time")
    .eq("deleted", false)
    .order("start_time", { ascending: false });

  if (error) {
    console.error("Load assessments (reset) error:", error);
    showToast(t("Failed to load assessments"));
    return;
  }

  resetAssessments = data || [];
  const uniq = key => [...new Set(resetAssessments.map(a => a[key]).filter(Boolean))];

  fillResetFilter("resetLevelFilter",    t("All levels"),    uniq("level_arabic"));
  fillResetFilter("resetBatchFilter",    t("All batches"),   uniq("batch"));
  fillResetFilter("resetSemesterFilter", t("All semesters"), uniq("semester"));

  // Forget the pick if that assessment no longer exists
  if (resetPickedId && !resetAssessments.some(a => a.id === resetPickedId)) resetPickedId = "";

  renderResetAssessmentList();
  updateResetPickedBar();
}

function fillResetFilter(id, allLabel, values) {
  const sel = document.getElementById(id);
  if (!sel) return;
  const current = sel.value;
  sel.innerHTML = `<option value="">${resetEsc(allLabel)}</option>` +
    values.map(v => `<option value="${resetEsc(v)}">${resetEsc(v)}</option>`).join("");
  if (values.includes(current)) sel.value = current;
}

function renderResetAssessmentList() {
  const list = document.getElementById("resetAssessmentList");
  if (!list) return;

  const lvl  = document.getElementById("resetLevelFilter")?.value || "";
  const bat  = document.getElementById("resetBatchFilter")?.value || "";
  const sem  = document.getElementById("resetSemesterFilter")?.value || "";
  const type = document.getElementById("resetTypeFilter")?.value || "";
  const q    = (document.getElementById("resetAssessmentSearch")?.value || "").trim().toLowerCase();

  const rows = resetAssessments.filter(a =>
    (!lvl  || a.level_arabic === lvl) &&
    (!bat  || a.batch === bat) &&
    (!sem  || a.semester === sem) &&
    (!type || a.type === type) &&
    (!q    || `${a.title || ""} ${a.course || ""}`.toLowerCase().includes(q))
  );

  if (!rows.length) {
    list.innerHTML = `<div class="reset-assess-empty">${t("No assessments match these filters")}</div>`;
    return;
  }

  list.innerHTML = rows.map(a => `
    <button type="button" class="reset-assess-card ${a.id === resetPickedId ? "selected" : ""}"
            onclick="selectResetAssessment('${a.id}')">
      <span class="reset-assess-top">
        <span class="reset-assess-title">${resetEsc(a.title || "—")}</span>
        <span class="reset-type-badge ${a.type === "exam" ? "exam" : "test"}">${resetEsc(t(a.type || ""))}</span>
      </span>
      <span class="reset-assess-course">${resetEsc(a.course || "—")}</span>
      <span class="reset-assess-meta">
        ${a.level_arabic ? `<span>${resetEsc(a.level_arabic)}</span>` : ""}
        ${a.batch ? `<span>${resetEsc(a.batch)}</span>` : ""}
        ${a.semester ? `<span>${resetEsc(a.semester)}</span>` : ""}
      </span>
    </button>
  `).join("");
}

function resetPickedLabel() {
  const a = resetAssessments.find(x => x.id === resetPickedId);
  if (!a) return "";
  return [a.title, a.course, a.level_arabic, a.batch, a.semester].filter(Boolean).join(" — ") +
         ` [${t(a.type || "")}]`;
}

function updateResetPickedBar() {
  const bar = document.getElementById("resetPickedBar");
  if (!bar) return;
  if (!resetPickedId) { bar.style.display = "none"; bar.textContent = ""; return; }
  bar.style.display = "";
  bar.innerHTML = `<i class="fa-solid fa-circle-check"></i> ${t("Selected")}: <strong>${resetEsc(resetPickedLabel())}</strong>`;
}

function selectResetAssessment(id) {
  resetPickedId = id;
  renderResetAssessmentList();
  updateResetPickedBar();
  loadResetPreview();
}

async function loadResetPreview() {
  const id = resetPickedId;
  const tbody = document.getElementById("reset-body");
  if (!tbody) return;

  resetRows = [];
  updateResetSelection();

  if (!id) {
    document.getElementById("resetSummaryBar").textContent = "";
    tbody.innerHTML = `<tr><td colspan="9" class="empty-row">${t("Select an assessment to see students who attempted it")}</td></tr>`;
    return;
  }

  tbody.innerHTML = `<tr><td colspan="9" class="empty-row">
    <i class="fa-solid fa-spinner fa-spin"></i> ${t("Loading...")}
  </td></tr>`;

  try {
    const [{ data, error }, students] = await Promise.all([
      db.rpc("admin_attempts_preview", { p_assessment_id: id }),
      loadStudentsCache()
    ]);
    if (error) throw error;

    resetStudentNames = {};
    (students || []).forEach(s => { resetStudentNames[s.matric_number] = s.fullname; });

    resetRows = data || [];
    renderResetRows();
  } catch (e) {
    console.error("loadResetPreview error:", e);
    tbody.innerHTML = `<tr><td colspan="9" class="empty-row" style="color:red;">${t("Failed to load attempts.")}</td></tr>`;
  }
}

function renderResetRows() {
  const tbody = document.getElementById("reset-body");
  if (!tbody) return;

  // Keep ticks across re-renders (e.g. while typing in the search box)
  const ticked = new Set(getResetSelected());

  const q = (document.getElementById("resetSearch")?.value || "").trim().toLowerCase();
  const rows = resetRows.filter(r =>
    !q ||
    r.matric_number.toLowerCase().includes(q) ||
    (resetStudentNames[r.matric_number] || "").toLowerCase().includes(q)
  );

  document.getElementById("resetSummaryBar").textContent =
    resetRows.length
      ? `${rows.length} / ${resetRows.length} ${t("students with an attempt")}`
      : "";

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="9" class="empty-row">${
      resetRows.length ? t("No student matches your search") : t("No one has attempted this assessment yet")
    }</td></tr>`;
    updateResetSelection();
    return;
  }

  tbody.innerHTML = rows.map(r => {
    const name = resetStudentNames[r.matric_number];
    return `
      <tr>
        <td><input type="checkbox" class="reset-cb" value="${resetEsc(r.matric_number)}"
                   ${ticked.has(r.matric_number) ? "checked" : ""} onchange="updateResetSelection()"></td>
        <td>${resetEsc(name || "—")}<br><span style="color:#888;font-size:12px;">${resetEsc(r.matric_number)}</span></td>
        <td>${formatDate(r.started_at)}</td>
        <td>${r.finalized_at ? formatDate(r.finalized_at) : t("In progress")}</td>
        <td>${r.answers ?? 0}</td>
        <td>${r.assessment_score ?? "—"}</td>
        <td>${r.exam_score ?? "—"}</td>
        <td>${r.total_score ?? "—"}</td>
        <td>${r.released ? t("Yes") : t("No")}</td>
      </tr>`;
  }).join("");

  updateResetSelection();
}

function getResetSelected() {
  return [...document.querySelectorAll("#reset-body .reset-cb:checked")].map(cb => cb.value);
}

function toggleResetSelectAll(checked) {
  document.querySelectorAll("#reset-body .reset-cb").forEach(cb => { cb.checked = checked; });
  updateResetSelection();
}

function updateResetSelection() {
  const n = getResetSelected().length;
  const total = document.querySelectorAll("#reset-body .reset-cb").length;
  const countEl = document.getElementById("resetSelectedCount");
  const btn = document.getElementById("resetSelectedBtn");
  const all = document.getElementById("resetSelectAll");
  if (countEl) countEl.textContent = n;
  if (btn) btn.disabled = n === 0;
  if (all) {
    all.checked = total > 0 && n === total;
    all.indeterminate = n > 0 && n < total;
  }
}

async function resetSelectedAttempts() {
  const assessmentId = resetPickedId;
  const matrics = getResetSelected();
  if (!assessmentId || !matrics.length) return;

  const label = resetPickedLabel();

  const typed = prompt(
    `${t("You are about to reset")} ${matrics.length} ${t("student(s) for")}:\n\n${label}\n\n` +
    `${t("This deletes their attempt and answers and clears their score for this assessment. It cannot be undone.")}\n\n` +
    `${t("Type RESET to confirm")}:`
  );
  if (typed === null) return;
  if (typed.trim() !== "RESET") {
    alert(t("Cancelled — you must type RESET exactly."));
    return;
  }

  const btn = document.getElementById("resetSelectedBtn");
  btn.disabled = true;

  try {
    const { data, error } = await db.rpc("admin_reset_attempts", {
      p_assessment_id: assessmentId,
      p_matric: matrics
    });
    if (error) throw error;

    const r = Array.isArray(data) ? data[0] : data;
    showToast(t("Reset complete ✅"));
    alert(
      `${t("Reset complete")}\n\n` +
      `${t("Attempts deleted")}: ${r?.attempts_deleted ?? 0}\n` +
      `${t("Answers deleted")}: ${r?.answers_deleted ?? 0}\n` +
      `${t("Grades reset")}: ${r?.grades_reset ?? 0}\n` +
      `${t("Empty grade rows removed")}: ${r?.grades_removed ?? 0}`
    );

    await loadResetPreview();
    loadResetHistory();
  } catch (e) {
    console.error("resetSelectedAttempts error:", e);
    alert(`${t("Reset failed")}: ${e.message || e}`);
    updateResetSelection();
  }
}

async function loadResetHistory() {
  const tbody = document.getElementById("reset-history-body");
  if (!tbody) return;

  try {
    const { data, error } = await db.rpc("admin_reset_history", { p_limit: 30 });
    if (error) throw error;

    if (!data || !data.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="empty-row">${t("No resets yet")}</td></tr>`;
      return;
    }

    tbody.innerHTML = data.map(h => {
      const list = h.matric_numbers || [];
      const shown = list.slice(0, 4).map(resetEsc).join(", ") + (list.length > 4 ? ` +${list.length - 4}` : "");
      const d = h.details || {};
      return `
        <tr>
          <td>${formatDate(h.created_at)}</td>
          <td>${resetEsc(h.admin_name || "—")}</td>
          <td>${resetEsc(h.assessment_title || "—")}</td>
          <td>${list.length}<br><span style="color:#888;font-size:12px;">${shown}</span></td>
          <td style="font-size:13px;">${d.attempts ?? 0} ${t("attempts")}, ${d.answers ?? 0} ${t("answers")}</td>
        </tr>`;
    }).join("");
  } catch (e) {
    console.error("loadResetHistory error:", e);
    tbody.innerHTML = `<tr><td colspan="5" class="empty-row" style="color:red;">${t("Failed to load history.")}</td></tr>`;
  }
}


/* =======================================================
   STUDENT CONTACT: WhatsApp links + Gmail / mail-app compose
   No server needed — buttons open Gmail (web on desktop, the
   phone's mail app on mobile) with the address(es) prefilled.
======================================================= */

// Digits for a wa.me link, or "" if the number can't be used safely.
function waDigitsFor(phone, country) {
  const raw = sdVal(phone);
  if (!raw) return "";
  let d = raw.replace(/[\s\-().]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  else if (d.startsWith("00")) d = d.slice(2);
  else if (d.startsWith("0") && /^nigeria$/i.test(String(country || "").trim()) && d.length === 11) {
    d = "234" + d.slice(1);                       // 0803... -> 234803...
  } else if (d.startsWith("0")) return "";        // local number, country unknown
  return /^\d{8,15}$/.test(d) ? d : "";
}

function isMobileDevice() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
}

function mailAddr(e) {                            // encode but keep @ readable
  return encodeURIComponent(e).replace(/%40/g, "@");
}

// o = { to: [], bcc: [], subject: "", body: "" }
function openEmailCompose(o) {
  const to  = (o.to  || []).map(mailAddr).join(",");
  const bcc = (o.bcc || []).map(mailAddr).join(",");
  const su  = o.subject ? encodeURIComponent(o.subject) : "";
  const body = o.body ? encodeURIComponent(o.body) : "";

  if (isMobileDevice()) {
    // mailto opens the phone's default mail app (Gmail app if it is the default)
    const q = [];
    if (bcc) q.push("bcc=" + bcc);
    if (su) q.push("subject=" + su);
    if (body) q.push("body=" + body);
    window.location.href = "mailto:" + to + (q.length ? "?" + q.join("&") : "");
  } else {
    const q = ["view=cm", "fs=1"];
    if (to) q.push("to=" + to);
    if (bcc) q.push("bcc=" + bcc);
    if (su) q.push("su=" + su);
    if (body) q.push("body=" + body);
    window.open("https://mail.google.com/mail/?" + q.join("&"), "_blank", "noopener");
  }
}

function findStudentById(id) {
  return (window.studentsAllRowCache || window.studentsRowCache || []).find(x => String(x.id) === String(id));
}

// <a href="mailto:..."> click handler: phones use the native mailto, desktops use Gmail web.
function openStudentEmail(ev, id) {
  const s = findStudentById(id);
  if (!s || !s.email) return true;
  if (isMobileDevice()) return true;              // let the browser follow mailto:
  ev.preventDefault();
  openEmailCompose({ to: [s.email] });
  return false;
}

// Edit this text to change the welcome email that opens in Gmail.
const WELCOME_EMAIL = {
  subject: "Welcome to Al-Bayan Arabic Institute Online",
  body: (s) =>
`Assalamu alaikum ${s.fullname},

Welcome to Al-Bayan Arabic Institute Online! We are happy to have you with us.

Matric number: ${s.matric_number || "—"}
Level: ${s.level_arabic || "—"}
Batch: ${s.batch || "—"}

Please keep your matric number safe — you will need it for your classes and records.

JazakAllahu khairan,
Al-Bayan Arabic Institute Online`
};

function emailStudentWelcome(id) {
  const s = findStudentById(id);
  if (!s) return;
  if (!s.email) { alert(t("This student has no email address.")); return; }
  openEmailCompose({
    to: [s.email],
    subject: WELCOME_EMAIL.subject,
    body: WELCOME_EMAIL.body(s)
  });
  showToast(t("Mail opened — press Send there"));
}

/* ---------- Email all (respects the current Level / Batch / search filters) ---------- */
let massEmailRecipients = [];

function getVisibleStudents() {
  const out = [];
  document.querySelectorAll("#students-table tbody tr[data-row-key]").forEach(tr => {
    if (tr.style.display === "none") return;
    const s = findStudentById(tr.dataset.rowKey);
    if (s && !s.deleted) out.push(s);
  });
  return out;
}

function chunkEmails(emails, subject, body) {
  const fixed = encodeURIComponent(subject || "").length + encodeURIComponent(body || "").length + 150;
  const budget = Math.max(400, 1900 - fixed);     // keep the link short enough for Gmail / mail apps
  const chunks = [];
  let cur = [], len = 0;
  emails.forEach(e => {
    const l = mailAddr(e).length + 1;
    if (cur.length && len + l > budget) { chunks.push(cur); cur = []; len = 0; }
    cur.push(e); len += l;
  });
  if (cur.length) chunks.push(cur);
  return chunks;
}

function openMassEmailModal() {
  const visible = getVisibleStudents();
  const seen = new Set();
  massEmailRecipients = [];
  let skipped = 0;
  visible.forEach(s => {
    const e = String(s.email || "").trim();
    const key = e.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || seen.has(key)) { skipped++; return; }
    seen.add(key);
    massEmailRecipients.push(e);
  });

  const lvl = document.getElementById("studentsLevelFilter")?.value;
  const bat = document.getElementById("studentsBatchFilter")?.value;
  const q = (document.getElementById("searchStudents")?.value || "").trim();
  const scope = [lvl, bat, q && `"${q}"`].filter(Boolean).join(" • ") || t("All students");

  document.getElementById("massEmailSummary").textContent =
    `${scope} — ${massEmailRecipients.length} ${t("recipients")}` +
    (skipped ? ` (${skipped} ${t("skipped: no valid email / duplicate")})` : "");
  document.getElementById("massEmailSubject").value = "";
  document.getElementById("massEmailBody").value = "";

  renderMassEmailParts();
  openModal("massEmailModal");
}

function renderMassEmailParts() {
  const box = document.getElementById("massEmailParts");
  if (!box) return;
  if (!massEmailRecipients.length) {
    box.innerHTML = `<p class="empty-row">${escHtml(t("No student emails to send to."))}</p>`;
    return;
  }
  const subject = document.getElementById("massEmailSubject").value;
  const body = document.getElementById("massEmailBody").value;
  const chunks = chunkEmails(massEmailRecipients, subject, body);

  box.innerHTML = chunks.map((c, i) => `
    <button type="button" class="btn btn-edit" onclick="sendMassEmailPart(${i})">
      <i class="fa-solid fa-envelope"></i>
      ${chunks.length > 1 ? `${escHtml(t("Part"))} ${i + 1}/${chunks.length} — ` : ""}${c.length} ${escHtml(t("recipients"))}
    </button>`).join("");
}

function sendMassEmailPart(i) {
  const subject = document.getElementById("massEmailSubject").value.trim();
  const body = document.getElementById("massEmailBody").value;
  const chunks = chunkEmails(massEmailRecipients, subject, body);
  if (!chunks[i]) return;
  openEmailCompose({ bcc: chunks[i], subject, body });   // BCC: students can't see each other
}

function copyMassEmailAddresses() {
  if (!massEmailRecipients.length) return;
  navigator.clipboard.writeText(massEmailRecipients.join(", "))
    .then(() => showToast(t("Emails copied")))
    .catch(() => prompt(t("Copy the emails:"), massEmailRecipients.join(", ")));
}

window.openStudentEmail = openStudentEmail;
window.emailStudentWelcome = emailStudentWelcome;
window.openMassEmailModal = openMassEmailModal;
window.renderMassEmailParts = renderMassEmailParts;
window.sendMassEmailPart = sendMassEmailPart;
window.copyMassEmailAddresses = copyMassEmailAddresses;
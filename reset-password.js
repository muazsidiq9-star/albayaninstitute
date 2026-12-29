console.log("Reset password loaded");

const form = document.getElementById("resetForm");
const passwordInput = document.getElementById("password");
const confirmInput = document.getElementById("confirmPassword");
const errorMsg = document.querySelector(".error-msg");
const successMsg = document.querySelector(".success-msg");
const recoveryEmailInput = document.getElementById("recoveryEmail");
const recoveryCodeInput = document.getElementById("recoveryCode");
const studentRecoveryFields = document.getElementById("studentRecoveryFields");

const recoveryType = new URLSearchParams(window.location.search).get("type");
const isStudentRecovery = recoveryType === "student";

function showError(message) {
  errorMsg.style.display = "block";
  successMsg.style.display = "none";
  errorMsg.textContent = message;
  successMsg.textContent = "";
}

function showSuccess(message) {
  successMsg.style.display = "block";
  errorMsg.style.display = "none";
  successMsg.textContent = message;
  errorMsg.textContent = "";
}

if (isStudentRecovery) {
  studentRecoveryFields.style.display = "block";
  recoveryEmailInput.required = true;
  recoveryCodeInput.required = true;
  document.querySelector(".login-card-header p").textContent =
    "Enter the email address and one-time code sent to you, then choose a new password.";
} else {
  studentRecoveryFields.style.display = "none";
  recoveryEmailInput.required = false;
  recoveryCodeInput.required = false;
}

// Staff recovery continues to use the existing Supabase Auth email-link flow.
if (!isStudentRecovery) {
  window.addEventListener("load", async () => {
    await sb.auth.getSession();
  });
}

form?.addEventListener("submit", async (e) => {
  e.preventDefault();

  const password = passwordInput.value;
  const confirm = confirmInput.value;

  if (password.length < 6) {
    showError(t("Password must be at least 6 characters."));
    return;
  }

  if (password !== confirm) {
    showError(t("Passwords do not match."));
    return;
  }

  try {
    if (isStudentRecovery) {
      const email = recoveryEmailInput.value.trim().toLowerCase();
      const code = recoveryCodeInput.value.trim();

      if (!email || !/^\d{8}$/.test(code)) {
        showError("Enter your student email address and the 8-digit verification code.");
        return;
      }

      const { data, error } = await sb.functions.invoke(
        "student-password-recovery",
        {
          body: {
            action: "verify",
            email,
            code,
            password
          }
        }
      );

      if (error) {
        console.error("Student password recovery error:", error);
        throw new Error("The code is invalid, expired, or the reset service is unavailable.");
      }

      if (!data?.success) {
        throw new Error(data?.error || "The code is invalid, expired, or has already been used.");
      }

      showSuccess("Your student password has been updated successfully. You can now log in.");
      passwordInput.value = "";
      confirmInput.value = "";
      recoveryCodeInput.value = "";

      setTimeout(() => {
        window.location.href = "login.html";
      }, 2200);
      return;
    }

    const { error } = await sb.auth.updateUser({ password });
    if (error) throw error;

    showSuccess(t("Password updated successfully."));
    setTimeout(() => {
      window.location.href = "login.html";
    }, 2000);
  } catch (err) {
    console.error("RESET ERROR:", err);
    showError(err.message || t("Unable to update password."));
  }
});

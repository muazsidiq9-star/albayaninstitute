console.log("Forgot password JS loaded");

const form = document.getElementById("forgotForm");
const emailInput = document.getElementById("email");
const errorMsg = document.querySelector(".error-msg");
const successMsg = document.querySelector(".success-msg");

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

const userType =
  new URLSearchParams(window.location.search)
    .get("type");

if (form) {

  form.addEventListener("submit", async (e) => {

    e.preventDefault();

    const email = emailInput.value.trim();

    if (!email) {
      showError(t("Please enter your email"));
      return;
    }

    try {

      if (userType === "auth") {

        const { error } =
          await sb.auth.resetPasswordForEmail(
            email,
            {
              redirectTo:
                `${window.location.origin}/reset-password.html`
            }
          );

        if (error) throw error;

        showSuccess(
          t("Password reset link sent. Please check your email.")
        );

        emailInput.value = "";

        return;
      }

      // Student password recovery is handled by an authorised administrator.
      // The former email-only reset RPC has been disabled because an email
      // address alone is not sufficient proof of account ownership.
      showError(
        t("Please contact the administration on WhatsApp at +2347054711066 to reset your password.")
      );
      return;

    } catch (err) {

      console.error(err);

      showError(
        t("Something went wrong.")
      );
    }

  });

}
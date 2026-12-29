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

if (userType !== "auth") {
  const instructions = document.querySelector(".login-card-header p");
  if (instructions) {
    instructions.textContent = t(
      "For student accounts, please contact the administration to have your password reset."
    );

    const contactLink = document.createElement("a");
    contactLink.href = "https://wa.me/2347054711066";
    contactLink.target = "_blank";
    contactLink.rel = "noopener noreferrer";
    contactLink.textContent = t("Contact administration on WhatsApp");
    contactLink.style.display = "inline-block";
    contactLink.style.marginTop = "12px";
    instructions.appendChild(document.createElement("br"));
    instructions.appendChild(contactLink);
  }

  form?.querySelector(".form-group")?.remove();
  form?.querySelector(".submit-btn")?.remove();
}

if (form) {

  form.addEventListener("submit", async (e) => {

    e.preventDefault();

    if (userType !== "auth") return;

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

      return;

    } catch (err) {

      console.error(err);

      showError(
        t("Something went wrong.")
      );
    }

  });

}
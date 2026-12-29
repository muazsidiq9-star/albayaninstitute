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

      const { error: recoveryError } = await sb.functions.invoke(
        "student-password-recovery",
        { body: { action: "request", email } }
      );

      if (recoveryError) {
        console.error("Student recovery request failed:", recoveryError);
        throw recoveryError;
      }

      showSuccess(
        t("If an active student account matches that email, a verification code will be sent. Check your inbox and spam folder.")
      );

      const continueLink = document.createElement("a");
      continueLink.href = "reset-password.html?type=student";
      continueLink.textContent = t("I have a verification code");
      continueLink.style.display = "inline-block";
      continueLink.style.marginTop = "10px";
      continueLink.style.fontWeight = "600";
      successMsg.appendChild(document.createElement("br"));
      successMsg.appendChild(continueLink);

      emailInput.value = "";

    } catch (err) {

      console.error(err);

      showError(
        t("Something went wrong.")
      );
    }

  });

}
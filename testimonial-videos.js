(function () {
  "use strict";
  document.addEventListener("DOMContentLoaded", function () {
    const modal = document.getElementById("testimonialVideoModal");
    const player = document.getElementById("testimonialVideoPlayer");
    const title = document.getElementById("testimonialVideoTitle");
    if (!modal || !player || !title) return;
    const closeButton = modal.querySelector(".testimonial-modal-close");
    if (closeButton && window.t) closeButton.setAttribute("aria-label", window.t("Close video"));
    let lastTrigger = null;
    let previousBodyOverflow = "";

    function closeModal() {
      if (modal.hidden) return;
      player.pause();
      player.removeAttribute("src");
      player.load();
      modal.hidden = true;
      modal.setAttribute("aria-hidden", "true");
      document.body.style.overflow = previousBodyOverflow;
      if (lastTrigger) lastTrigger.focus();
    }

    function openModal(trigger) {
      lastTrigger = trigger;
      previousBodyOverflow = document.body.style.overflow;
      title.textContent = trigger.dataset.studentName || "Student Video Testimonial";
      modal.hidden = false;
      modal.setAttribute("aria-hidden", "false");
      document.body.style.overflow = "hidden";
      player.src = trigger.dataset.testimonialVideo;
      player.load();
      closeButton.focus();
      const playRequest = player.play();
      if (playRequest && typeof playRequest.catch === "function") {
        playRequest.catch(function () { /* Native controls remain available if autoplay is blocked. */ });
      }
    }

    document.querySelectorAll("[data-testimonial-video]").forEach(function (trigger) {
      trigger.addEventListener("click", function () { openModal(trigger); });
    });
    closeButton.addEventListener("click", closeModal);
    modal.addEventListener("click", function (event) {
      if (event.target === modal) closeModal();
    });
    document.addEventListener("keydown", function (event) {
      if (modal.hidden) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeModal();
      } else if (event.key === "Tab") {
        const focusable = [closeButton, player];
        if (event.shiftKey && document.activeElement === focusable[0]) {
          event.preventDefault(); focusable[1].focus();
        } else if (!event.shiftKey && document.activeElement === focusable[1]) {
          event.preventDefault(); focusable[0].focus();
        }
      }
    });
  });
})();

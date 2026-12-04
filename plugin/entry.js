function startPanel() {
  try {
    require("./panel.js");
  } catch (error) {
    const message = "Photoshop AI Diffusion: " + String(error);
    document.getElementById("status").textContent = message;
    console.error(message, error.stack);
  }
}

if (document.getElementById("status")) startPanel();
else document.addEventListener("DOMContentLoaded", startPanel);

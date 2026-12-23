import "./styles/main.css";

async function start() {
  if (import.meta.env.MODE === "personal") {
    const { startPersonalSession, accountChanged } = await import("./stores/auth");
    if (!(await startPersonalSession())) {
      const { createApp } = await import("vue");
      const { default: AccountGate } = await import("./components/AccountGate.vue");
      createApp(AccountGate, { onAuthenticated: accountChanged }).mount("#app");
      return;
    }
    if (location.pathname === "/skill" || location.pathname === "/skill/") {
      const { createApp } = await import("vue");
      const { default: SkillGuide } = await import("./views/SkillGuideView.vue");
      document.querySelector("#app").classList.add("skill-download", "app-shell");
      createApp(SkillGuide).mount("#app");
      return;
    }
  }
  await import("./workbench");
}

start().catch(() => {
  document.getElementById("app").textContent = "TileSim 暂时无法启动，请刷新重试。";
});

import express from "express";
import cors from "cors";
import path from "node:path";
import fs from "node:fs";
import { config, llmConfigured } from "./config.ts";
import { browserRouter } from "./routes/browser.js";
import { llmRouter } from "./routes/llm.js";
import { agentRouter } from "./routes/agent.js";
import { taskRouter } from "./routes/task.js";
import { historyRouter } from "./routes/history.js";
import { browserManager } from "./browser/manager.js";

const app = express();
app.use(cors({ origin: config.webOrigin }));
app.use(express.json({ limit: "2mb" }));

// 健康检查 + 配置自检 (前端据此提示用户是否配了 key)
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    llmConfigured: llmConfigured(),
    model: config.llm.model,
    sandbox: `http://localhost:${config.port}/sandbox/search.html`,
  });
});

app.use("/api/browser", browserRouter);
app.use("/api/llm", llmRouter);
app.use("/api/agent", agentRouter);
app.use("/api/task", taskRouter);
app.use("/api/tasks", historyRouter);

// 本地 sandbox 测试页:Playwright 直接访问 http://localhost:PORT/sandbox/*.html
// (plan §3 Phase 0:对着稳定的本地页开发,避免被真实站点的弹窗/动态加载/反爬干扰)
app.use("/sandbox", express.static(config.sandboxDir));

// 生产/单源部署:若前端已 build,直接由后端伺服 dist,免去单独前端服务与跨域
// (开发期前端走 Vite :5173;dist 存在时这里也能整包在 :PORT 跑起来)
const webDist = path.join(config.repoRoot, "apps/web/dist");
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist));
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api") || req.path.startsWith("/sandbox")) return next();
    res.sendFile(path.join(webDist, "index.html"));
  });
}

const server = app.listen(config.port, () => {
  console.log(`\n  ▸ Web Agent server  http://localhost:${config.port}`);
  console.log(
    `  ▸ sandbox           http://localhost:${config.port}/sandbox/search.html`,
  );
  console.log(
    `  ▸ LLM model         ${config.llm.model}  (${llmConfigured() ? "已配置 key" : "⚠ 未配置 key"})`,
  );
  console.log(`  ▸ browser headless  ${config.browser.headless}\n`);
});

// 单进程长驻 Playwright:进程退出时清理浏览器
async function shutdown() {
  await browserManager.shutdown();
  server.close(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

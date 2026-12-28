#!/usr/bin/env node
import { AGENT_PROMPT } from "./config.js";
import { startHttpServer } from "./server/http.js";
import { startMcpServer } from "./server/mcp.js";

if (!AGENT_PROMPT) console.error("未加载 Canvas Agent 默认指令。如需启用，请在用户主目录下提供 .infinite-canvas/agent-instructions.md 并重启。");
if (process.argv[2] === "mcp") await startMcpServer();
else startHttpServer();

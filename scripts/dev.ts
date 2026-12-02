const server = Bun.spawn(["bun", "--watch", "src/main.ts"], {
  stdout: "inherit",
  stderr: "inherit",
  env: { ...process.env },
});

const web = Bun.spawn(["bunx", "vite", "--config", "web/vite.config.ts"], {
  stdout: "inherit",
  stderr: "inherit",
  env: { ...process.env },
});

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  server.kill();
  web.kill();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

console.log("› Bun Mail dev: API on http://127.0.0.1:43117, UI on http://localhost:5173");
await Promise.race([server.exited, web.exited]);
shutdown();
export {};

const { spawn } = require("child_process");

const children = [
  spawn(process.execPath, ["scripts/data-server.js"], { stdio: "inherit", env: process.env }),
  spawn(process.execPath, ["node_modules/react-scripts/scripts/start.js"], {
    stdio: "inherit",
    env: { ...process.env, HOST: process.env.HOST || "0.0.0.0" },
  }),
];

let shuttingDown = false;
const shutdown = (signal = "SIGTERM") => {
  if (shuttingDown) return;
  shuttingDown = true;
  children.forEach((child) => {
    if (child.exitCode === null && !child.killed) child.kill(signal);
  });
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

children.forEach((child) => {
  child.on("error", (error) => {
    console.error("Could not start FunViz service:", error);
    shutdown();
    process.exitCode = 1;
  });
  child.on("exit", (code) => {
    if (!shuttingDown && code !== 0) {
      process.exitCode = code || 1;
      shutdown();
    }
  });
});

const http = require("http");
const fs = require("fs/promises");
const path = require("path");
const os = require("os");
const { execFile, spawn } = require("child_process");
const { promisify } = require("util");
const execFileAsync = promisify(execFile);

// Bind beyond loopback so browsers on other devices can use the shared JSON store.
const HOST = process.env.DATA_SERVER_HOST || "0.0.0.0";
const PORT = Number(process.env.DATA_SERVER_PORT || 3001);
const DATA_DIR = path.join(__dirname, "..", "src", "data");
const FILES = {
  points: "points.json",
  virtual_walls: "virtual_walls.json",
  settings: "settings.json",
  firmware_project: "firmware_project.json",
};
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const firmwareJobs = new Map();
let activefirmwareJob = null;
let activefirmwareProcess = null;

const runPioCapture = async (args, timeout = 30000) => {
  const { stdout, stderr } = await execFileAsync("pio", args, {
    timeout,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  return { stdout, stderr };
};

const parsePioJson = (output) => {
  const firstBracket = output.indexOf("[");
  const lastBracket = output.lastIndexOf("]");
  if (firstBracket === -1 || lastBracket < firstBracket) throw new Error("PlatformIO returned unexpected JSON output");
  return JSON.parse(output.slice(firstBracket, lastBracket + 1));
};

const getPlatformioConfig = ({ platformId, platformVersion, boardId, dependencies }) => {
  const lines = [
    "[env:funviz]",
    `platform = ${platformId}@${platformVersion}`,
    `board = ${boardId}`,
    "framework = firmware",
  ];
  if (platformId === "espressif32") {
    lines.push(
      "platform_packages =",
      "  platformio/framework-firmwareespressif32@4.30312.261116"
    );
  }
  if (dependencies.length) lines.push("lib_deps =", ...dependencies.map((dependency) => `  ${dependency}`));
  return `${lines.join("\n")}\n`;
};

const asCppSource = (source) => /^\s*#\s*include\s*[<"]firmware\.h[>"]/m.test(source)
  ? source
  : `#include <firmware.h>\n\n${source}`;

const crc32 = (buffer) => {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const createZip = (entries) => {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

  entries.forEach(({ name: entryName, content }) => {
    const name = Buffer.from(entryName, "utf8");
    const data = Buffer.from(content, "utf8");
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + data.length;
  });

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
};

const startfirmwareJob = (job, project) => {
  activefirmwareJob = job.id;
  job.state = "running";
  job.startedAt = new Date().toISOString();
  const workspace = path.join(os.tmpdir(), "funviz-platformio-workspace");

  const execute = async () => {
    await fs.mkdir(path.join(workspace, "src"), { recursive: true });
    const platformioConfig = getPlatformioConfig(project);
    if (job.operation === "upload") {
      const uploadLines = [];
      if (project.transport === "wifi") uploadLines.push("upload_protocol = espota");
      uploadLines.push(`upload_port = ${project.target}`);
      if (project.transport === "wifi" && project.otaPassword) {
        uploadLines.push("upload_flags =", `  --auth=${project.otaPassword}`);
      }
      await fs.writeFile(path.join(workspace, "platformio.ini"), `${platformioConfig.trimEnd()}\n${uploadLines.join("\n")}\n`, "utf8");
    } else {
      await fs.writeFile(path.join(workspace, "platformio.ini"), platformioConfig, "utf8");
    }
    await fs.rm(path.join(workspace, "src", "main.ino"), { force: true });
    await fs.writeFile(path.join(workspace, "src", "main.cpp"), asCppSource(project.source), "utf8");

    const args = ["run", "--environment", "funviz"];
    if (job.operation === "upload") args.push("--target", "upload");
    return new Promise((resolve) => {
      const child = spawn("pio", args, { cwd: workspace, env: process.env, windowsHide: true });
      activefirmwareProcess = child;
      const appendOutput = (chunk) => {
        let text = chunk.toString();
        if (project.otaPassword) text = text.split(project.otaPassword).join("[redacted]");
        job.output = `${job.output}${text}`.slice(-120000);
      };
      child.stdout.on("data", appendOutput);
      child.stderr.on("data", appendOutput);
      const timeout = setTimeout(() => {
        job.output += "\nFunViz stopped the PlatformIO job after 15 minutes.\n";
        child.kill("SIGTERM");
      }, 15 * 60 * 1000);
      child.on("error", (error) => {
        clearTimeout(timeout);
        job.output += `\nCould not start PlatformIO: ${error.message}\n`;
        job.state = "failed";
        job.finishedAt = new Date().toISOString();
        resolve();
      });
      child.on("close", (code, signal) => {
        clearTimeout(timeout);
        if (activefirmwareProcess === child) activefirmwareProcess = null;
        job.exitCode = code;
        job.signal = signal;
        job.state = code === 0 ? "succeeded" : "failed";
        job.finishedAt = new Date().toISOString();
        resolve();
      });
    });
  };

  execute()
    .catch((error) => {
      job.output += `\n${error.message}\n`;
      job.state = "failed";
      job.finishedAt = new Date().toISOString();
    })
    .finally(async () => {
      await fs.rm(path.join(workspace, "platformio.ini"), { force: true }).catch(() => {});
      activefirmwareJob = null;
    });
};

const sendJson = (response, status, value) => {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(value));
};

const readBody = (request) => new Promise((resolve, reject) => {
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      reject(new Error("Request body is too large"));
      request.destroy();
    }
  });
  request.on("end", () => {
    try {
      resolve(JSON.parse(body || "{}"));
    } catch {
      reject(new Error("Request body must be valid JSON"));
    }
  });
  request.on("error", reject);
});

const server = http.createServer(async (request, response) => {
  const origin = request.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(origin).hostname;
      const requestHost = new URL(`http://${request.headers.host}`).hostname;
      if (originHost !== requestHost) {
        sendJson(response, 403, { error: "Cross-origin request rejected" });
        return;
      }
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Vary", "Origin");
      response.setHeader("Access-Control-Allow-Methods", "GET, PUT, POST, OPTIONS");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type");
    } catch {
      sendJson(response, 400, { error: "Invalid origin" });
      return;
    }
  }

  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return;
  }

  if (request.url === "/api/firmware/status" && request.method === "GET") {
    try {
      const { stdout } = await runPioCapture(["--version"]);
      sendJson(response, 200, { available: true, version: stdout.trim() });
    } catch (error) {
      sendJson(response, 200, {
        available: false,
        message: error.code === "ENOENT" ? "PlatformIO Core (pio) is not installed or is missing from PATH." : error.message,
      });
    }
    return;
  }

  if (request.url.startsWith("/api/firmware/boards") && request.method === "GET") {
    const search = new URL(request.url, "http://localhost").searchParams.get("search") || "esp32";
    if (!/^[a-zA-Z0-9 _.-]{1,80}$/.test(search)) {
      sendJson(response, 400, { error: "Board search contains unsupported characters" });
      return;
    }
    try {
      const { stdout } = await runPioCapture(["boards", "--json-output", search], 120000);
      const boards = parsePioJson(stdout).map((board) => ({
        id: board.id,
        name: board.name || board.id,
        platform: (board.platform || board.platform_id || "").split("/").pop(),
        frameworks: board.frameworks || [],
      })).filter((board) => board.id && board.platform);
      sendJson(response, 200, { boards });
    } catch (error) {
      sendJson(response, 503, { error: `Could not list PlatformIO boards: ${error.message}` });
    }
    return;
  }

  if (request.url === "/api/firmware/ports" && request.method === "GET") {
    try {
      const { stdout } = await runPioCapture(["device", "list", "--serial", "--json-output"], 30000);
      const result = parsePioJson(stdout);
      const ports = (Array.isArray(result) ? result : result.ports || []).map((port) => ({
        path: port.port || port.path || port.name || "",
        description: port.description || port.hw_id || "Serial port",
      })).filter((port) => port.path);
      sendJson(response, 200, { ports });
    } catch (error) {
      sendJson(response, 503, { error: `Could not list serial ports: ${error.message}` });
    }
    return;
  }

  if (request.url === "/api/firmware/download" && request.method === "POST") {
    try {
      const body = await readBody(request);
      const project = body.project || {};
      const boardId = project.boardId || "";
      const platformId = project.platformId || "";
      const platformVersion = project.platformVersion || "";
      const dependencies = Array.isArray(project.dependencies) ? project.dependencies : [];
      if (typeof project.source !== "string" || !project.source.trim()) throw new Error("firmware source is empty");
      if (!/^[a-zA-Z0-9_-]+$/.test(boardId)) throw new Error("Select a valid PlatformIO board");
      if (!/^[a-zA-Z0-9_-]+$/.test(platformId)) throw new Error("Select a valid PlatformIO platform");
      if (!/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(platformVersion)) {
        throw new Error("Enter an exact platform version, such as 8.0.0");
      }
      if (!dependencies.every((dependency) => /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_. -]+@\d+\.\d+\.\d+$/.test(dependency))) {
        throw new Error("Each library must be pinned exactly as owner/name@x.y.z");
      }

      const zip = createZip([
        { name: "funviz-firmware-project/platformio.ini", content: getPlatformioConfig({ platformId, platformVersion, boardId, dependencies }) },
        { name: "funviz-firmware-project/src/main.cpp", content: asCppSource(project.source) },
        {
          name: "funviz-firmware-project/README.md",
          content: "# FunViz firmware project\n\nOpen this folder in PlatformIO and build the `funviz` environment. The project uses the board, platform, and exact library versions selected when this ZIP was downloaded.\n",
        },
      ]);
      response.writeHead(200, {
        "Content-Type": "application/zip",
        "Content-Disposition": 'attachment; filename="funviz-firmware-project.zip"',
        "Content-Length": zip.length,
        "Cache-Control": "no-store",
      });
      response.end(zip);
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (request.url === "/api/firmware/jobs" && request.method === "POST") {
    if (activefirmwareJob) {
      sendJson(response, 409, { error: "Another PlatformIO compile or upload is already running" });
      return;
    }
    try {
      const body = await readBody(request);
      const project = body.project || {};
      const operation = body.operation;
      const boardId = project.boardId || "";
      const platformId = project.platformId || "";
      const platformVersion = project.platformVersion || "";
      const dependencies = Array.isArray(project.dependencies) ? project.dependencies : [];
      if (!["compile", "upload"].includes(operation)) throw new Error("Choose compile or upload");
      if (typeof project.source !== "string" || !project.source.trim()) throw new Error("firmware source is empty");
      if (!/^[a-zA-Z0-9_-]+$/.test(boardId)) throw new Error("Select a valid PlatformIO board");
      if (!/^[a-zA-Z0-9_-]+$/.test(platformId)) throw new Error("Select a valid PlatformIO platform");
      if (!/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(platformVersion)) {
        throw new Error("Enter an exact platform version, such as 6.10.0");
      }
      if (!dependencies.every((dependency) => /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_. -]+@\d+\.\d+\.\d+$/.test(dependency))) {
        throw new Error("Each library must be pinned exactly as owner/name@x.y.z");
      }
      if (operation === "upload") {
        if (!["usb", "wifi"].includes(project.transport)) throw new Error("Choose USB or Wi-Fi OTA upload");
        if (project.transport === "wifi" && platformId !== "espressif32") {
          throw new Error("Wi-Fi OTA is currently enabled for the ESP32 PlatformIO platform");
        }
        const target = project.target || "";
        const validTarget = project.transport === "wifi"
          ? /^[a-zA-Z0-9.-]+$/.test(target)
          : /^[a-zA-Z0-9_./:\\-]{1,255}$/.test(target);
        if (!validTarget) throw new Error(project.transport === "wifi" ? "Enter the board IP address or hostname" : "Choose a serial port");
      }
      if (project.otaPassword && !/^[a-zA-Z0-9!@._-]{1,64}$/.test(project.otaPassword)) {
        throw new Error("OTA password may use letters, numbers, dot, underscore, dash, and exclamation mark");
      }

      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const job = { id, operation, state: "queued", output: "", exitCode: null };
      firmwareJobs.set(id, job);
      while (firmwareJobs.size > 20) {
        const oldest = firmwareJobs.keys().next().value;
        if (firmwareJobs.get(oldest)?.state === "running") break;
        firmwareJobs.delete(oldest);
      }
      startfirmwareJob(job, { ...project, boardId, platformId, platformVersion, dependencies });
      sendJson(response, 202, { jobId: id });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  const jobMatch = request.url.match(/^\/api\/firmware\/jobs\/([a-zA-Z0-9-]+)$/);
  if (jobMatch && request.method === "GET") {
    const job = firmwareJobs.get(jobMatch[1]);
    if (!job) sendJson(response, 404, { error: "Compile/upload job not found" });
    else sendJson(response, 200, job);
    return;
  }

  const match = request.url.match(/^\/api\/data\/([a-z_]+)$/);
  const resource = match?.[1];
  if (!resource || !FILES[resource]) {
    sendJson(response, 404, { error: "Unknown data resource" });
    return;
  }

  const filePath = path.join(DATA_DIR, FILES[resource]);
  if (request.method === "GET") {
    try {
      const contents = await fs.readFile(filePath, "utf8");
      sendJson(response, 200, JSON.parse(contents));
    } catch (error) {
      if (error.code === "ENOENT") {
        sendJson(response, 200, { initialized: false });
      } else {
        console.error(`Could not read ${filePath}:`, error);
        sendJson(response, 500, { error: "Could not read saved data" });
      }
    }
    return;
  }

  if (request.method !== "PUT") {
    sendJson(response, 405, { error: "Method not allowed" });
    return;
  }

  try {
    const data = await readBody(request);
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      sendJson(response, 400, { error: "Data must be a JSON object" });
      return;
    }
    await fs.mkdir(DATA_DIR, { recursive: true });
    const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    await fs.writeFile(temporaryPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    await fs.rename(temporaryPath, filePath);
    sendJson(response, 200, { saved: true, file: `src/data/${FILES[resource]}` });
  } catch (error) {
    console.error(`Could not save ${resource}:`, error);
    sendJson(response, error.message.includes("JSON") ? 400 : 500, { error: error.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`FunViz JSON data API listening on http://${HOST}:${PORT}`);
  console.log(`JSON files: ${DATA_DIR}`);
});

const shutdown = () => {
  activefirmwareProcess?.kill("SIGTERM");
  server.close(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { API_BASE_URL, loadJsonData, saveJsonData } from "../data/dataStore";
import "./ProgrammingSession.css";

const SKETCH_KEY = "funviz.sketchSource";
const firmware_KEY = "funviz.firmwareSketch";
const previousStarterSketch = `// FunViz Sketch
// Write a JavaScript sketch here.

function setup() {
  createCanvas(640, 480);
}

function draw() {
  background("#202728");
  fill("#c9ef74");
  noStroke();
  circle(width / 2, height / 2, 72);
}
`;
const starterSketch = `// FunViz Sketch
// Draw with a Canvas 2D context and the provided width and height.

export function drawSketch(context, width, height) {
  context.fillStyle = "#202728";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#c9ef74";
  context.beginPath();
  context.arc(width / 2, height / 2, 36, 0, Math.PI * 2);
  context.fill();
}
`;
const starterfirmware = `#include <firmware.h>

// FunViz firmware C++ program

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
}

void loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  delay(500);
  digitalWrite(LED_BUILTIN, LOW);
  delay(500);
}
`;
const DEFAULT_ESP32_LIBRARIES = [
  "bblanchon/firmwareJson@7.4.3",
  "knolleary/PubSubClient@2.8.0",
  "adafruit/Adafruit Unified Sensor@1.1.15",
  "adafruit/Adafruit NeoPixel@1.15.6",
];

const requestfirmwareApi = async (path, options = {}) => {
  const response = await fetch(`${API_BASE_URL}${path}`, options);
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `PlatformIO request failed (${response.status})`);
  return result;
};

const wait = (duration) => new Promise((resolve) => window.setTimeout(resolve, duration));

const ProgrammingSession = () => {
  const [activeSession, setActiveSession] = useState("firmware");
  const [sidebarWidth, setSidebarWidth] = useState(228);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [sources, setSources] = useState(() => {
    const savedSketch = localStorage.getItem(SKETCH_KEY);
    return {
      sketch: !savedSketch || savedSketch === previousStarterSketch ? starterSketch : savedSketch,
      firmware: localStorage.getItem(firmware_KEY) || starterfirmware,
    };
  });
  const [board, setBoard] = useState("esp32dev");
  const [platformId, setPlatformId] = useState("espressif32");
  const [platformVersion, setPlatformVersion] = useState("8.0.0");
  const [dependencies, setDependencies] = useState(DEFAULT_ESP32_LIBRARIES.join("\n"));
  const [transport, setTransport] = useState("usb");
  const [uploadTarget, setUploadTarget] = useState("");
  const [otaPassword, setOtaPassword] = useState("");
  const [boardSearch, setBoardSearch] = useState("esp32");
  const [boardRefreshNonce, setBoardRefreshNonce] = useState(0);
  const [boards, setBoards] = useState([]);
  const [ports, setPorts] = useState([]);
  const [platformioStatus, setPlatformioStatus] = useState({ state: "checking", message: "Checking PlatformIO…" });
  const [jobRunning, setJobRunning] = useState(false);
  const [jobOutput, setJobOutput] = useState("");
  const [projectReady, setProjectReady] = useState(false);
  const [status, setStatus] = useState("Local sketch");
  const [savedAt, setSavedAt] = useState(null);
  const lineNumbersRef = useRef(null);
  const isBlocks = activeSession === "blocks";
  const isfirmware = activeSession === "firmware";
  const code = isBlocks ? "" : sources[activeSession];
  const filename = isfirmware ? "main.cpp" : "sketch.js";
  const lines = code.split("\n").length;

  useEffect(() => {
    localStorage.setItem(SKETCH_KEY, sources.sketch);
    localStorage.setItem(firmware_KEY, sources.firmware);
  }, [sources]);

  useEffect(() => {
    let active = true;
    const loadProject = async () => {
      try {
        const [project, status] = await Promise.all([
          loadJsonData("firmware_project"),
          requestfirmwareApi("/api/firmware/status"),
        ]);
        if (!active) return;
        setPlatformioStatus(status.available
          ? { state: "ready", message: `PlatformIO ${status.version}` }
          : { state: "missing", message: status.message });
        if (project.initialized) {
          setSources((current) => ({ ...current, firmware: project.source || current.firmware }));
          setBoard(project.boardId || "esp32dev");
          setPlatformId(project.platformId || "espressif32");
          setPlatformVersion(project.platformVersion || (project.platformId === "espressif32" ? "8.0.0" : ""));
          setDependencies(Array.isArray(project.dependencies)
            ? project.dependencies.join("\n")
            : DEFAULT_ESP32_LIBRARIES.join("\n"));
          setTransport(project.transport || "usb");
          setUploadTarget(project.uploadTarget || "");
          setBoardSearch(project.boardSearch || "esp32");
        }
        setProjectReady(true);
      } catch (error) {
        if (!active) return;
        setPlatformioStatus({ state: "error", message: error.message });
        setProjectReady(true);
      }
    };
    loadProject();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (platformioStatus.state !== "ready") return;
    let active = true;
    const timer = window.setTimeout(() => {
      requestfirmwareApi(`/api/firmware/boards?search=${encodeURIComponent(boardSearch)}`)
        .then((result) => { if (active) setBoards(result.boards || []); })
        .catch((error) => { if (active) setPlatformioStatus({ state: "error", message: error.message }); });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [platformioStatus.state, boardSearch, boardRefreshNonce]);

  useEffect(() => {
    if (platformioStatus.state !== "ready") return;
    requestfirmwareApi("/api/firmware/ports")
      .then((result) => setPorts(result.ports || []))
      .catch(() => setPorts([]));
  }, [platformioStatus.state]);

  useEffect(() => {
    if (!projectReady) return undefined;
    const timer = window.setTimeout(() => {
      saveJsonData("firmware_project", {
        initialized: true,
        source: sources.firmware,
        boardId: board,
        platformId,
        platformVersion,
        dependencies: dependencies.split("\n").map((line) => line.trim()).filter(Boolean),
        transport,
        uploadTarget,
        boardSearch,
      }).catch((error) => setStatus(`Could not save firmware project: ${error.message}`));
    }, 350);
    return () => window.clearTimeout(timer);
  }, [projectReady, sources.firmware, board, platformId, platformVersion, dependencies, transport, uploadTarget, boardSearch]);

  const setCode = (nextCode) => {
    setSources((current) => ({ ...current, [activeSession]: nextCode }));
    setStatus("Editing locally");
  };

  const saveSketch = () => {
    localStorage.setItem(isfirmware ? firmware_KEY : SKETCH_KEY, code);
    setSavedAt(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
    if (isfirmware) {
      saveJsonData("firmware_project", {
        initialized: true,
        source: sources.firmware,
        boardId: board,
        platformId,
        platformVersion,
        dependencies: dependencies.split("\n").map((line) => line.trim()).filter(Boolean),
        transport,
        uploadTarget,
        boardSearch,
      }).then(() => setStatus("Saved to src/data/firmware_project.json"))
        .catch((error) => setStatus(`Could not save firmware project: ${error.message}`));
    } else {
      setStatus("Saved in this browser");
    }
  };

  const downloadfirmwareProject = async () => {
    setStatus("Preparing PlatformIO project ZIP…");
    try {
      const response = await fetch(`${API_BASE_URL}/api/firmware/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project: {
            source: sources.firmware,
            boardId: board,
            platformId,
            platformVersion,
            dependencies: dependencies.split("\n").map((line) => line.trim()).filter(Boolean),
          },
        }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || `Project download failed (${response.status})`);
      }
      const fileUrl = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = fileUrl;
      anchor.download = "funviz-firmware-project.zip";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(fileUrl), 1000);
      setStatus("PlatformIO project ZIP downloaded");
    } catch (error) {
      setStatus(error.message);
    }
  };

  const downloadSketch = () => {
    if (isfirmware) {
      downloadfirmwareProject();
      return;
    }
    const file = new Blob([code], { type: "text/plain;charset=utf-8" });
    const fileUrl = URL.createObjectURL(file);
    const anchor = document.createElement("a");
    anchor.href = fileUrl;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(fileUrl);
    setStatus(`${filename} downloaded`);
  };

  const runPlatformioJob = async (operation) => {
    if (jobRunning) return;
    setJobRunning(true);
    setJobOutput("");
    setStatus(operation === "compile" ? "Compiling with PlatformIO…" : "Uploading with PlatformIO…");
    try {
      const project = {
        source: sources.firmware,
        boardId: board,
        platformId,
        platformVersion,
        dependencies: dependencies.split("\n").map((line) => line.trim()).filter(Boolean),
        transport,
        target: uploadTarget,
        otaPassword,
      };
      const { jobId } = await requestfirmwareApi("/api/firmware/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation, project }),
      });
      let job;
      do {
        await wait(850);
        job = await requestfirmwareApi(`/api/firmware/jobs/${jobId}`);
        setJobOutput(job.output || "");
      } while (["queued", "running"].includes(job.state));
      setStatus(job.state === "succeeded"
        ? operation === "compile" ? "Compile succeeded" : "Upload succeeded"
        : operation === "compile" ? "Compile failed" : "Upload failed");
    } catch (error) {
      setStatus(error.message);
      setJobOutput(error.message);
    } finally {
      setJobRunning(false);
    }
  };
  const supportsWifiOta = platformId === "espressif32";
  const canUpload = transport === "wifi" ? Boolean(uploadTarget.trim()) : Boolean(uploadTarget);

  const handleEditorKeyDown = (event) => {
    if (event.key !== "Tab") return;
    event.preventDefault();
    const input = event.currentTarget;
    const nextCode = `${code.slice(0, input.selectionStart)}  ${code.slice(input.selectionEnd)}`;
    setCode(nextCode);
    requestAnimationFrame(() => {
      input.selectionStart = input.selectionEnd = input.selectionStart + 2;
    });
  };

  return (
    <main className="programming-shell" style={{ "--programming-sidebar-width": `${sidebarOpen ? sidebarWidth : 0}px` }}>
      <header className="programming-topbar">
        <Link className="back-to-visualizer" to="/">
          <span aria-hidden="true">&#8592;</span>
          Visualizer
        </Link>
        <div className="programming-title">
          <span>WORKSPACE / {isBlocks ? "BLOCKLY PROGRAMMING" : isfirmware ? "firmware" : "SKETCH"}</span>
          <h1>{isBlocks ? "Blockly Programming" : "Programming session"}</h1>
        </div>
        <div className="editor-actions">
          <span className="save-indicator">{savedAt ? `Saved ${savedAt}` : status}</span>
          {!isBlocks && <button type="button" className="editor-button secondary" onClick={saveSketch}>Save</button>}
          {!isBlocks && <button type="button" className="editor-button primary" onClick={downloadSketch}>Download {isfirmware ? "project ZIP" : ".js"}</button>}
        </div>
      </header>

      <div className="programming-workspace">
        <aside className={`sketch-sidebar${sidebarOpen ? "" : " collapsed"}`} aria-label="Programming sessions">
          <div
            className="programming-sidebar-handle"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize programming sidebar"
            onPointerDown={(event) => {
              if (!sidebarOpen || event.target.closest("button")) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              setResizingSidebar(true);
            }}
            onPointerMove={(event) => {
              if (resizingSidebar) setSidebarWidth(Math.max(180, Math.min(460, event.clientX)));
            }}
            onPointerUp={() => setResizingSidebar(false)}
            onPointerCancel={() => setResizingSidebar(false)}
          >
            <span className="programming-sidebar-grip" aria-hidden="true">⋮</span>
            <button
              type="button"
              aria-label={sidebarOpen ? "Hide programming sidebar" : "Show programming sidebar"}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => setSidebarOpen((open) => !open)}
            >{sidebarOpen ? "‹" : "›"}</button>
          </div>
          <div className="sketch-sidebar-heading">SESSIONS</div>
          <button
            type="button"
            className={`sketch-file${isfirmware ? " active" : ""}`}
            aria-pressed={isfirmware}
            onClick={() => {
              setActiveSession("firmware");
              setStatus("firmware session");
            }}
          >
            <span className="code-file-icon">CPP</span>
            firmware
          </button>
          {isfirmware && (
            <div className="firmware-project-options">
              <div className="firmware-option-group">
                <label htmlFor="board-search">BOARD SEARCH</label>
                <div className="board-search-row">
                  <input id="board-search" value={boardSearch} onChange={(event) => setBoardSearch(event.target.value)} placeholder="e.g. ESP32, Uno" />
                  <button type="button" onClick={() => setBoardRefreshNonce((count) => count + 1)} title="Refresh board list">↻</button>
                </div>
                <select aria-label="Target board" value={board} onChange={(event) => {
                  const selected = boards.find((candidate) => candidate.id === event.target.value);
                  setBoard(event.target.value);
                  if (selected?.platform) {
                    setPlatformId(selected.platform);
                    if (selected.platform !== platformId) {
                      setPlatformVersion(selected.platform === "espressif32" ? "8.0.0" : "");
                    }
                    if (selected.platform !== "espressif32") setTransport("usb");
                  }
                }}>
                  {!boards.some((candidate) => candidate.id === board) && <option value={board}>{board} {platformioStatus.state !== "ready" ? "(PlatformIO unavailable)" : "(not in current search)"}</option>}
                  {boards.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name} — {candidate.id}</option>)}
                </select>
              </div>
              <div className="firmware-option-group">
                <label htmlFor="platform-version">PLATFORM VERSION</label>
                <input id="platform-version" value={platformVersion} onChange={(event) => setPlatformVersion(event.target.value)} placeholder="Exact version, e.g. 8.0.0" />
                <small>{platformId === "espressif32" ? "ESP32 platform 8.0.0 is paired with firmware Core 3.3.12." : `Using ${platformId}; choose its exact PlatformIO version.`}</small>
              </div>
              <div className="firmware-option-group">
                <div className="firmware-dependencies-heading">
                  <label htmlFor="firmware-dependencies">PINNED LIBRARIES</label>
                  <button type="button" onClick={() => setDependencies(DEFAULT_ESP32_LIBRARIES.join("\n"))}>Restore defaults</button>
                </div>
                <textarea id="firmware-dependencies" value={dependencies} onChange={(event) => setDependencies(event.target.value)} placeholder={'owner/library@1.2.3\nanother/library@4.5.6'} rows={4} />
                <small>Defaults: firmwareJson, MQTT, Adafruit sensors, and NeoPixel. Remove any you do not need.</small>
              </div>
              <div className="firmware-option-group">
                <label htmlFor="upload-transport">UPLOAD METHOD</label>
                <select id="upload-transport" value={transport} onChange={(event) => setTransport(event.target.value)}>
                  <option value="usb">USB serial</option>
                  <option value="wifi" disabled={!supportsWifiOta}>Wi-Fi OTA (ESP32 only)</option>
                </select>
              </div>
              {transport === "usb" ? (
                <div className="firmware-option-group">
                  <label htmlFor="upload-target">SERIAL PORT</label>
                  <div className="board-search-row">
                    <select id="upload-target" value={uploadTarget} onChange={(event) => setUploadTarget(event.target.value)}>
                      <option value="">Choose port</option>
                      {ports.map((port) => <option key={port.path} value={port.path}>{port.path} — {port.description}</option>)}
                    </select>
                    <button type="button" onClick={() => requestfirmwareApi("/api/firmware/ports").then((result) => setPorts(result.ports || [])).catch((error) => setStatus(error.message))} title="Refresh serial ports">↻</button>
                  </div>
                </div>
              ) : (
                <div className="firmware-option-group">
                  <label htmlFor="upload-target">BOARD IP / HOSTNAME</label>
                  <input id="upload-target" value={uploadTarget} onChange={(event) => setUploadTarget(event.target.value)} placeholder="192.168.1.50 or esp32.local" />
                  <small>Firmware must already have firmwareOTA enabled. First flash it over USB.</small>
                  <label htmlFor="ota-password">OTA PASSWORD (OPTIONAL)</label>
                  <input id="ota-password" type="password" value={otaPassword} onChange={(event) => setOtaPassword(event.target.value)} autoComplete="new-password" placeholder="Used for this upload only" />
                  <small>Password is kept in memory for this page and is not saved in the project JSON.</small>
                </div>
              )}
              <div className={`platformio-state ${platformioStatus.state}`} role="status">{platformioStatus.message}</div>
            </div>
          )}
          {!isfirmware && <div className="sidebar-session-status">
            <span className="session-status-dot" />
            <span>EDITOR READY</span>
          </div>}
          {isfirmware && <div className="firmware-actions">
            <button type="button" className="editor-button" disabled={jobRunning || platformioStatus.state !== "ready" || !platformVersion.trim()} onClick={() => runPlatformioJob("compile")}>Compile</button>
            <button type="button" className="editor-button primary" disabled={jobRunning || platformioStatus.state !== "ready" || !platformVersion.trim() || !canUpload} onClick={() => runPlatformioJob("upload")}>Upload</button>
          </div>
          }
        </aside>

        <section className="sketch-editor" aria-label={isfirmware ? "firmware program editor" : "JavaScript sketch editor"}>
          <div className="editor-tabbar">
            <div className="active-editor-tab">
              <span className={`code-file-icon${isfirmware ? "" : " js-file-icon"}`}>{isfirmware ? "CPP" : "JS"}</span>
              {filename}
            </div>
            <span className="editor-language">{isfirmware ? "C++" : "JavaScript"}</span>
          </div>
          <div className="editor-body">
            <div className="line-numbers" ref={lineNumbersRef} aria-hidden="true">
              {Array.from({ length: lines }, (_, index) => <span key={index}>{index + 1}</span>)}
            </div>
            <textarea
              aria-label="Sketch source code"
              className="sketch-code"
              value={code}
              spellCheck="false"
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(event) => setCode(event.target.value)}
              onKeyDown={handleEditorKeyDown}
              onScroll={(event) => {
                if (lineNumbersRef.current) lineNumbersRef.current.scrollTop = event.currentTarget.scrollTop;
              }}
            />
          </div>
          {isfirmware && <section className="platformio-console" aria-label="Compile and upload output">
            <div className="platformio-console-heading">
              <strong>PLATFORMIO OUTPUT</strong>
              <span>{jobRunning ? "RUNNING" : status}</span>
            </div>
            <pre>{jobOutput || "Compile or upload to see PlatformIO output here."}</pre>
          </section>}
          <footer className="editor-statusbar">
            <span><i /> {status}</span>
            <span>{isfirmware ? board.toUpperCase() : "SKETCH"} <b>·</b> {lines} LINES</span>
          </footer>
        </section>
      </div>
    </main>
  );
};

export default ProgrammingSession;

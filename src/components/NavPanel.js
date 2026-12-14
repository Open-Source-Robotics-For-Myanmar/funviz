// src/components/NavPanel.js
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import ROSLIB from "roslib";
import { TopicsContext } from "../context/TopicsContext";
import { TFContext } from "../context/TFContext";
import RobotBlocksEditor from "../pages/RobotBlocksEditor";
import "./NavPanel.css";

const modes = ["Navigation", "Mapping", /* "Remapping" */];
const modeIcons = { Navigation: require("../icons/navigation.svg").default, Mapping: require("../icons/mapping.svg").default };
const topicFields = [
  ["map", "Map", "nav_msgs/msg/OccupancyGrid"],
  ["scan", "Laser scan", "sensor_msgs/msg/LaserScan"],
  ["odometry", "Odometry", "nav_msgs/msg/Odometry"],
  ["tf", "TF", "tf2_msgs/TFMessage"],
  ["tfStatic", "TF static", "tf2_msgs/TFMessage"],


  ["velocity", "Velocity command", "geometry_msgs/msg/TwistStamped"], // jazzy အတွက် ပြောင်းထားတာ။ humble အတွက်ဆို geometry_msgs/msg/Twist။

  ["initialPose", "Initial pose", "geometry_msgs/msg/PoseWithCovarianceStamped"],
  ["path", "Navigation path", "nav_msgs/msg/Path"],
  ["camera", "Camera image", "sensor_msgs/msg/CompressedImage"],
];

const normalizeFrameId = (frameId) => (frameId || "").replace(/^\//, "");
const normalizeMessageType = (type) => {
  const parts = (type || "").replace(/^\//, "").split("/");
  return parts.length === 2 ? `${parts[0]}/msg/${parts[1]}` : parts.join("/");
};

const NavPanel = ({ ros, fixedFrame, setFixedFrame, mapData, odomData, showTfFrames, setShowTfFrames, panelWidth, panelOpen, onPanelToggle, onPanelResize, blocklyMode, onBlocklyToggle, blocklyActionsRef, blocklyRunning, onBlocklyRunningChange, mobileOpen, isMobileViewport = false }) => {
  const { topics, setTopics, setAvailableFrames } = useContext(TopicsContext);
  const { frameIds = [] } = useContext(TFContext);
  const [connectionState, setConnectionState] = useState("connecting");
  const [activeMode, setActiveMode] = useState(null);
  const [feedback, setFeedback] = useState("Select an operating mode");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [topicDraft, setTopicDraft] = useState(topics);
  const [availableTopics, setAvailableTopics] = useState([]);
  const [topicDiscoveryState, setTopicDiscoveryState] = useState("idle");
  const [resizingPanel, setResizingPanel] = useState(false);
  const handleDragRef = useRef(null);
  const suppressHandleToggleRef = useRef(false);
  const handleExpanded = isMobileViewport ? mobileOpen : panelOpen;

  const startHandleDrag = (event) => {
    suppressHandleToggleRef.current = false;
    if (isMobileViewport || !panelOpen || event.button > 0) return;
    handleDragRef.current = { startX: event.clientX, startWidth: panelWidth, moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setResizingPanel(true);
  };

  const moveHandleDrag = (event) => {
    const drag = handleDragRef.current;
    if (!drag) return;
    const delta = event.clientX - drag.startX;
    if (Math.abs(delta) > 3) drag.moved = true;
    if (drag.moved) {
      onPanelResize(Math.max(220, Math.min(460, drag.startWidth + delta)));
    }
  };

  const endHandleDrag = (event) => {
    const drag = handleDragRef.current;
    if (!drag) return;
    if (drag.moved) suppressHandleToggleRef.current = true;
    handleDragRef.current = null;
    setResizingPanel(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handlePanelToggle = () => {
    if (suppressHandleToggleRef.current) {
      suppressHandleToggleRef.current = false;
      return;
    }
    onPanelToggle();
  };

  const availableFrames = useMemo(() => Array.from(new Set([
    ...frameIds.map(normalizeFrameId),
    normalizeFrameId(mapData?.header?.frame_id),
    normalizeFrameId(odomData?.frameId),
  ].filter(Boolean))), [frameIds, mapData?.header?.frame_id, odomData?.frameId]);

  useEffect(() => {
    setAvailableFrames(availableFrames);
  }, [availableFrames, setAvailableFrames]);

  const defaultFixedFrame = ["map", "odom", "base_link"].find((frame) => availableFrames.includes(frame)) || "base_link";
  const selectedFixedFrame = fixedFrame || defaultFixedFrame;
  const frameOptions = Array.from(new Set(["map", "odom", "base_link", ...availableFrames, fixedFrame].filter(Boolean)));

  useEffect(() => setTopicDraft(topics), [topics]);

  useEffect(() => {
    if (!ros) {
      setConnectionState("connecting");
      return undefined;
    }

    const handleConnection = () => setConnectionState("connected");
    const handleError = () => setConnectionState("error");
    const handleClose = () => setConnectionState("disconnected");

    ros.on("connection", handleConnection);
    ros.on("error", handleError);
    ros.on("close", handleClose);

    if (ros.isConnected) handleConnection();

    return () => {
      ros.off("connection", handleConnection);
      ros.off("error", handleError);
      ros.off("close", handleClose);
    };
  }, [ros]);

  const refreshTopics = useCallback(() => {
    if (!ros?.isConnected) {
      setTopicDiscoveryState("ROS connection unavailable");
      return;
    }
    setTopicDiscoveryState("Loading topics...");
    ros.getTopics((result) => {
      const discoveredTopics = (result.topics || []).map((name, index) => ({
        name,
        type: result.types?.[index] || "",
      }));
      setAvailableTopics(discoveredTopics);
      setTopicDiscoveryState(`${discoveredTopics.length} topics found`);
    }, (error) => {
      setTopicDiscoveryState(`Topic discovery unavailable (requires rosapi): ${error}`);
    });
  }, [ros]);

  const handleModeSelect = (mode) => {
    if (!ros?.isConnected) {
      setFeedback("ROS connection unavailable");
      return;
    }

    const topic = new ROSLIB.Topic({
      ros,
      name: "/change_mode",
      messageType: "std_msgs/msg/String",
    });

    topic.publish(new ROSLIB.Message({ data: mode }));
    setActiveMode(mode);
    setFeedback(`${mode} requested`);
  };

  const handleTopicSave = (event) => {
    event.preventDefault();
    const normalized = Object.fromEntries(
      Object.entries(topicDraft).map(([key, value]) => {
        const name = value.trim();
        return [key, name.startsWith("/") ? name : `/${name}`];
      })
    );
    setTopics(normalized);
    setFeedback("Topic subscriptions updated");
  };

  return (
    <>
      <div
        className={`panel-handle-rail${resizingPanel ? " is-resizing" : ""}${isMobileViewport && mobileOpen ? " drawer-open" : ""}`}
      >
        <button
          type="button"
          className={`panel-edge-handle${handleExpanded ? " is-open" : " is-collapsed"}`}
          aria-label={handleExpanded ? "Collapse navigation panel" : "Expand navigation panel"}
          aria-expanded={handleExpanded}
          aria-controls="funviz-navigation-panel"
          title={isMobileViewport ? (handleExpanded ? "Close tools" : "Open tools") : `${handleExpanded ? "Collapse" : "Expand"} tools panel`}
          onPointerDown={startHandleDrag}
          onPointerMove={moveHandleDrag}
          onPointerUp={endHandleDrag}
          onPointerCancel={endHandleDrag}
          onClick={handlePanelToggle}
        >
          <span className="panel-handle-grip" aria-hidden="true"><i /><i /><i /></span>
          <svg className="panel-handle-chevron" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M9.5 3.5 5 8l4.5 4.5" />
          </svg>
        </button>
      </div>
      <aside id="funviz-navigation-panel" className={`nav-panel${panelOpen ? "" : " collapsed"}${blocklyMode ? " blockly-mode" : ""}${mobileOpen ? " mobile-drawer-open" : ""}${resizingPanel ? " is-resizing" : ""}`} style={{ "--nav-panel-width": `${panelWidth}px` }} aria-label="Visualizer tools">
        <div className="nav-panel-scroll">
      {blocklyMode ? (
        <>
          <div className="panel-brand">
            <img className="brand-mark brand-logo" src="/logo192.png" alt="" aria-hidden="true" />
            <div><strong>FUNVIZ</strong><span>BLOCKLY PROGRAMMING</span></div>
            <button className="blockly-nav-close" type="button" aria-label="Exit Blockly Programming" title="Back to tools" onClick={onBlocklyToggle}>←</button>
          </div>
          <div className="blockly-nav-content">
            <div className="section-heading">
              <span>PROGRAM</span>
              <span className={`connection-indicator ${connectionState}`}><i aria-hidden="true" />{connectionState === "connected" ? "ONLINE" : connectionState.toUpperCase()}</span>
            </div>
            <small>Arrange actions in order. The robot waits for each action to finish.</small>
            <div className="blockly-nav-controls">
              <button className="blockly-nav-button run" type="button" disabled={blocklyRunning} onClick={() => blocklyActionsRef?.current?.runProgram()}>▶ Run</button>
              <button className="blockly-nav-button stop" type="button" disabled={!blocklyRunning} onClick={() => blocklyActionsRef?.current?.stopProgram()}>■ Stop</button>
              <button className="blockly-nav-button" type="button" disabled={blocklyRunning} onClick={() => blocklyActionsRef?.current?.clearWorkspace()}>Clear</button>
              <button className="blockly-nav-button" type="button" onClick={() => blocklyActionsRef?.current?.refreshSavedPoints()}>Refresh points</button>
            </div>
          </div>
          <div className="blockly-nav-editor">
            <RobotBlocksEditor ref={blocklyActionsRef} onRunningChange={onBlocklyRunningChange} sidebarMode />
          </div>
        </>
      ) : (
      <>
      <div className="panel-brand">
        <img className="brand-mark brand-logo" src="/logo192.png" alt="" aria-hidden="true" />
        <div>
          <strong>FUNVIZ</strong>
          <span>ROBOT OPERATIONS</span>
        </div>
      </div>

      <div className="panel-section">
        <div className="section-heading">
          <span>MODE</span>
          <span className={`connection-indicator ${connectionState}`}>
            <i aria-hidden="true" />
            {connectionState === "connected" ? "ONLINE" : connectionState.toUpperCase()}
          </span>
        </div>
        <nav className="mode-list" aria-label="Operating mode">
          {modes.map((mode) => (
            <button
              key={mode}
              className={`mode-button${activeMode === mode ? " active" : ""}`}
              type="button"
              aria-pressed={activeMode === mode}
              onClick={() => handleModeSelect(mode)}
            >
              <img className={`mode-icon${mode === "Navigation" ? " monochrome-icon" : ""}`} src={modeIcons[mode]} alt="" aria-hidden="true" />
              <span>{mode}</span>
              <span className="mode-arrow" aria-hidden="true">&#8599;</span>
            </button>
          ))}
        </nav>
      </div>

      <div className={`panel-tools${advancedOpen ? " advanced-open" : ""}`}>
        <button className="tool-link rl-coming-soon" type="button" disabled title="Reinforcement Learning is coming soon">
          <img className="tool-icon" src={require("../icons/AI.svg").default} alt="" aria-hidden="true" />
          <span>Reinforcement Learning (coming soon)</span>
          <span className="tool-link-arrow" aria-hidden="true">· · ·</span>
        </button>
        <button className="tool-link programming-link" type="button" aria-pressed={false} onClick={onBlocklyToggle}>
          <img className="tool-icon" src={require("../icons/blocky.svg").default} alt="" aria-hidden="true" />
          <span>Blockly Programming</span>
          <span className="tool-link-arrow" aria-hidden="true">&#8594;</span>
        </button>
        <Link className="tool-link programming-link" to="/programming">
          <img className="tool-icon monochrome-icon" src={require("../icons/programming.svg").default} alt="" aria-hidden="true" />
          <span>firmware session</span>
          <span className="tool-link-arrow" aria-hidden="true">&#8599;</span>
        </Link>
        <button
          className="tool-link advanced-toggle"
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((open) => !open)}
        >
          <img className="tool-icon monochrome-icon" src={require("../icons/advanced.svg").default} alt="" aria-hidden="true" />
          <span>RMW (robot middleware)</span>
          <span className="tool-link-arrow" aria-hidden="true">{advancedOpen ? "−" : "+"}</span>
        </button>
        {advancedOpen && (
          <form className="topic-editor" onSubmit={handleTopicSave}>
            <button className={`tf-panel-toggle${showTfFrames ? " active" : ""}`} type="button" aria-pressed={showTfFrames} onClick={() => setShowTfFrames((visible) => !visible)}>
              <img src={require("../icons/tf.svg").default} alt="" aria-hidden="true" />
              <span>View TF</span>
              <span className="tf-toggle-state">{showTfFrames ? "On" : "Off"}</span>
            </button>
            <div className="topic-editor-heading">
              <span>ADVANCED SETTINGS</span>
              <span>ROS FRAME AND TOPICS</span>
            </div>
            <label className="fixed-frame-field">
              <span>Fixed frame<small>Default priority: map, odom, base_link</small></span>
              <select
                aria-label="Fixed frame"
                value={selectedFixedFrame}
                onChange={(event) => setFixedFrame(event.target.value)}
              >
                {frameOptions.map((frame) => <option key={frame} value={frame}>{frame}</option>)}
              </select>
            </label>
            <div className="topic-list-heading">TOPIC SUBSCRIPTIONS</div>
            <button
              className="topic-refresh"
              type="button"
              onClick={refreshTopics}
              disabled={!ros?.isConnected}
            >
              Refresh available topics
              <span>{topicDiscoveryState}</span>
            </button>
            <div className="topic-list" aria-label="ROS topic settings">
              {topicFields.map(([key, label, type]) => (
                <label className="topic-field" key={key}>
                  <span>{label}<small>{type}</small></span>
                  <select
                    aria-label={`${label} topic`}
                    title={topicDraft[key] || topics[key] || ""}
                    value={topicDraft[key] || ""}
                    onChange={(event) => setTopicDraft((current) => ({ ...current, [key]: event.target.value }))}
                  >
                    {(() => {
                      const matchingTopics = availableTopics.filter((topic) => (
                        normalizeMessageType(topic.type) === normalizeMessageType(type)
                      ));
                      const currentTopic = topicDraft[key] || topics[key];
                      const currentIsDiscovered = matchingTopics.some((topic) => topic.name === currentTopic);
                      return (
                        <>
                          {!currentIsDiscovered && currentTopic && (
                            <option value={currentTopic}>{currentTopic} (not discovered)</option>
                          )}
                          {matchingTopics.length === 0 && !currentTopic && (
                            <option value="">No matching topics found</option>
                          )}
                          {matchingTopics.map((topic) => (
                            <option key={topic.name} value={topic.name}>{topic.name}</option>
                          ))}
                        </>
                      );
                    })()}
                  </select>
                  {(topicDraft[key] || topics[key] || "").length > 28 && (
                    <small className="topic-current-value">{topicDraft[key] || topics[key]}</small>
                  )}
                </label>
              ))}
            </div>
            <button className="topic-apply" type="submit">
              Apply topics
            </button>
            <small className="topic-storage-note">RMW topics and fixed frame are saved in <code>src/data/settings.json</code>.</small>
          </form>
        )}
      </div>

      <div className="panel-footer" role="status" aria-live="polite">
        <span className="footer-label">COMMAND</span>
        <span>{feedback}</span>
      </div>
        </>
      )}
        </div>
      </aside>
    </>
  );
};

export default NavPanel;

import React, { forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useRef, useState } from "react";
import * as Blockly from "blockly";
import "blockly/blocks";
import "blockly/msg/en";
import { RosContext } from "../context/RosContext";
import { loadJsonData } from "../data/dataStore";
import "./RobotBlocksEditor.css";

const STORAGE_KEY = "funviz.robotBlocklyWorkspace.v1";
const NAVIGATION_ACTION = "/navigate_to_pose";
const SPIN_ACTION = "/spin";
let currentPoints = [];
const FunVizBlocklyTheme = Blockly.Theme.defineTheme("funviz", {
  base: Blockly.Themes.Classic,
  blockStyles: {
    motion_blocks: { colourPrimary: "#4c97ff", colourSecondary: "#3373cc", colourTertiary: "#2865b0" },
    control_blocks: { colourPrimary: "#ffab19", colourSecondary: "#cf8b12", colourTertiary: "#ad7410" },
  },
  categoryStyles: {
    motion_category: { colour: "#4c97ff" },
    control_category: { colour: "#ffab19" },
  },
  componentStyles: {
    workspaceBackgroundColour: "#f7f8fa",
    toolboxBackgroundColour: "#ffffff",
    toolboxForegroundColour: "#303746",
    flyoutBackgroundColour: "#ffffff",
    flyoutForegroundColour: "#303746",
    flyoutOpacity: 1,
    scrollbarColour: "#aeb7c4",
    scrollbarOpacity: 0.55,
    insertionMarkerColour: "#4c97ff",
    insertionMarkerOpacity: 0.25,
    cursorColour: "#4c97ff",
  },
});

const pointDropdownOptions = () => currentPoints.length
  ? currentPoints.map((point) => [point.name, point.id])
  : [["No saved points", ""]];

if (!Blockly.Blocks.funviz_spin) {
  Blockly.Blocks.funviz_spin = {
    init() {
      this.appendDummyInput()
        .appendField("spin by")
        .appendField(new Blockly.FieldNumber(90, -360, 360, 1), "DEGREES")
        .appendField("degrees");
      this.setPreviousStatement(true);
      this.setNextStatement(true);
      this.setStyle("motion_blocks");
      this.setTooltip("Turn in place by this many degrees.");
    },
  };

  Blockly.Blocks.funviz_wait = {
    init() {
      this.appendDummyInput()
        .appendField("wait")
        .appendField(new Blockly.FieldNumber(1, 0, 3600, 0.1), "SECONDS")
        .appendField("seconds");
      this.setPreviousStatement(true);
      this.setNextStatement(true);
      this.setStyle("control_blocks");
      this.setTooltip("Pause the script for this many seconds.");
    },
  };

  Blockly.Blocks.funviz_go_point = {
    init() {
      this.appendDummyInput()
        .appendField("go to")
        .appendField(new Blockly.FieldDropdown(pointDropdownOptions), "POINT_ID");
      this.setPreviousStatement(true);
      this.setNextStatement(true);
      this.setStyle("motion_blocks");
      this.setTooltip("Navigate to a saved point from the map.");
    },
  };

  Blockly.Blocks.funviz_if_else = {
    init() {
      this.appendValueInput("CONDITION").setCheck("Boolean").appendField("if");
      this.appendStatementInput("THEN").appendField("then");
      this.appendStatementInput("ELSE").appendField("else");
      this.setPreviousStatement(true);
      this.setNextStatement(true);
      this.setStyle("control_blocks");
      this.setTooltip("Run the then blocks when the condition is true; otherwise run else.");
    },
  };
}

const toolboxForPoints = (points) => ({
  kind: "categoryToolbox",
  contents: [
    {
      kind: "category",
      name: "Motion",
      categorystyle: "motion_category",
      contents: [
        { kind: "block", type: "funviz_spin" },
        ...points.map((point) => ({
          kind: "block",
          type: "funviz_go_point",
          fields: { POINT_ID: point.id },
        })),
      ],
    },
    {
      kind: "category",
      name: "Control",
      categorystyle: "control_category",
      contents: [
        { kind: "block", type: "funviz_wait" },
        {
          kind: "block",
          type: "funviz_if_else",
          inputs: {
            CONDITION: {
              shadow: { type: "logic_boolean", fields: { BOOL: "TRUE" } },
            },
          },
        },
        { kind: "block", type: "logic_boolean" },
      ],
    },
  ],
});

const appendRunnableBlocks = (firstBlock, sequence = []) => {
  let block = firstBlock;
  while (block) {
    if (["funviz_wait", "funviz_spin", "funviz_go_point"].includes(block.type)) {
      sequence.push(block);
    } else if (block.type === "funviz_if_else") {
      const condition = block.getInputTargetBlock("CONDITION")?.getFieldValue("BOOL") === "TRUE";
      appendRunnableBlocks(block.getInputTargetBlock(condition ? "THEN" : "ELSE"), sequence);
    }
    block = block.getNextBlock();
  }
  return sequence;
};

const RobotBlocksEditor = forwardRef(({ onRunningChange, sidebarMode = false }, ref) => {
  const ros = useContext(RosContext);
  const hostRef = useRef(null);
  const workspaceRef = useRef(null);
  const activeGoalRef = useRef(null);
  const runningRef = useRef(false);
  const waitTimersRef = useRef(new Set());
  const waitResolversRef = useRef(new Map());
  const [connected, setConnected] = useState(Boolean(ros?.isConnected));
  const [running, setRunning] = useState(false);
  const [savedPoints, setSavedPoints] = useState([]);
  const [logs, setLogs] = useState([]);

  const refreshSavedPoints = useCallback(async () => {
    try {
      const data = await loadJsonData("points");
      const points = Array.isArray(data.points)
        ? data.points.filter((point) => point.id && point.name && Number.isFinite(point.x) && Number.isFinite(point.y))
        : [];
      currentPoints = points;
      setSavedPoints(points);
      if (workspaceRef.current) workspaceRef.current.updateToolbox(toolboxForPoints(points));
    } catch (error) {
      setLogs((current) => [...current, `Could not load map points: ${error.message}`]);
    }
  }, []);

  useEffect(() => {
    onRunningChange?.(running);
  }, [running, onRunningChange]);

  useEffect(() => {
    refreshSavedPoints();
    const interval = window.setInterval(refreshSavedPoints, 3000);
    return () => window.clearInterval(interval);
  }, [refreshSavedPoints]);

  useEffect(() => {
    if (!hostRef.current) return undefined;
    const workspace = Blockly.inject(hostRef.current, {
      toolbox: toolboxForPoints(currentPoints),
      renderer: "geras",
      theme: FunVizBlocklyTheme,
      trashcan: true,
      move: { scrollbars: true, drag: true, wheel: true },
      zoom: { controls: true, wheel: true, startScale: 0.9, maxScale: 1.5, minScale: 0.5, scaleSpeed: 1.1 },
      grid: { spacing: 20, length: 3, colour: "#d9dce2", snap: false },
      sounds: false,
    });
    workspaceRef.current = workspace;

    try {
      const savedWorkspace = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (savedWorkspace) Blockly.serialization.workspaces.load(savedWorkspace, workspace);
    } catch (error) {
      localStorage.removeItem(STORAGE_KEY);
      console.warn("Could not restore Blockly workspace:", error);
    }

    const persistWorkspace = (event) => {
      if (event.isUiEvent) return;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Blockly.serialization.workspaces.save(workspace)));
    };
    workspace.addChangeListener(persistWorkspace);
    const resize = () => Blockly.svgResize(workspace);
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(hostRef.current);
    window.addEventListener("resize", resize);
    requestAnimationFrame(resize);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", resize);
      workspace.dispose();
      workspaceRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!ros) {
      setConnected(false);
      return undefined;
    }
    const onConnection = () => setConnected(true);
    const onClose = () => setConnected(false);
    ros.on("connection", onConnection);
    ros.on("close", onClose);
    setConnected(Boolean(ros.isConnected));
    return () => {
      ros.off("connection", onConnection);
      ros.off("close", onClose);
    };
  }, [ros]);

  const runActionGoal = ({ actionName, actionType, args, startedMessage, completedMessage, timeoutMs = 30000 }) => new Promise((resolve, reject) => {
    if (!ros?.isConnected || !ros.socket?.addEventListener) {
      reject(new Error("ROS bridge is disconnected"));
      return;
    }
    const goalId = `blockly-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const socket = ros.socket;
    const timeout = window.setTimeout(() => finish(new Error(`${actionName} did not finish. Check that its Nav2 action server is active.`)), timeoutMs);
    const finish = (error, succeeded = false) => {
      window.clearTimeout(timeout);
      if (activeGoalRef.current?.id === goalId) activeGoalRef.current = null;
      socket.removeEventListener("message", onMessage);
      ros.off("close", onRosClose);
      if (error) reject(error);
      else resolve(succeeded);
    };
    const onMessage = (event) => {
      if (typeof event.data !== "string") return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.id !== goalId || message.action !== actionName || message.op !== "action_result") return;
      if (message.status === 4) {
        setLogs((current) => [...current, completedMessage]);
        finish(null, true);
      } else if (message.status === 5 || message.status === 6) {
        if (message.status === 5) finish(null, false);
        else finish(new Error(`${actionName} aborted: ${message.values || "navigation action aborted"}`));
      } else {
        finish(new Error(`${actionName} failed: ${message.values || "goal rejected or aborted"}`));
      }
    };
    const onRosClose = () => finish(new Error("ROS bridge disconnected while waiting for the action"));

    activeGoalRef.current = { id: goalId, action: actionName };
    socket.addEventListener("message", onMessage);
    ros.on("close", onRosClose);
    setLogs((current) => [...current, startedMessage]);
    ros.callOnConnection({ op: "send_action_goal", id: goalId, action: actionName, action_type: actionType, args, feedback: true });
  });

  const spin = (degrees) => {
    const angle = Number(degrees);
    if (!Number.isFinite(angle) || angle < -360 || angle > 360) throw new Error("Spin angle must be between -360 and 360 degrees");
    if (angle === 0) return Promise.resolve(true);
    const radians = angle * Math.PI / 180;
    const timeoutMs = Math.max(20000, Math.ceil(Math.abs(angle) / 90) * 15000);
    const timeAllowance = Math.max(10, Math.ceil(Math.abs(radians) / 0.4 + 5));
    return runActionGoal({
      actionName: SPIN_ACTION,
      actionType: "nav2_msgs/action/Spin",
      startedMessage: `Spin ${angle}° (${radians.toFixed(3)} rad) sent to ${SPIN_ACTION}`,
      completedMessage: `Spin ${angle}° complete`,
      timeoutMs,
      args: { target_yaw: radians, time_allowance: { sec: timeAllowance, nanosec: 0 } },
    });
  };

  const navigateToPoint = (pointId) => {
    const point = savedPoints.find((savedPoint) => savedPoint.id === pointId);
    if (!point) throw new Error("Saved map point is no longer available. Refresh the Motion toolbox.");
    return runActionGoal({
      actionName: NAVIGATION_ACTION,
      actionType: "nav2_msgs/action/NavigateToPose",
      startedMessage: `Going to ${point.name}`,
      completedMessage: `Reached ${point.name}`,
      timeoutMs: 5 * 60 * 1000,
      args: {
        pose: {
          header: { stamp: { sec: 0, nanosec: 0 }, frame_id: point.frameId || "map" },
          pose: { position: { x: point.x, y: point.y, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
        },
        behavior_tree: "",
      },
    });
  };

  const waitForSeconds = (seconds) => new Promise((resolve) => {
    const duration = Math.max(0, Math.min(3600, Number(seconds) || 0)) * 1000;
    setLogs((current) => [...current, `Wait started: ${Number(seconds) || 0} seconds`]);
    const timer = window.setTimeout(() => {
      waitTimersRef.current.delete(timer);
      waitResolversRef.current.delete(timer);
      if (runningRef.current) setLogs((current) => [...current, "Wait complete"]);
      resolve(runningRef.current);
    }, duration);
    waitTimersRef.current.add(timer);
    waitResolversRef.current.set(timer, resolve);
  });

  const runProgram = async () => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const roots = workspace.getTopBlocks(true);
    const sequence = roots.flatMap((root) => appendRunnableBlocks(root));
    if (!sequence.length) {
      setLogs(["Add Go to point, Spin, or Wait blocks to create a runnable script."]);
      return;
    }
    if (sequence.some((block) => ["funviz_spin", "funviz_go_point"].includes(block.type)) && !ros?.isConnected) {
      setLogs(["Connect ROS 2 before running Spin or Go to point blocks. Wait and If can run without ROS."]);
      return;
    }
    runningRef.current = true;
    setRunning(true);
    setLogs(["Blockly script started"]);
    try {
      for (let index = 0; index < sequence.length && runningRef.current; index += 1) {
        const block = sequence[index];
        block.select();
        setLogs((current) => [...current, `Step ${index + 1} of ${sequence.length}`]);
        if (block.type === "funviz_wait") {
          const seconds = block.getFieldValue("SECONDS");
          setLogs((current) => [...current, `Wait ${seconds} seconds`]);
          if (!await waitForSeconds(seconds)) break;
        } else if (block.type === "funviz_spin") {
          const degrees = block.getFieldValue("DEGREES");
          setLogs((current) => [...current, `Spin ${degrees}°`]);
          const succeeded = await spin(degrees);
          if (!succeeded && runningRef.current) throw new Error("Spin action was canceled");
          if (!succeeded) break;
        } else if (block.type === "funviz_go_point") {
          const pointId = block.getFieldValue("POINT_ID");
          const point = savedPoints.find((savedPoint) => savedPoint.id === pointId);
          setLogs((current) => [...current, `Go to ${point?.name || "saved point"}`]);
          const succeeded = await navigateToPoint(pointId);
          if (!succeeded && runningRef.current) throw new Error("Navigation action was canceled");
          if (!succeeded) break;
        }
      }
      if (runningRef.current) {
        setLogs((current) => [...current, "Blockly script complete"]);
      }
      else setLogs((current) => [...current, "Blockly script stopped"]);
    } catch (error) {
      runningRef.current = false;
      setLogs((current) => [...current, `Error: ${error.message}`]);
    } finally {
      workspace.getAllBlocks(false).forEach((block) => block.unselect());
      runningRef.current = false;
      setRunning(false);
    }
  };

  const stopProgram = () => {
    runningRef.current = false;
    waitTimersRef.current.forEach((timer) => {
      window.clearTimeout(timer);
      waitResolversRef.current.get(timer)?.(false);
    });
    waitTimersRef.current.clear();
    waitResolversRef.current.clear();
    const activeGoal = activeGoalRef.current;
    if (activeGoal && ros?.isConnected) {
      ros.callOnConnection({ op: "cancel_action_goal", id: activeGoal.id, action: activeGoal.action });
    }
    setLogs((current) => [...current, "Stop requested"]);
  };

  const clearWorkspace = () => {
    workspaceRef.current?.clear();
    setLogs([]);
  };

  useImperativeHandle(ref, () => ({ runProgram, stopProgram, clearWorkspace, refreshSavedPoints }));

  return (
    <section className={`robot-blockly-editor${sidebarMode ? " sidebar-blockly-editor" : ""}`} aria-label="Blockly robot programming">
      <header className="blockly-editor-toolbar">
        <div className="blockly-editor-heading">
          <strong>Blockly Programming</strong>
          <span><i className={connected ? "connected" : ""} />{connected ? "ROS connected" : "ROS offline"}</span>
        </div>
      </header>
      <div className="blockly-editor-hint">
        Connect blocks in one stack: <b>Go to point</b> <span>→</span> <b>Wait or Spin</b> <span>→</span> <b>Go to next point</b>
      </div>
      <div className="blockly-workspace-wrap" ref={hostRef} />
      <footer className="blockly-output" aria-live="polite">
        <strong>OUTPUT</strong>
        <div className="blockly-output-log">
          {logs.length ? logs.slice(-4).map((entry, index) => <span key={`${index}-${entry}`}>{entry}</span>) : <span>{savedPoints.length} saved map points · Connect ROS to run navigation and spin. Wait runs locally.</span>}
        </div>
      </footer>
    </section>
  );
});

export default RobotBlocksEditor;

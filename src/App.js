import './App.css';
import { useCallback, useContext, useEffect, useRef, useState } from "react";

import NavPanel from "./components/NavPanel";
import Logo3D from "./components/Logo3D";
import { RosContext } from "./context/RosContext";
import VirtualJoystick from "./context/VirtualJoystick";
import { LidarContext } from "./context/LidarContext";
import { CameraContext } from "./context/CameraContext";
import { MapContext } from "./context/MapContext";
import { TFProvider } from "./context/TFContext";
import { OdomContext } from "./context/OdomContext"
import { TopicsContext } from "./context/TopicsContext";
import { Routes, Route, Navigate } from "react-router-dom";
import ProgrammingSession from "./pages/ProgrammingSession";

import * as THREE from "three";
import ROSLIB from "roslib";
import robotIconUrl from "./icons/robot.svg";
import initialPoseIconUrl from "./icons/init_pose.svg";
import positionMarkerIconUrl from "./icons/position_marker.svg";
import wallIconUrl from "./icons/wall.svg";
import cameraIconUrl from "./icons/camera.svg";
import { loadJsonData, saveJsonData } from "./data/dataStore";

const normalizeFrameId = (frameId) => (frameId || "").replace(/^\//, "");
const rosImageToDataUrl = (message) => {
  if (!message?.data || !message.width || !message.height) return "";
  if (typeof message.data === "string" && message.data.startsWith("data:")) return message.data;

  const encoding = (message.encoding || "rgb8").toLowerCase();
  const channels = encoding === "rgba8" || encoding === "bgra8"
    ? 4
    : encoding === "mono8" || encoding === "8uc1"
      ? 1
      : 3;
  const step = message.step || message.width * channels;
  const binary = window.atob(message.data);
  const canvas = document.createElement("canvas");
  canvas.width = message.width;
  canvas.height = message.height;
  const context = canvas.getContext("2d");
  if (!context) return "";

  const imageData = context.createImageData(message.width, message.height);
  const pixels = imageData.data;
  for (let y = 0; y < message.height; y += 1) {
    const rowStart = y * step;
    for (let x = 0; x < message.width; x += 1) {
      const source = rowStart + x * channels;
      const target = (y * message.width + x) * 4;
      if (channels === 1) {
        const gray = binary.charCodeAt(source);
        pixels[target] = gray;
        pixels[target + 1] = gray;
        pixels[target + 2] = gray;
        pixels[target + 3] = 255;
      } else {
        const first = binary.charCodeAt(source);
        const second = binary.charCodeAt(source + 1);
        const third = binary.charCodeAt(source + 2);
        if (encoding.startsWith("bgr")) {
          pixels[target] = third;
          pixels[target + 1] = second;
          pixels[target + 2] = first;
        } else {
          pixels[target] = first;
          pixels[target + 1] = second;
          pixels[target + 2] = third;
        }
        pixels[target + 3] = channels === 4 ? binary.charCodeAt(source + 3) : 255;
      }
    }
  }
  context.putImageData(imageData, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.85);
};
const SAVED_POSITIONS_KEY = "funviz.savedPositions";
const VIRTUAL_WALLS_KEY = "funviz.virtualWalls";
const KEEPOUT_MASK_TOPIC = "/funviz/keepout_mask";
const COSTMAP_FILTER_INFO_TOPIC = "/funviz/costmap_filter_info";
const CAMERA_FOV = 75;
const INITIAL_CAMERA_DISTANCE = 8;
const KEEPOUT_WALL_RADIUS = 0.25;

const updateOrthographicFrustum = (camera, width, height, distance) => {
  if (!width || !height) return;
  const halfHeight = distance * Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV / 2));
  const halfWidth = halfHeight * (width / height);
  camera.left = -halfWidth;
  camera.right = halfWidth;
  camera.top = halfHeight;
  camera.bottom = -halfHeight;
  camera.userData.viewDistance = distance;
  camera.updateProjectionMatrix();
};

const buildKeepoutMask = (mapData, walls) => {
  if (!mapData?.info?.width || !mapData?.info?.height || !mapData?.info?.resolution) return null;
  const { width, height, resolution, origin } = mapData.info;
  const mask = new Array(width * height).fill(0);
  const originPosition = origin?.position || { x: 0, y: 0 };
  const originOrientation = origin?.orientation || { x: 0, y: 0, z: 0, w: 1 };
  const mapYaw = Math.atan2(
    2 * (originOrientation.w * originOrientation.z + originOrientation.x * originOrientation.y),
    1 - 2 * (originOrientation.y ** 2 + originOrientation.z ** 2)
  );
  const cosYaw = Math.cos(mapYaw);
  const sinYaw = Math.sin(mapYaw);
  const worldToMap = (x, y) => {
    const dx = x - originPosition.x;
    const dy = y - originPosition.y;
    return {
      x: (cosYaw * dx + sinYaw * dy) / resolution,
      y: (-sinYaw * dx + cosYaw * dy) / resolution,
    };
  };
  const wallRadius = KEEPOUT_WALL_RADIUS;
  const cellRadius = Math.ceil(wallRadius / resolution) + 1;

  walls.forEach((wall) => {
    const start = worldToMap(wall.x1, wall.y1);
    const end = worldToMap(wall.x2, wall.y2);
    const minX = Math.max(0, Math.floor(Math.min(start.x, end.x)) - cellRadius);
    const maxX = Math.min(width - 1, Math.ceil(Math.max(start.x, end.x)) + cellRadius);
    const minY = Math.max(0, Math.floor(Math.min(start.y, end.y)) - cellRadius);
    const maxY = Math.min(height - 1, Math.ceil(Math.max(start.y, end.y)) + cellRadius);
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const segmentLengthSquared = dx * dx + dy * dy;
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const px = x + 0.5;
        const py = y + 0.5;
        const projection = segmentLengthSquared === 0
          ? 0
          : Math.max(0, Math.min(1, ((px - start.x) * dx + (py - start.y) * dy) / segmentLengthSquared));
        const distance = Math.hypot(px - (start.x + projection * dx), py - (start.y + projection * dy)) * resolution;
        if (distance <= wallRadius) mask[y * width + x] = 100;
      }
    }
  });

  return new ROSLIB.Message({
    header: { stamp: { sec: 0, nanosec: 0 }, frame_id: mapData.header?.frame_id || "map" },
    info: mapData.info,
    data: mask,
  });
};

const useMediaQuery = (query) => {
  const [matches, setMatches] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = () => setMatches(media.matches);
    onChange();
    media.addEventListener?.("change", onChange);
    return () => media.removeEventListener?.("change", onChange);
  }, [query]);
  return matches;
};

function Visualizer() {
  const ros = useContext(RosContext);
  const { topics, fixedFrame, setFixedFrame, availableFrames } = useContext(TopicsContext);
  const { lidarData, lidarFrameId, lidarStamp } = useContext(LidarContext);
  const {
    cameraPosition,
    setCameraPosition,
    startDrag,
    updateDrag,
    endDrag,
    cameraRotation,
    setCameraRotation,
    cameraDistance,
    setCameraDistance,
    panByScreenDelta,
  } = useContext(CameraContext);

  const mountRef = useRef();
  const cameraRef = useRef(null);
  const sceneRef = useRef(null);
  const lidarPointsRef = useRef([]);
  const virtualWallGroupRef = useRef(null);
  const keepoutMaskPublisherRef = useRef(null);
  const costmapFilterInfoPublisherRef = useRef(null);
  const virtualWallsRef = useRef([]);
  const mapDataRef = useRef(null);
  const wallStartRef = useRef(null);
  const [sceneReady, setSceneReady] = useState(false);
  const [positionMarkersReady, setPositionMarkersReady] = useState(0);
  const [rosConnected, setRosConnected] = useState(Boolean(ros?.isConnected));
  const [showTfFrames, setShowTfFrames] = useState(false);
  const [navPanelWidth, setNavPanelWidth] = useState(266);
  const [navPanelOpen, setNavPanelOpen] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [blocklyMode, setBlocklyMode] = useState(false);
  const [blocklyRunning, setBlocklyRunning] = useState(false);
  const blocklyActionsRef = useRef(null);
  const panelWidthBeforeBlocklyRef = useRef(266);
  const isMobileViewport = useMediaQuery("(max-width: 768px)");

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
    const timer = window.setTimeout(() => window.dispatchEvent(new Event("resize")), 280);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [navPanelOpen, mobileDrawerOpen, isMobileViewport]);

  const { mapData } = useContext(MapContext);
  const mapMeshRef = useRef(null);
  const mapSourcePoseRef = useRef(null);
  const { odomData, transformPose, transformRevision } = useContext(OdomContext);

  const actionFrame = fixedFrame
    || ["map", "odom", "base_link"].find((frame) => availableFrames.includes(frame))
    || "base_link";

  const goalStartRef = useRef(null);
  const goalMarkerRef = useRef(null);
  const robotMarkerRef = useRef(null);
  const robotPoseRef = useRef(null);
  const navigationPathRef = useRef(null);
  const savedPositionMarkersRef = useRef(new Map());
  const poseMarkerTargetRef = useRef(null);
  const actionMessageHandlerRef = useRef(null);
  const pathActionMessageHandlerRef = useRef(null);
  const pathGoalRef = useRef(null);
  const pinchDistanceRef = useRef(null);
  const lastTouchPositionRef = useRef(null);
  const lastPanCenterRef = useRef(null);
  const cameraInitializedFromOdomRef = useRef(false);
  const userMovedCameraRef = useRef(false);
  const lastCenteredFrameRef = useRef(null);
  const [goPoseMode, setGoPoseMode] = useState(false);
  const [initialPoseMode, setInitialPoseMode] = useState(false);
  const [pathMode, setPathMode] = useState(false);
  const [pathPoints, setPathPoints] = useState([]);
  const [createWaypointMode, setCreateWaypointMode] = useState(false);
  const [virtualWallMode, setVirtualWallMode] = useState(false);
  const [virtualWallMenuOpen, setVirtualWallMenuOpen] = useState(false);
  const [wallPreview, setWallPreview] = useState(null);
  const [pendingSavedPosition, setPendingSavedPosition] = useState(null);
  const [positionMenuOpen, setPositionMenuOpen] = useState(false);
  const [pathOptionsOpen, setPathOptionsOpen] = useState(false);
  const [newPositionName, setNewPositionName] = useState("");
  const [savedPositions, setSavedPositions] = useState(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(SAVED_POSITIONS_KEY) || "[]");
      return Array.isArray(stored) ? stored.filter((point) => point?.id && point?.name && Number.isFinite(point.x) && Number.isFinite(point.y)) : [];
    } catch {
      return [];
    }
  });
  const [virtualWalls, setVirtualWalls] = useState(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(VIRTUAL_WALLS_KEY) || "[]");
      return Array.isArray(stored)
        ? stored.filter((wall) => wall?.id && [wall.x1, wall.y1, wall.x2, wall.y2].every(Number.isFinite))
        : [];
    } catch {
      return [];
    }
  });
  const [submittedPath, setSubmittedPath] = useState(null);
  const [pathLoopCount, setPathLoopCount] = useState("1");
  const [infinitePathLoops, setInfinitePathLoops] = useState(false);
  const [activePathGoal, setActivePathGoal] = useState(null);
  const [pathCancelRequested, setPathCancelRequested] = useState(false);
  const [navigationPath, setNavigationPath] = useState(null);
  const [goalStatus, setGoalStatus] = useState("");
  const [cameraPreviewOpen, setCameraPreviewOpen] = useState(false);
  const [cameraImage, setCameraImage] = useState("");
  const [jsonStoreReady, setJsonStoreReady] = useState(false);

  useEffect(() => {
    let active = true;
    const migrateExistingData = async () => {
      try {
        const [pointsFile, wallsFile] = await Promise.all([
          loadJsonData("points"),
          loadJsonData("virtual_walls"),
        ]);
        const legacyPoints = JSON.parse(localStorage.getItem(SAVED_POSITIONS_KEY) || "[]");
        const legacyWalls = JSON.parse(localStorage.getItem(VIRTUAL_WALLS_KEY) || "[]");
        const points = pointsFile.initialized
          ? pointsFile.points
          : Array.isArray(legacyPoints) ? legacyPoints : [];
        const walls = wallsFile.initialized
          ? wallsFile.walls
          : Array.isArray(legacyWalls) ? legacyWalls : [];

        if (!active) return;
        setSavedPositions(Array.isArray(points)
          ? points.filter((point) => point?.id && point?.name && Number.isFinite(point.x) && Number.isFinite(point.y))
          : []);
        setVirtualWalls(Array.isArray(walls)
          ? walls.filter((wall) => wall?.id && [wall.x1, wall.y1, wall.x2, wall.y2].every(Number.isFinite))
          : []);

        await Promise.all([
          ...(!pointsFile.initialized ? [saveJsonData("points", { initialized: true, points })] : []),
          ...(!wallsFile.initialized ? [saveJsonData("virtual_walls", { initialized: true, walls })] : []),
        ]);
        localStorage.removeItem(SAVED_POSITIONS_KEY);
        localStorage.removeItem(VIRTUAL_WALLS_KEY);
      } catch (error) {
        console.error("Could not load FunViz JSON data; retaining browser data until the API is available:", error);
      } finally {
        if (active) setJsonStoreReady(true);
      }
    };

    migrateExistingData();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    setCameraImage("");
    if (!cameraPreviewOpen || !ros?.isConnected || !topics.camera) return undefined;

    // Accept either a raw image topic or its /compressed sibling, whichever the
    // robot publishes. This keeps the camera working when the configured topic
    // and the actual publisher disagree (e.g. /camera/image_raw vs /compressed).
    const configuredTopic = topics.camera.replace(/\/+$/, "");
    const rawTopicName = configuredTopic.replace(/\/compressed$/, "");
    const compressedTopicName = /\/compressed$/.test(configuredTopic)
      ? configuredTopic
      : `${configuredTopic}/compressed`;

    const handleCompressedImage = (message) => {
      if (!message?.data) return;
      if (message.data.startsWith?.("data:")) {
        setCameraImage(message.data);
        return;
      }
      const format = (message.format || "jpeg").toLowerCase();
      const mimeType = format.includes("png") ? "image/png" : format.includes("webp") ? "image/webp" : "image/jpeg";
      setCameraImage(`data:${mimeType};base64,${message.data}`);
    };
    const handleRawImage = (message) => {
      const dataUrl = rosImageToDataUrl(message);
      if (dataUrl) setCameraImage(dataUrl);
    };

    const subscriptions = [
      { name: rawTopicName, messageType: "sensor_msgs/msg/Image", handler: handleRawImage },
      ...(compressedTopicName !== rawTopicName
        ? [{ name: compressedTopicName, messageType: "sensor_msgs/msg/CompressedImage", handler: handleCompressedImage }]
        : []),
    ].map(({ name, messageType, handler }) => {
      const topic = new ROSLIB.Topic({
        ros,
        name,
        messageType,
        throttle_rate: 100,
        queue_length: 1,
      });
      topic.subscribe(handler);
      return { topic, handler };
    });

    return () => subscriptions.forEach(({ topic, handler }) => topic.unsubscribe(handler));
  }, [cameraPreviewOpen, ros, topics.camera]);

  useEffect(() => {
    if (pathPoints.length >= 2 || activePathGoal) setPathOptionsOpen(true);
  }, [pathPoints, activePathGoal]);

  const closeToolPanels = (keep) => {
    if (keep !== "walls") setVirtualWallMenuOpen(false);
    if (keep !== "positions") {
      setPositionMenuOpen(false);
      if (createWaypointMode) setCreateWaypointMode(false);
    }
    if (keep !== "path") setPathOptionsOpen(false);
  };

  useEffect(() => {
    if (!jsonStoreReady) return;
    saveJsonData("points", { initialized: true, points: savedPositions })
      .catch((error) => console.error("Could not save points to src/data/points.json:", error));
  }, [jsonStoreReady, savedPositions]);

  useEffect(() => {
    if (!jsonStoreReady) return;
    saveJsonData("virtual_walls", { initialized: true, walls: virtualWalls })
      .catch((error) => console.error("Could not save virtual walls to src/data/virtual_walls.json:", error));
  }, [jsonStoreReady, virtualWalls]);

  virtualWallsRef.current = virtualWalls;
  mapDataRef.current = mapData;

  useEffect(() => {
    if (!ros) return undefined;
    const maskPublisher = new ROSLIB.Topic({
      ros,
      name: KEEPOUT_MASK_TOPIC,
      messageType: "nav_msgs/msg/OccupancyGrid",
      queue_size: 1,
      latch: true,
    });
    const infoPublisher = new ROSLIB.Topic({
      ros,
      name: COSTMAP_FILTER_INFO_TOPIC,
      messageType: "nav2_msgs/msg/CostmapFilterInfo",
      queue_size: 1,
      latch: true,
    });
    keepoutMaskPublisherRef.current = maskPublisher;
    costmapFilterInfoPublisherRef.current = infoPublisher;
    infoPublisher.publish(new ROSLIB.Message({
      header: { stamp: { sec: 0, nanosec: 0 }, frame_id: "map" },
      type: 0,
      filter_mask_topic: KEEPOUT_MASK_TOPIC,
      base: 0.0,
      multiplier: 1.0,
    }));
    const currentMask = buildKeepoutMask(mapDataRef.current, virtualWallsRef.current);
    if (currentMask) maskPublisher.publish(currentMask);
    return () => {
      maskPublisher.unadvertise();
      infoPublisher.unadvertise();
      keepoutMaskPublisherRef.current = null;
      costmapFilterInfoPublisherRef.current = null;
    };
  }, [ros]);

  useEffect(() => {
    const mask = buildKeepoutMask(mapData, virtualWalls);
    if (mask) keepoutMaskPublisherRef.current?.publish(mask);
  }, [mapData, virtualWalls]);

  useEffect(() => () => {
    if (actionMessageHandlerRef.current && ros?.socket) {
      ros.socket.removeEventListener("message", actionMessageHandlerRef.current);
    }
    if (pathActionMessageHandlerRef.current && ros?.socket) {
      ros.socket.removeEventListener("message", pathActionMessageHandlerRef.current);
    }
  }, [ros]);

  const clearGoalMarker = useCallback(() => {
    if (!goalMarkerRef.current || !sceneRef.current) return;
    sceneRef.current.remove(goalMarkerRef.current);
    goalMarkerRef.current.traverse((object) => {
      object.geometry?.dispose();
      object.material?.dispose();
    });
    goalMarkerRef.current = null;
    poseMarkerTargetRef.current = null;
  }, []);

  useEffect(() => {
    const target = poseMarkerTargetRef.current;
    if (target && odomData?.position
      && Math.hypot(odomData.position.x - target.x, odomData.position.y - target.y) <= 0.25) {
      clearGoalMarker();
    }
  }, [clearGoalMarker, odomData]);

  useEffect(() => {
    const visiblePath = submittedPath || pathPoints;
    if (!sceneRef.current || visiblePath.length === 0) return undefined;
    const points = visiblePath.map(({ x, y }) => new THREE.Vector3(x, y, 0.24));
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: 0x62cbe8, linewidth: 2 }));
    const markers = points.map((point) => {
      const marker = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 8), new THREE.MeshBasicMaterial({ color: 0x62cbe8 }));
      marker.position.copy(point);
      sceneRef.current.add(marker);
      return marker;
    });
    sceneRef.current.add(line);
    return () => {
      sceneRef.current?.remove(line);
      line.geometry.dispose();
      line.material.dispose();
      markers.forEach((marker) => {
        sceneRef.current?.remove(marker);
        marker.geometry.dispose();
        marker.material.dispose();
      });
    };
  }, [pathPoints, sceneReady, submittedPath]);

  useEffect(() => {
    if (!sceneReady || !sceneRef.current || savedPositions.length === 0) return undefined;
    let cancelled = false;
    let markerTexture = null;
    const groups = [];
    const markerGroups = new Map();
    new THREE.TextureLoader().load(positionMarkerIconUrl, (texture) => {
      if (cancelled) { texture.dispose(); return; }
      markerTexture = texture;
      texture.colorSpace = THREE.SRGBColorSpace;
      savedPositions.forEach((savedPosition) => {
        const group = new THREE.Group();
        group.position.z = 0.22;
        group.visible = false;
        const icon = new THREE.Mesh(
          new THREE.PlaneGeometry(0.32, 0.36),
          new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, side: THREE.DoubleSide })
        );
        icon.position.y = 0.17;
        icon.position.z = 0.04;
        icon.renderOrder = 18;
        group.add(icon);

        const labelCanvas = document.createElement("canvas");
        labelCanvas.width = 512;
        labelCanvas.height = 96;
        const context = labelCanvas.getContext("2d");
        context.font = "bold 48px Arial, sans-serif";
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.lineJoin = "round";
        context.lineWidth = 9;
        context.strokeStyle = "rgba(21, 26, 27, 0.94)";
        context.strokeText(savedPosition.name, 256, 48, 490);
        context.fillStyle = "#ffffff";
        context.fillText(savedPosition.name, 256, 48, 490);
        const labelTexture = new THREE.CanvasTexture(labelCanvas);
        labelTexture.colorSpace = THREE.SRGBColorSpace;
        const labelWidth = Math.max(0.48, Math.min(2.2, savedPosition.name.length * 0.095));
        const label = new THREE.Mesh(
          new THREE.PlaneGeometry(labelWidth, 0.18),
          new THREE.MeshBasicMaterial({ map: labelTexture, transparent: true, depthWrite: false, side: THREE.DoubleSide })
        );
        label.position.set(0, -0.2, 0.04);
        label.renderOrder = 19;
        group.add(label);
        groups.push(group);
        markerGroups.set(savedPosition.id, group);
        sceneRef.current?.add(group);
      });
      savedPositionMarkersRef.current = markerGroups;
      setPositionMarkersReady((revision) => revision + 1);
    });
    return () => {
      cancelled = true;
      const textures = new Set();
      if (markerTexture) textures.add(markerTexture);
      groups.forEach((group) => {
        sceneRef.current?.remove(group);
        group.traverse((object) => {
          object.geometry?.dispose();
          if (object.material) {
            if (object.material.map) textures.add(object.material.map);
            object.material.dispose();
          }
        });
      });
      textures.forEach((texture) => texture.dispose());
      savedPositionMarkersRef.current = new Map();
    };
  }, [savedPositions, sceneReady]);

  useEffect(() => {
    const markers = savedPositionMarkersRef.current;
    savedPositions.forEach((savedPosition) => {
      const marker = markers.get(savedPosition.id);
      if (!marker) return;
      const transformed = transformPose(
        { x: savedPosition.x, y: savedPosition.y, z: 0 },
        { x: 0, y: 0, z: 0, w: 1 },
        savedPosition.frameId,
        actionFrame
      );
      const sameFrame = normalizeFrameId(savedPosition.frameId) === normalizeFrameId(actionFrame);
      const position = transformed?.position || (sameFrame ? savedPosition : null);
      marker.visible = Boolean(position);
      if (position) marker.position.set(position.x, position.y, 0.22);
    });
  }, [actionFrame, positionMarkersReady, savedPositions, transformPose, transformRevision]);

  useEffect(() => {
    if (activePathGoal || !submittedPath?.length || !odomData?.position) return;
    const finalPoint = submittedPath[submittedPath.length - 1];
    if (Math.hypot(odomData.position.x - finalPoint.x, odomData.position.y - finalPoint.y) <= 0.25) {
      setSubmittedPath(null);
    }
  }, [activePathGoal, odomData, submittedPath]);

  const handleCreatePoint = () => {
    closeToolPanels("positions");
    setPositionMenuOpen(true);
    setVirtualWallMode(false);
    wallStartRef.current = null;
    setWallPreview(null);
    if (createWaypointMode) {
      setCreateWaypointMode(false);
      setGoalStatus("Point creation cancelled");
      return;
    }
    setPendingSavedPosition(null);
    setNewPositionName("");
    setCreateWaypointMode(true);
    setPathMode(false);
    setGoPoseMode(false);
    setInitialPoseMode(false);
    setGoalStatus("Click the map to place a saved position");
  };

  const handleSavePosition = (event) => {
    event.preventDefault();
    const normalizedName = newPositionName.trim();
    if (!normalizedName) return false;
    if (savedPositions.some((point) => point.name.toLowerCase() === normalizedName.toLowerCase())) {
      setGoalStatus("A saved position already uses that name");
      return;
    }
    setSavedPositions((points) => [...points, {
      id: `position-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      name: normalizedName,
      x: pendingSavedPosition.x,
      y: pendingSavedPosition.y,
      frameId: pendingSavedPosition.frameId,
    }]);
    setPendingSavedPosition(null);
    setNewPositionName("");
    setGoalStatus(`Saved position: ${normalizedName}`);
  };

  const sendNavigationGoal = (position, yaw = 0, trackGoalMarker = false) => {
    if (!ros?.isConnected) {
      setGoalStatus("ROS connection unavailable");
      return;
    }
    const socket = ros.socket;
    if (!socket?.addEventListener) {
      setGoalStatus("ROS connection does not support action goals");
      return;
    }
    if (trackGoalMarker) {
      poseMarkerTargetRef.current = { x: position.x, y: position.y };
      if (odomData?.position && Math.hypot(odomData.position.x - position.x, odomData.position.y - position.y) <= 0.25) clearGoalMarker();
    }
    if (actionMessageHandlerRef.current) socket.removeEventListener("message", actionMessageHandlerRef.current);

    const goalId = `funviz-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const actionName = "/navigate_to_pose";
    const actionMessageHandler = (event) => {
      if (typeof event.data !== "string") return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.id !== goalId || message.action !== actionName) return;
      if (message.op === "action_feedback") {
        setGoalStatus("Navigation in progress");
      } else if (message.op === "action_result") {
        socket.removeEventListener("message", actionMessageHandler);
        actionMessageHandlerRef.current = null;
        if (message.result && message.status === 4) {
          setGoalStatus("Navigation succeeded");
          if (trackGoalMarker) clearGoalMarker();
        } else if (message.result && message.status === 5) {
          setGoalStatus("Navigation canceled");
        } else {
          setGoalStatus(`Navigation failed: ${message.values || "goal rejected"}`);
        }
        setGoPoseMode(false);
      }
    };
    actionMessageHandlerRef.current = actionMessageHandler;
    socket.addEventListener("message", actionMessageHandler);
    setGoalStatus("Goal submitted; waiting for navigation feedback");
    ros.callOnConnection({
      op: "send_action_goal",
      id: goalId,
      action: actionName,
      action_type: "nav2_msgs/action/NavigateToPose",
      args: {
        pose: {
          header: { stamp: { sec: 0, nanosec: 0 }, frame_id: actionFrame },
          pose: {
            position: { x: position.x, y: position.y, z: 0 },
            orientation: { x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) },
          },
        },
        behavior_tree: "",
      },
      feedback: true,
    });
  };

  const getSavedPositionInActionFrame = (savedPosition) => {
    const transformed = transformPose(
      { x: savedPosition.x, y: savedPosition.y, z: 0 },
      { x: 0, y: 0, z: 0, w: 1 },
      savedPosition.frameId,
      actionFrame
    );
    const sameFrame = normalizeFrameId(savedPosition.frameId) === normalizeFrameId(actionFrame);
    return transformed?.position || (sameFrame ? savedPosition : null);
  };

  const goToSavedPosition = (savedPosition) => {
    setCreateWaypointMode(false);
    setPendingSavedPosition(null);
    const position = getSavedPositionInActionFrame(savedPosition);
    if (!position) {
      setGoalStatus(`Cannot transform ${savedPosition.name} into ${actionFrame}`);
      return;
    }
    sendNavigationGoal(position, 0);
  };

  useEffect(() => {
    if (!sceneReady || !sceneRef.current) return undefined;
    const loader = new THREE.TextureLoader();
    loader.load(robotIconUrl, (texture) => {
      const marker = new THREE.Mesh(
        new THREE.PlaneGeometry(0.55, 0.55),
        new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, side: THREE.DoubleSide })
      );
      marker.position.z = 0.18;
      marker.renderOrder = 15;
      robotMarkerRef.current = marker;
      sceneRef.current?.add(marker);
      if (robotPoseRef.current) {
        marker.position.set(robotPoseRef.current.position.x, robotPoseRef.current.position.y, 0.18);
        marker.rotation.z = robotPoseRef.current.yaw - Math.PI / 2;
      }
    });
    return () => {
      if (robotMarkerRef.current) {
        sceneRef.current?.remove(robotMarkerRef.current);
        robotMarkerRef.current.geometry.dispose();
        robotMarkerRef.current.material.map?.dispose();
        robotMarkerRef.current.material.dispose();
        robotMarkerRef.current = null;
      }
    };
  }, [sceneReady]);

  useEffect(() => {
    if (!odomData?.position || !odomData?.orientation) return;
    const { x, y, z, w } = odomData.orientation;
    const yaw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
    robotPoseRef.current = { position: odomData.position, yaw };
    if (robotMarkerRef.current) {
      robotMarkerRef.current.position.set(odomData.position.x, odomData.position.y, 0.18);
      // The SVG points up (+Y), while ROS yaw zero points along +X.
      robotMarkerRef.current.rotation.z = yaw - Math.PI / 2;
    }
  }, [odomData]);

  useEffect(() => {
    if (!sceneReady || !sceneRef.current) return undefined;
    const group = new THREE.Group();
    const addWall = (wall, preview = false) => {
      const frameId = wall.frameId || "map";
      const toViewFrame = (x, y) => {
        if (normalizeFrameId(frameId) === normalizeFrameId(actionFrame)) return { x, y };
        return transformPose({ x, y, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, frameId, actionFrame)?.position;
      };
      const start = toViewFrame(wall.x1, wall.y1);
      const end = toViewFrame(wall.x2, wall.y2);
      if (!start || !end) return;
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const length = Math.hypot(dx, dy);
      if (length < 0.03) return;
      const zone = new THREE.Mesh(
        new THREE.BoxGeometry(length, KEEPOUT_WALL_RADIUS * 2, 0.02),
        new THREE.MeshBasicMaterial({
          color: preview ? 0xffa45b : 0xff514d,
          transparent: true,
          opacity: preview ? 0.28 : 0.24,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      zone.position.set((start.x + end.x) / 2, (start.y + end.y) / 2, 0.055);
      zone.rotation.z = Math.atan2(dy, dx);
      zone.renderOrder = 8;
      group.add(zone);

      const material = new THREE.MeshBasicMaterial({
        color: preview ? 0xffa45b : 0xff514d,
        transparent: preview,
        opacity: preview ? 0.78 : 0.98,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(length, 0.08, 0.035), material);
      mesh.position.set((start.x + end.x) / 2, (start.y + end.y) / 2, 0.075);
      mesh.rotation.z = Math.atan2(dy, dx);
      mesh.renderOrder = 8;
      group.add(mesh);
    };
    virtualWalls.forEach((wall) => addWall(wall));
    if (wallPreview) addWall({ ...wallPreview, frameId: "map" }, true);
    sceneRef.current.add(group);
    virtualWallGroupRef.current = group;
    return () => {
      sceneRef.current?.remove(group);
      group.traverse((object) => {
        object.geometry?.dispose();
        object.material?.dispose();
      });
      if (virtualWallGroupRef.current === group) virtualWallGroupRef.current = null;
    };
  }, [actionFrame, sceneReady, transformPose, virtualWalls, wallPreview]);

  useEffect(() => {
    if (!ros || !topics.path) return undefined;
    const pathTopic = new ROSLIB.Topic({
      ros,
      name: topics.path,
      messageType: "nav_msgs/msg/Path",
    });
    pathTopic.subscribe((message) => setNavigationPath(message));
    return () => pathTopic.unsubscribe();
  }, [ros, topics.path]);

  useEffect(() => {
    if (navigationPathRef.current && sceneRef.current) {
      sceneRef.current.remove(navigationPathRef.current);
      navigationPathRef.current.geometry.dispose();
      navigationPathRef.current.material.dispose();
      navigationPathRef.current = null;
    }
    if (!sceneReady || !sceneRef.current || !navigationPath?.poses?.length) return undefined;

    const points = navigationPath.poses.map((poseStamped) => {
      const pose = poseStamped.pose;
      const frameId = poseStamped.header?.frame_id || navigationPath.header?.frame_id;
      const transformed = transformPose(pose.position, pose.orientation, frameId, actionFrame);
      const sameFrame = normalizeFrameId(frameId) === normalizeFrameId(actionFrame);
      const position = transformed?.position || (sameFrame ? pose.position : null);
      if (!position) return null;
      return new THREE.Vector3(position.x, position.y, 0.12);
    }).filter(Boolean);
    if (points.length < 2) return undefined;

    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const material = new THREE.LineBasicMaterial({ color: 0x42d8e8, linewidth: 2 });
    const line = new THREE.Line(geometry, material);
    line.renderOrder = 12;
    sceneRef.current.add(line);
    navigationPathRef.current = line;

    return () => {
      sceneRef.current?.remove(line);
      geometry.dispose();
      material.dispose();
      if (navigationPathRef.current === line) navigationPathRef.current = null;
    };
  }, [actionFrame, navigationPath, sceneReady, transformPose, transformRevision]);

  useEffect(() => {
    if (!ros) {
      setRosConnected(false);
      return undefined;
    }

    const handleConnection = () => setRosConnected(true);
    const handleDisconnect = () => setRosConnected(false);

    ros.on("connection", handleConnection);
    ros.on("close", handleDisconnect);
    ros.on("error", handleDisconnect);
    setRosConnected(Boolean(ros.isConnected));

    return () => {
      ros.off("connection", handleConnection);
      ros.off("close", handleDisconnect);
      ros.off("error", handleDisconnect);
    };
  }, [ros]);

  // Map Visualization Effect
  useEffect(() => {
    if (!mapData?.info || !sceneReady || !sceneRef.current) return;

    const { width, height, resolution, origin } = mapData.info;
    const pixels = new Uint8Array(width * height * 4);
    mapData.data.forEach((value, index) => {
      const offset = index * 4;
      if (value < 0) {
        pixels.set([113, 128, 119, 90], offset);
      } else if (value === 0) {
        pixels.set([42, 52, 48, 36], offset);
      } else {
        pixels.set([205, 221, 192, 220], offset);
      }
    });

    const mapTexture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat);
    mapTexture.magFilter = THREE.NearestFilter;
    mapTexture.minFilter = THREE.NearestFilter;
    mapTexture.generateMipmaps = false;
    mapTexture.unpackAlignment = 1;
    mapTexture.needsUpdate = true;

    const mapGeometry = new THREE.PlaneGeometry(width * resolution, height * resolution);
    const mapMaterial = new THREE.MeshBasicMaterial({
      map: mapTexture,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mapMesh = new THREE.Mesh(mapGeometry, mapMaterial);
    const yaw = origin?.orientation
      ? Math.atan2(
        2 * (origin.orientation.w * origin.orientation.z + origin.orientation.x * origin.orientation.y),
        1 - 2 * (origin.orientation.y ** 2 + origin.orientation.z ** 2)
      )
      : 0;
    const centerX = width * resolution / 2;
    const centerY = height * resolution / 2;
    const originPosition = origin?.position || { x: 0, y: 0, z: 0 };
    const sourceOrientation = origin?.orientation || { x: 0, y: 0, z: 0, w: 1 };
    mapSourcePoseRef.current = {
      position: {
        x: originPosition.x + Math.cos(yaw) * centerX - Math.sin(yaw) * centerY,
        y: originPosition.y + Math.sin(yaw) * centerX + Math.cos(yaw) * centerY,
        z: originPosition.z || 0,
      },
      orientation: sourceOrientation,
      frameId: mapData.header?.frame_id || "",
    };
    mapMesh.renderOrder = -10;

    if (mapMeshRef.current) {
      sceneRef.current.remove(mapMeshRef.current);
      mapMeshRef.current.geometry.dispose();
      mapMeshRef.current.material.map.dispose();
      mapMeshRef.current.material.dispose();
    }
    sceneRef.current.add(mapMesh);
    mapMeshRef.current = mapMesh;
  }, [mapData, sceneReady]);

  useEffect(() => {
    const mapMesh = mapMeshRef.current;
    const sourcePose = mapSourcePoseRef.current;
    if (!mapMesh || !sourcePose) return;

    const pose = transformPose(
      sourcePose.position,
      sourcePose.orientation,
      sourcePose.frameId,
      actionFrame
    );
    const sameFrame = normalizeFrameId(sourcePose.frameId) === normalizeFrameId(actionFrame);
    if (!pose && !sameFrame) {
      mapMesh.visible = false;
      return;
    }
    mapMesh.visible = true;
    const mapPose = pose || sourcePose;
    const { x, y, z } = mapPose.position;
    const { x: qx, y: qy, z: qz, w: qw } = mapPose.orientation;
    mapMesh.position.set(x, y, z - 0.2);
    mapMesh.rotation.z = Math.atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qy ** 2 + qz ** 2));
  }, [actionFrame, mapData, transformPose, transformRevision]);

  // Scene Initialization
  useEffect(() => {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x202728);
    const initialWidth = mountRef.current.clientWidth;
    const initialHeight = mountRef.current.clientHeight;
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
    updateOrthographicFrustum(camera, initialWidth, initialHeight, INITIAL_CAMERA_DISTANCE);
    cameraRef.current = camera;
    sceneRef.current = scene;
    setSceneReady(true);

    const renderer = new THREE.WebGLRenderer();
    renderer.setSize(mountRef.current.clientWidth, mountRef.current.clientHeight);
    mountRef.current.appendChild(renderer.domElement);

    const gridHelper = new THREE.GridHelper(8, 8, 0x53615a, 0x39443f);
    gridHelper.rotation.x = Math.PI / 2;
    gridHelper.position.set(0, 0, 0);
    gridHelper.renderOrder = -5;
    scene.add(gridHelper);

    const handleResize = () => {
      const { clientWidth, clientHeight } = mountRef.current;
      if (!clientWidth || !clientHeight) return;
      updateOrthographicFrustum(camera, clientWidth, clientHeight, camera.userData.viewDistance || INITIAL_CAMERA_DISTANCE);
      renderer.setSize(clientWidth, clientHeight);
    };
    window.addEventListener("resize", handleResize);
    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(mountRef.current);

    const lidarGeometry = new THREE.BufferGeometry();
    // Orthographic views treat point size as screen pixels, so keep LiDAR returns visible while zooming.
    const lidarMaterial = new THREE.PointsMaterial({ color: 0xff0000, size: 4, sizeAttenuation: false });
    const lidarPoints = new THREE.Points(lidarGeometry, lidarMaterial);
    lidarPoints.renderOrder = 10;
    scene.add(lidarPoints);
    lidarPointsRef.current = lidarGeometry;

    let animationFrameId;
    const animate = () => {
      animationFrameId = requestAnimationFrame(animate);
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(animationFrameId);
      scene.traverse((object) => {
        object.geometry?.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.filter(Boolean).forEach((material) => {
          material.map?.dispose();
          material.dispose();
        });
      });
      renderer.domElement.remove();
      renderer.dispose();
      mapMeshRef.current = null;
      sceneRef.current = null;
      resizeObserver.disconnect();
      window.removeEventListener("resize", handleResize);
    };
  }, []);

  useEffect(() => {
    const geometry = lidarPointsRef.current;
    if (!geometry) return;
    const sensorOrigin = { x: 0, y: 0, z: 0 };
    const sensorOrientationPose = { x: 0, y: 0, z: 0, w: 1 };
    const timestampedSensorPose = lidarFrameId
      ? transformPose(sensorOrigin, sensorOrientationPose, lidarFrameId, actionFrame, lidarStamp)
      : null;
    const sensorPose = timestampedSensorPose
      || (lidarFrameId && transformPose(sensorOrigin, sensorOrientationPose, lidarFrameId, actionFrame))
      || (odomData?.position && normalizeFrameId(odomData.frameId) === normalizeFrameId(actionFrame)
        ? {
          frameId: actionFrame,
          position: odomData.position,
          orientation: odomData.orientation || sensorOrientationPose,
        }
        : null);
    if (!sensorPose || lidarData.length === 0) {
      geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3));
      geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0);
      return;
    }
    const sensorOrientation = new THREE.Quaternion(
      sensorPose.orientation.x,
      sensorPose.orientation.y,
      sensorPose.orientation.z,
      sensorPose.orientation.w
    );
    const sensorPosition = new THREE.Vector3(sensorPose.position.x, sensorPose.position.y, sensorPose.position.z);
    const positions = new Float32Array(lidarData.length * 3);
    lidarData.forEach((point, index) => {
      const fixedPoint = new THREE.Vector3(point.x, point.y, point.z)
        .applyQuaternion(sensorOrientation)
        .add(sensorPosition);
      positions.set([fixedPoint.x, fixedPoint.y, fixedPoint.z + 0.15], index * 3);
    });
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.computeBoundingSphere();
  }, [actionFrame, lidarData, lidarFrameId, lidarStamp, odomData, transformPose, transformRevision]);

  useEffect(() => {
    const camera = cameraRef.current;
    if (camera) {
      camera.position.set(cameraPosition.x, cameraPosition.y, cameraDistance);
      camera.rotation.set(0, 0, cameraRotation.z);
      updateOrthographicFrustum(camera, mountRef.current?.clientWidth, mountRef.current?.clientHeight, cameraDistance);
    }

    if (odomData) {
      const { position } = odomData;

      if (!cameraInitializedFromOdomRef.current) {
        cameraInitializedFromOdomRef.current = true;
        if (!userMovedCameraRef.current) {
          setCameraPosition({ x: position.x, y: position.y, z: cameraPosition.z });
        }
      }
    }
  }, [cameraPosition, cameraRotation, cameraDistance, odomData, setCameraPosition]);

  useEffect(() => {
    if (!actionFrame) return;
    if (lastCenteredFrameRef.current === actionFrame) return;
    if (userMovedCameraRef.current && lastCenteredFrameRef.current === null) {
      lastCenteredFrameRef.current = actionFrame;
      return;
    }

    if (actionFrame === normalizeFrameId(mapData?.header?.frame_id) && mapData?.info) {
      const { width, height, resolution, origin } = mapData.info;
      const yaw = origin?.orientation
        ? Math.atan2(
          2 * (origin.orientation.w * origin.orientation.z + origin.orientation.x * origin.orientation.y),
          1 - 2 * (origin.orientation.y ** 2 + origin.orientation.z ** 2)
        )
        : 0;
      const centerX = width * resolution / 2;
      const centerY = height * resolution / 2;
      const originPosition = origin?.position || { x: 0, y: 0 };
      setCameraPosition({
        x: originPosition.x + Math.cos(yaw) * centerX - Math.sin(yaw) * centerY,
        y: originPosition.y + Math.sin(yaw) * centerX + Math.cos(yaw) * centerY,
        z: cameraPosition.z,
      });
      lastCenteredFrameRef.current = actionFrame;
    } else if (actionFrame === normalizeFrameId(odomData?.frameId)) {
      setCameraPosition({ x: 0, y: 0, z: cameraPosition.z });
      lastCenteredFrameRef.current = actionFrame;
    } else if (actionFrame === "base_link" && odomData?.position) {
      setCameraPosition({
        x: odomData.position.x,
        y: odomData.position.y,
        z: cameraPosition.z,
      });
      lastCenteredFrameRef.current = actionFrame;
    }
  }, [actionFrame, cameraPosition.z, mapData, odomData, setCameraPosition]);

  const getWorldPoint = (event) => {
    if (!cameraRef.current || !mountRef.current) return null;
    const bounds = mountRef.current.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
      -((event.clientY - bounds.top) / bounds.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(pointer, cameraRef.current);
    return raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), new THREE.Vector3());
  };

  const startVirtualWallDrawing = () => {
    closeToolPanels();
    if (normalizeFrameId(actionFrame) !== "map") {
      setGoalStatus("Set the RMW fixed frame to map before drawing a Nav2 virtual wall");
      setVirtualWallMode(false);
      return;
    }
    const nextMode = !virtualWallMode;
    setVirtualWallMode(nextMode);
    setGoPoseMode(false);
    setInitialPoseMode(false);
    setPathMode(false);
    setCreateWaypointMode(false);
    wallStartRef.current = null;
    setWallPreview(null);
    setGoalStatus(nextMode ? "Drag on the map to place a Nav2 virtual wall" : "Virtual wall drawing finished");
  };

  const deleteVirtualWall = (wallId) => {
    setVirtualWalls((walls) => walls.filter((wall) => wall.id !== wallId));
    setGoalStatus("Virtual wall removed from the Nav2 keepout mask");
  };

  const clearVirtualWalls = () => {
    setVirtualWalls([]);
    setGoalStatus("Virtual walls cleared from the Nav2 keepout mask");
  };

  const updateGoalMarker = (start, end) => {
    if (!sceneRef.current) return;
    if (goalMarkerRef.current) {
      sceneRef.current.remove(goalMarkerRef.current);
      goalMarkerRef.current.traverse((object) => {
        object.geometry?.dispose();
        object.material?.dispose();
      });
    }
    const direction = new THREE.Vector3(end.x - start.x, end.y - start.y, 0);
    const length = Math.max(direction.length(), 0.02);
    direction.normalize();
    const marker = new THREE.ArrowHelper(
      direction,
      new THREE.Vector3(start.x, start.y, 0.22),
      length,
      0xc9ef74,
      Math.min(0.35, length * 0.35),
      Math.min(0.22, length * 0.22)
    );
    marker.renderOrder = 20;
    sceneRef.current.add(marker);
    goalMarkerRef.current = marker;
  };

  const handleCanvasMouseDown = (event) => {
    if (virtualWallMode) {
      event.preventDefault();
      const point = getWorldPoint(event);
      if (point) {
        wallStartRef.current = { x: point.x, y: point.y };
        setWallPreview({ x1: point.x, y1: point.y, x2: point.x, y2: point.y });
      }
      return;
    }
    if (!goPoseMode && !initialPoseMode && !pathMode && !createWaypointMode) {
      if (event.button === 0) {
        const clickPoint = getWorldPoint(event);
        const worldPerPixel = cameraDistance * 2 * Math.tan((75 * Math.PI / 180) / 2) / Math.max(mountRef.current?.clientHeight || 1, 1);
        const tolerance = Math.min(1.25, Math.max(0.22, worldPerPixel * 10));
        const hit = savedPositions
          .map((savedPosition) => ({ savedPosition, position: getSavedPositionInActionFrame(savedPosition) }))
          .filter(({ savedPosition, position }) => position && clickPoint
            && Math.abs(clickPoint.x - position.x) <= Math.max(tolerance, savedPosition.name.length * 0.045)
            && clickPoint.y >= position.y - 0.42 - tolerance
            && clickPoint.y <= position.y + 0.38 + tolerance)
          .sort((left, right) => Math.hypot(clickPoint.x - left.position.x, clickPoint.y - left.position.y)
            - Math.hypot(clickPoint.x - right.position.x, clickPoint.y - right.position.y))[0];
        if (hit) {
          event.preventDefault();
          goToSavedPosition(hit.savedPosition);
          return;
        }
      }
      userMovedCameraRef.current = true;
      startDrag(event);
      return;
    }
    event.preventDefault();
    if (pathMode || createWaypointMode) return;
    goalStartRef.current = getWorldPoint(event);
    if (goalStartRef.current) updateGoalMarker(goalStartRef.current, goalStartRef.current);
  };

  const handleCanvasMouseMove = (event) => {
    if (virtualWallMode && wallStartRef.current) {
      const point = getWorldPoint(event);
      if (point) setWallPreview({ x1: wallStartRef.current.x, y1: wallStartRef.current.y, x2: point.x, y2: point.y });
      return;
    }
    if (createWaypointMode) return;
    if ((goPoseMode || initialPoseMode) && goalStartRef.current) {
      const current = getWorldPoint(event);
      if (current) updateGoalMarker(goalStartRef.current, current);
      return;
    }
    updateDrag(event);
  };

  const handleCanvasMouseUp = (event) => {
    if (virtualWallMode && wallStartRef.current) {
      const start = wallStartRef.current;
      const end = getWorldPoint(event);
      wallStartRef.current = null;
      setWallPreview(null);
      if (!end || Math.hypot(end.x - start.x, end.y - start.y) < 0.1) {
        setGoalStatus("Drag at least 10 cm to create a virtual wall");
        return;
      }
      setVirtualWalls((walls) => [...walls, {
        id: `virtual-wall-${Date.now()}-${walls.length + 1}`,
        x1: start.x,
        y1: start.y,
        x2: end.x,
        y2: end.y,
        frameId: "map",
      }]);
      setGoalStatus("Virtual wall added to the Nav2 keepout mask");
      return;
    }
    if (createWaypointMode) {
      const point = getWorldPoint(event);
      if (point) {
        setPendingSavedPosition({ x: point.x, y: point.y, frameId: actionFrame });
        setCreateWaypointMode(false);
        setGoalStatus("Enter a name for this position");
      }
      return;
    }
    if (pathMode) {
      const point = getWorldPoint(event);
      if (point) setPathPoints((points) => [...points, { x: point.x, y: point.y }]);
      return;
    }
    if (initialPoseMode && goalStartRef.current) {
      const start = goalStartRef.current;
      const end = getWorldPoint(event);
      goalStartRef.current = null;
      if (!end || !ros?.isConnected) { setGoalStatus("ROS connection unavailable"); return; }
      const yaw = Math.atan2(end.y - start.y, end.x - start.x);
      const publisher = new ROSLIB.Topic({ ros, name: topics.initialPose, messageType: "geometry_msgs/msg/PoseWithCovarianceStamped" });
      publisher.publish(new ROSLIB.Message({ header: { stamp: { sec: 0, nanosec: 0 }, frame_id: actionFrame }, pose: { pose: { position: { x: start.x, y: start.y, z: 0 }, orientation: { x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) } }, covariance: Array(36).fill(0) } }));
      publisher.unadvertise();
      poseMarkerTargetRef.current = { x: start.x, y: start.y };
      if (odomData?.position && Math.hypot(odomData.position.x - start.x, odomData.position.y - start.y) <= 0.25) clearGoalMarker();
      setGoalStatus(`Initial pose published to ${topics.initialPose}`);
      setInitialPoseMode(false);
      return;
    }
    if (!goPoseMode || !goalStartRef.current) {
      endDrag();
      return;
    }

    const start = goalStartRef.current;
    const end = getWorldPoint(event);
    goalStartRef.current = null;
    if (!end) return;
    const yaw = Math.atan2(end.y - start.y, end.x - start.x);
    sendNavigationGoal(start, yaw, true);
  };

  const submitPath = () => {
    if (pathPoints.length < 2) { setGoalStatus("Draw at least two path points"); return; }
    if (!ros?.isConnected) { setGoalStatus("ROS connection unavailable"); return; }
    if (!ros.socket?.addEventListener) { setGoalStatus("ROS connection does not support action goals"); return; }
    const loopCount = Number(pathLoopCount);
    if (!infinitePathLoops && (pathLoopCount.trim() === "" || !Number.isInteger(loopCount) || loopCount < 1 || loopCount > 4294967295)) {
      setGoalStatus("Loop count must be an integer from 1 to 4294967295");
      return;
    }
    const poses = pathPoints.map((point, index) => {
      const next = pathPoints[index + 1] || point;
      const previous = pathPoints[index - 1] || point;
      const yaw = Math.atan2(next.y - previous.y, next.x - previous.x);
      return { header: { stamp: { sec: 0, nanosec: 0 }, frame_id: actionFrame }, pose: { position: { x: point.x, y: point.y, z: 0 }, orientation: { x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) } } };
    });
    const goalId = `funviz-path-${Date.now()}`;
    const actionName = "/follow_waypoints";
    if (pathActionMessageHandlerRef.current) {
      ros.socket.removeEventListener("message", pathActionMessageHandlerRef.current);
    }
    const handlePathActionMessage = (event) => {
      if (typeof event.data !== "string") return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.id !== goalId || message.action !== actionName) return;
      if (message.op === "action_feedback") {
        const waypoint = message.values?.current_waypoint;
        if (Number.isInteger(waypoint)) setGoalStatus(`Following waypoint ${waypoint + 1} of ${poses.length}`);
      } else if (message.op === "action_result") {
        ros.socket.removeEventListener("message", handlePathActionMessage);
        pathActionMessageHandlerRef.current = null;
        pathGoalRef.current = null;
        setActivePathGoal(null);
        setPathCancelRequested(false);
        if (message.status === 4) {
          setGoalStatus("Path completed");
          setSubmittedPath(null);
        } else if (message.status === 5) {
          setGoalStatus("Path stopped");
          setSubmittedPath(null);
        } else {
          setGoalStatus(`Path failed: ${message.values || "goal rejected"}`);
          setSubmittedPath(null);
        }
      }
    };
    pathActionMessageHandlerRef.current = handlePathActionMessage;
    pathGoalRef.current = { id: goalId, action: actionName };
    setActivePathGoal({ id: goalId, action: actionName });
    setPathCancelRequested(false);
    ros.socket.addEventListener("message", handlePathActionMessage);
    ros.callOnConnection({
      op: "send_action_goal",
      id: goalId,
      action: actionName,
      action_type: "nav2_msgs/action/FollowWaypoints",
      args: { poses, number_of_loops: infinitePathLoops ? 4294967295 : loopCount - 1 },
      feedback: true,
    });
    setGoalStatus(infinitePathLoops ? "Infinite path patrol started" : `Path with ${poses.length} waypoints submitted`);
    setSubmittedPath(pathPoints);
    setPathPoints([]);
    setPathMode(false);
  };

  const cancelPath = () => {
    const goal = pathGoalRef.current;
    if (!goal || !ros?.isConnected || pathCancelRequested) return;
    ros.callOnConnection({ op: "cancel_action_goal", id: goal.id, action: goal.action });
    setPathCancelRequested(true);
    setGoalStatus("Path stop requested");
  };

  const handleCanvasLeave = () => {
    if (wallStartRef.current) {
      wallStartRef.current = null;
      setWallPreview(null);
    }
    if (goalStartRef.current) {
      goalStartRef.current = null;
      if (goalMarkerRef.current && sceneRef.current) {
        clearGoalMarker();
      }
    }
    endDrag();
  };

  const handleWheelZoom = (event) => {
    setCameraDistance((distance) => THREE.MathUtils.clamp(
      distance * Math.exp(event.deltaY * 0.001),
      1.5,
      50
    ));
  };

  const handleTouchStart = (event) => {
    const touches = event.touches;
    userMovedCameraRef.current = true;
    if (touches.length === 1) {
      lastTouchPositionRef.current = {
        x: touches[0].clientX,
        y: touches[0].clientY,
      };
    } else if (touches.length === 2) {
      pinchDistanceRef.current = Math.hypot(
        touches[0].clientX - touches[1].clientX,
        touches[0].clientY - touches[1].clientY
      );
    } else if (touches.length >= 3) {
      lastPanCenterRef.current = getTouchCenter(touches);
    }
  };

  const handleTouchMove = (event) => {
    const touches = event.touches;
    if (touches.length === 1 && lastTouchPositionRef.current) {
      const current = { x: touches[0].clientX, y: touches[0].clientY };
      const deltaX = current.x - lastTouchPositionRef.current.x;
      setCameraRotation((rotation) => ({ z: rotation.z - deltaX * 0.01 }));
      lastTouchPositionRef.current = current;
    } else if (touches.length === 2) {
      const nextDistance = Math.hypot(
        touches[0].clientX - touches[1].clientX,
        touches[0].clientY - touches[1].clientY
      );
      if (pinchDistanceRef.current) {
        const zoomFactor = pinchDistanceRef.current / Math.max(nextDistance, 1);
        setCameraDistance((distance) => THREE.MathUtils.clamp(distance * zoomFactor, 1.5, 50));
      }
      pinchDistanceRef.current = nextDistance;
    } else if (touches.length >= 3) {
      const current = getTouchCenter(touches);
      if (lastPanCenterRef.current) {
        const deltaX = current.x - lastPanCenterRef.current.x;
        const deltaY = current.y - lastPanCenterRef.current.y;
        panByScreenDelta(deltaX, deltaY);
      }
      lastPanCenterRef.current = current;
    }
  };

  const handleTouchEnd = (event) => {
    pinchDistanceRef.current = null;
    lastTouchPositionRef.current = null;
    lastPanCenterRef.current = null;
    if (event.touches.length === 1) {
      lastTouchPositionRef.current = {
        x: event.touches[0].clientX,
        y: event.touches[0].clientY,
      };
    } else if (event.touches.length === 2) {
      pinchDistanceRef.current = Math.hypot(
        event.touches[0].clientX - event.touches[1].clientX,
        event.touches[0].clientY - event.touches[1].clientY
      );
    } else if (event.touches.length >= 3) {
      lastPanCenterRef.current = getTouchCenter(event.touches);
    }
  };

  const getTouchCenter = (touches) => {
    const center = Array.from(touches).reduce(
      (sum, touch) => ({ x: sum.x + touch.clientX, y: sum.y + touch.clientY }),
      { x: 0, y: 0 }
    );
    return { x: center.x / touches.length, y: center.y / touches.length };
  };

  const handleJoystickMove = ({ linear, angular }) => {
    console.log(`Linear: ${linear}, Angular: ${angular}`);
  };

  const handleJoystickEnd = () => {
    console.log("Joystick released");
  };

  const toggleNavigationPanel = () => {
    if (isMobileViewport) {
      setNavPanelOpen(true);
      setMobileDrawerOpen((open) => !open);
      return;
    }
    setNavPanelOpen((open) => !open);
  };

  const toggleBlocklyMode = () => {
    if (blocklyMode) {
      if (blocklyRunning) blocklyActionsRef.current?.stopProgram();
      setNavPanelWidth(panelWidthBeforeBlocklyRef.current);
    } else {
      panelWidthBeforeBlocklyRef.current = navPanelWidth;
      setNavPanelOpen(true);
      setNavPanelWidth(Math.min(460, Math.max(320, window.innerWidth * 0.38)));
    }
    setBlocklyMode((active) => !active);
  };

  return (
    <TFProvider
      ros={ros}
      sceneRef={sceneRef}
      cameraRef={cameraRef}
      fixedFrame={actionFrame}
      transformPose={transformPose}
      transformRevision={transformRevision}
      showTfFrames={showTfFrames}
    >
      <div
        className="App visualizer-shell"
        style={{
          "--nav-panel-width": `${navPanelOpen ? navPanelWidth : 0}px`,
          "--mobile-header-offset": navPanelOpen ? "126px" : "0px",
        }}
      >
        <header className="mobile-appbar">
          <button
            type="button"
            className="mobile-menu-button"
            aria-label={mobileDrawerOpen ? "Close navigation drawer" : "Open navigation drawer"}
            aria-expanded={mobileDrawerOpen}
            onClick={() => {
              setNavPanelOpen(true);
              setMobileDrawerOpen((open) => !open);
            }}
          >
            ☰
          </button>
          <div className="mobile-appbar-title">FunViz</div>
          <span className={`mobile-status-pill ${rosConnected ? "connected" : "disconnected"}`}>
            <i aria-hidden="true" />
            {rosConnected ? "CONNECTED" : "DISCONNECTED"}
          </span>
        </header>
        <header className="visualizer-header">
          <div className="map-tool-row">
              <div className="virtual-wall-tool-group">
                <button type="button" className={`go-pose-button virtual-wall-button${virtualWallMode ? " active" : ""}`} aria-pressed={virtualWallMode} onClick={startVirtualWallDrawing}>
                  <img className="pose-tool-icon" src={wallIconUrl} alt="" aria-hidden="true" />
                  <span className="virtual-wall-button-label">{virtualWallMode ? "Finish Wall" : "Virtual Wall"}</span>
                </button>
                <button type="button" className="virtual-wall-menu-toggle" aria-label="Manage virtual walls" aria-expanded={virtualWallMenuOpen} onClick={() => {
                  const open = !virtualWallMenuOpen;
                  setVirtualWallMenuOpen(open);
                  if (open) closeToolPanels("walls");
                }}>▾</button>
                {virtualWallMenuOpen && (
                  <div className="virtual-wall-popover">
                    <div className="position-menu-heading">
                      <strong>Virtual walls ({virtualWalls.length})</strong>
                      <button type="button" aria-label="Close virtual wall menu" onClick={() => setVirtualWallMenuOpen(false)}>×</button>
                    </div>
                    <small>Drag on the map to add a hard Nav2 keepout zone.</small>
                    {virtualWalls.length > 0 ? (
                      <div className="virtual-wall-list">
                        {virtualWalls.map((wall, index) => (
                          <div className="virtual-wall-row" key={wall.id}>
                            <span><i aria-hidden="true" />Wall {index + 1}</span>
                            <button type="button" className="delete-position-button" aria-label={`Delete wall ${index + 1}`} title={`Delete wall ${index + 1}`} onClick={() => deleteVirtualWall(wall.id)}>
                              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m3 3v7m6-7v7" /></svg>
                            </button>
                          </div>
                        ))}
                        <button type="button" className="clear-positions-button" onClick={clearVirtualWalls}>Clear all virtual walls</button>
                      </div>
                    ) : <small>No virtual walls yet.</small>}
                    <small className="virtual-wall-storage-note">Saved in <code>src/data/virtual_walls.json</code>.</small>
                    <small className="virtual-wall-nav2-note">The current Nav2 launch must load KeepoutFilter. Stop it, then restart with:</small>
                    <code className="virtual-wall-launch-command">TURTLEBOT3_MODEL=waffle ros2 launch turtlebot3_navigation2 navigation2.launch.py use_sim_time:=true params_file:=/home/zyme/ros_ws/funviz/src/funviz/nav2_virtual_walls.yaml</code>
                  </div>
                )}
              </div>
            <button type="button" className={`go-pose-button${initialPoseMode ? " active" : ""}`} aria-pressed={initialPoseMode} onClick={() => {
              closeToolPanels();
              setCreateWaypointMode(false);
              setInitialPoseMode((active) => !active);
              setGoPoseMode(false);
              setPathMode(false);
              setVirtualWallMode(false);
              wallStartRef.current = null;
              setWallPreview(null);
              setGoalStatus("Drag on the map to set initial position and heading");
            }}><img className="pose-tool-icon" src={initialPoseIconUrl} alt="" aria-hidden="true" />{initialPoseMode ? "Cancel start" : "Initial Pose"}</button>
            <div className="position-tool-group">
              <button type="button" className={`go-pose-button create-position-header-button${createWaypointMode ? " active" : ""}`} aria-pressed={createWaypointMode} aria-expanded={positionMenuOpen} onClick={() => {
                const open = !positionMenuOpen;
                closeToolPanels("positions");
                setPositionMenuOpen(open);
                setVirtualWallMode(false);
                setInitialPoseMode(false);
                setGoPoseMode(false);
                setPathMode(false);
                wallStartRef.current = null;
                setWallPreview(null);
                if (!open && createWaypointMode) {
                  setCreateWaypointMode(false);
                  setGoalStatus("Point creation cancelled");
                }
              }}>
                <img className="pose-tool-icon" src={positionMarkerIconUrl} alt="" aria-hidden="true" />
                {createWaypointMode ? "Placing Point" : "Create Point"}
              </button>
              {positionMenuOpen && (
                <div className="saved-position-popover position-menu-popover">
                  <div className="position-menu-heading">
                    <strong>Saved positions</strong>
                    <button type="button" aria-label="Close saved positions" onClick={() => setPositionMenuOpen(false)}>×</button>
                  </div>
                  <small className="saved-position-storage-note">Saved in <code>src/data/points.json</code>.</small>
                  <button type="button" className="add-saved-position-button" onClick={handleCreatePoint}>
                    <span className="add-position-plus" aria-hidden="true">{createWaypointMode ? "−" : "+"}</span>
                    {createWaypointMode ? "Cancel point placement" : "Add another point"}
                  </button>
                  {pendingSavedPosition && (
                    <form className="new-position-form" onSubmit={handleSavePosition}>
                      <label htmlFor="new-position-name">Name this position</label>
                      <input id="new-position-name" autoFocus maxLength={32} value={newPositionName} onChange={(event) => setNewPositionName(event.target.value)} placeholder="e.g. Charging station" />
                      <div className="new-position-actions">
                        <button type="submit" disabled={!newPositionName.trim()}>Save</button>
                        <button type="button" onClick={() => { setNewPositionName(""); setPendingSavedPosition(null); }}>Cancel</button>
                      </div>
                    </form>
                  )}
                  {savedPositions.length > 0 && (
                    <div className="saved-position-list" aria-label="Saved map positions">
                      {savedPositions.map((position) => (
                        <div className="saved-position-row" key={position.id}>
                          <button type="button" className="saved-position-go" onClick={() => goToSavedPosition(position)} title={`Navigate to ${position.name}`}>
                            <img src={positionMarkerIconUrl} alt="" aria-hidden="true" />
                            <span>Go {position.name}</span>
                          </button>
                          <button type="button" className="delete-position-button" aria-label={`Delete ${position.name}`} title={`Delete ${position.name}`} onClick={() => setSavedPositions((points) => points.filter((point) => point.id !== position.id))}>
                            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m3 3v7m6-7v7" /></svg>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {savedPositions.length > 0 && (
                    <button type="button" className="clear-positions-button" onClick={() => { setSavedPositions([]); setGoalStatus("All saved positions cleared"); }}>
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m3 3v7m6-7v7" /></svg>
                      Clear all waypoints
                    </button>
                  )}
                  {!pendingSavedPosition && savedPositions.length === 0 && <small>Use Add another point, then click the map to save a named location.</small>}
                </div>
              )}
            </div>
            <div className="path-tool-group">
              <button type="button" className={`go-pose-button${pathMode ? " active" : ""}`} aria-pressed={pathMode} onClick={() => {
                closeToolPanels("path");
                setVirtualWallMode(false);
                setCreateWaypointMode(false);
                wallStartRef.current = null;
                setWallPreview(null);
                setGoPoseMode(false);
                setInitialPoseMode(false);
                if (pathMode) {
                  setPathMode(false);
                  setGoalStatus("Path drawing finished");
                } else {
                  setSubmittedPath(null);
                  setPathPoints([]);
                  setPathMode(true);
                  setGoalStatus("Click map locations to add path waypoints");
                }
              }}><img className="pose-tool-icon monochrome-icon" src={require("./icons/path.svg").default} alt="" aria-hidden="true" />{pathMode ? "Finish path" : "Draw Path"}</button>
              {pathOptionsOpen && (pathPoints.length >= 2 || activePathGoal) && (
                <div className={`path-options-popover${activePathGoal ? " stop-path-panel" : ""}`}>
                  {!activePathGoal && (
                    <>
                      <label className="path-loop-field">
                        <span>Loop count</span>
                        <input type="number" min="1" max="4294967295" step="1" value={pathLoopCount} disabled={infinitePathLoops} onChange={(event) => setPathLoopCount(event.target.value)} aria-label="Path loop count" />
                      </label>
                      <label className="path-infinite-field">
                        <input type="checkbox" checked={infinitePathLoops} onChange={(event) => setInfinitePathLoops(event.target.checked)} />
                        <span>Infinite (until stopped)</span>
                      </label>
                      <small className="path-loop-help">1 = one trip; each extra loop repeats the full path.</small>
                    </>
                  )}
                  {activePathGoal ? (
                    <button type="button" className="go-pose-button stop-path-button" onClick={cancelPath} disabled={pathCancelRequested}>
                      {pathCancelRequested ? "Stopping..." : "Stop Path"}
                    </button>
                  ) : (
                    <button type="button" className="go-pose-button send-path-button" onClick={submitPath} title={`Send ${pathPoints.length} waypoints to the robot`}>
                      <img className="pose-tool-icon monochrome-icon" src={require("./icons/path.svg").default} alt="" aria-hidden="true" />
                      Send Path
                    </button>
                  )}
                </div>
              )}
            </div>
            <button
              type="button"
              className={`go-pose-button${goPoseMode ? " active" : ""}`}
              aria-pressed={goPoseMode}
              onClick={() => {
                closeToolPanels();
                setCreateWaypointMode(false);
                setInitialPoseMode(false);
                setPathMode(false);
                setVirtualWallMode(false);
                wallStartRef.current = null;
                setWallPreview(null);
                setPathPoints([]);
                setGoPoseMode((active) => {
                  const nextMode = !active;
                  setGoalStatus(nextMode ? "Drag on the map to set position and heading" : "Pose selection cancelled");
                  return nextMode;
                });
              }}
            >
              <span className="go-pose-icon" aria-hidden="true">&#10148;</span>
              {goPoseMode ? "Cancel pose" : "Go Pose"}
            </button>
            </div>
            <div className={`header-context ${rosConnected ? "connected" : "disconnected"}`}>
              <span className="header-badge">
                <span className="context-dot" aria-hidden="true" />
                <span>{rosConnected ? "CONNECTED" : "DISCONNECTED"}</span>
              </span>
              <span className="header-badge">
                <span>{mapData ? "MAP RECEIVING" : "WAITING FOR MAP"}</span>
              </span>
            </div>
        </header>
        <div
          className={`canvas-stage${goPoseMode || initialPoseMode || pathMode || createWaypointMode || virtualWallMode ? " pose-mode" : ""}`}
          data-camera-distance={cameraDistance}
          data-camera-rotation={cameraRotation.z}
          data-camera-x={cameraPosition.x}
          data-camera-y={cameraPosition.y}
          onMouseDown={handleCanvasMouseDown}
          onMouseMove={handleCanvasMouseMove}
          onMouseUp={handleCanvasMouseUp}
          onMouseLeave={handleCanvasLeave}
          onWheel={handleWheelZoom}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onContextMenu={(event) => event.preventDefault()}
        >
          {cameraPreviewOpen ? (
            <div
              className="camera-preview-panel"
              role="dialog"
              aria-label="Camera preview"
              onMouseDown={(event) => event.stopPropagation()}
              onTouchStart={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              {cameraImage ? (
                <img className="camera-preview-image" src={cameraImage} alt="Robot camera view" />
              ) : (
                <div className="camera-preview-placeholder">
                  <img className="camera-preview-icon" src={cameraIconUrl} alt="" aria-hidden="true" />
                  <span>Waiting for camera…</span>
                </div>
              )}
              <div className="camera-preview-topbar">
                <span className="camera-preview-title" title={topics.camera}>Camera</span>
                <button
                  type="button"
                  className="camera-preview-close"
                  aria-label="Close camera preview"
                  onClick={() => setCameraPreviewOpen(false)}
                >
                  ×
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="camera-preview-toggle"
              aria-label="Open camera preview"
              aria-expanded={false}
              title={`View camera (${topics.camera})`}
              onMouseDown={(event) => event.stopPropagation()}
              onTouchStart={(event) => event.stopPropagation()}
              onClick={(event) => { event.stopPropagation(); setCameraPreviewOpen(true); }}
            >
              <img className="camera-preview-icon" src={cameraIconUrl} alt="" aria-hidden="true" />
            </button>
          )}
          <div className="canvas-mount" ref={mountRef} />
        </div>
        <Logo3D />
        {goalStatus && (
          <div className="goal-feedback-layer">
            <div className="goal-feedback" role="status">{goalStatus}</div>
          </div>
        )}
        {mobileDrawerOpen && (
          <button
            type="button"
            className="mobile-drawer-backdrop"
            aria-label="Close navigation drawer"
            onClick={() => setMobileDrawerOpen(false)}
          />
        )}
        <NavPanel
          ros={ros}
          fixedFrame={fixedFrame}
          setFixedFrame={setFixedFrame}
          mapData={mapData}
          odomData={odomData}
          showTfFrames={showTfFrames}
          setShowTfFrames={setShowTfFrames}
          panelWidth={navPanelWidth}
          panelOpen={navPanelOpen}
          onPanelToggle={toggleNavigationPanel}
          onPanelResize={setNavPanelWidth}
          blocklyMode={blocklyMode}
          onBlocklyToggle={toggleBlocklyMode}
          blocklyActionsRef={blocklyActionsRef}
          blocklyRunning={blocklyRunning}
          onBlocklyRunningChange={setBlocklyRunning}
          mobileOpen={mobileDrawerOpen}
          isMobileViewport={isMobileViewport}
        />
        <VirtualJoystick
          ros={ros}
          velocityTopic={topics.velocity}
          onMove={handleJoystickMove}
          onEnd={handleJoystickEnd}
        />
      </div>
    </TFProvider>
  );
}

function App() {
  return (
    <Routes>
      <Route path="/" element={<Visualizer />} />
      <Route path="/programming" element={<ProgrammingSession />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default App;

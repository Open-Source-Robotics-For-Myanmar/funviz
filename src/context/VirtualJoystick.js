import React, { useEffect, useRef } from "react";
import nipplejs from "nipplejs";
import ROSLIB from "roslib";

const MAX_LINEAR_SPEED = 0.15; // m/s at full joystick deflection
const MAX_ANGULAR_SPEED = 0.5; // rad/s at full joystick deflection

const VirtualJoystick = ({ ros, velocityTopic = "/cmd_vel" }) => {
  const joystickRef = useRef();
  const cmdVelTopic = useRef(null);

  useEffect(() => {
    if (!ros) return undefined;

    const topic = new ROSLIB.Topic({
      ros,
      name: velocityTopic,
      // Jazzy TurtleBot3 Gazebo consumes TwistStamped. Do not infer the type
      // from getTopics(): rosbridge may report both types for this name.
      messageType: "geometry_msgs/msg/TwistStamped",
    });
    cmdVelTopic.current = topic;

    return () => {
      topic.unadvertise();
      if (cmdVelTopic.current === topic) cmdVelTopic.current = null;
    };
  }, [ros, velocityTopic]);

  useEffect(() => {
    const joystick = nipplejs.create({
      zone: joystickRef.current, // Attach to the container
      mode: "static",
      position: { right: "50px", bottom: "50px" }, // Position on screen
      color: "blue",
    });

    // Event listeners for joystick
    joystick.on("move", (evt, data) => {
      if (data.vector) {
        if (!cmdVelTopic.current) return;
        const linear = parseFloat((data.vector.y * MAX_LINEAR_SPEED).toFixed(2)); // Forward/Backward
        const angular = parseFloat((data.vector.x * MAX_ANGULAR_SPEED).toFixed(2)); // Left/Right
        const inverse_angular = -angular;

        // Create and publish the Twist message
        const twist = new ROSLIB.Message({
          linear: { x: linear, y: 0, z: 0 },
          angular: { x: 0, y: 0, z: inverse_angular },
        });
        cmdVelTopic.current.publish(new ROSLIB.Message({
          header: { stamp: { sec: 0, nanosec: 0 }, frame_id: "" },
          twist,
        }));
      }
    });

    joystick.on("end", () => {
      if (!cmdVelTopic.current) return;
      // Stop the robot by publishing zero velocity
      const twist = new ROSLIB.Message({
        linear: { x: 0, y: 0, z: 0 },
        angular: { x: 0, y: 0, z: 0 },
      });
      cmdVelTopic.current.publish(new ROSLIB.Message({
        header: { stamp: { sec: 0, nanosec: 0 }, frame_id: "" },
        twist,
      }));
    });

    return () => {
      joystick.destroy(); // Cleanup on unmount
    };
  }, []);

  return (
    <div
      ref={joystickRef}
      className="virtual-joystick"
      style={{
        position: "absolute",
        bottom: "40px",
        right: "40px",
        width: "100px",
        height: "100px",
        touchAction: "none",
        userSelect: "none",
      }}
    ></div>
  );
};

export default VirtualJoystick;

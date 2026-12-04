import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader";
import logoModelUrl from "../logo_3d/osrfm-logo.stl";

const Logo3D = () => {
  const hostRef = useRef(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1.2, 1.2, 1.2, -1.2, 0.1, 20);
    camera.position.set(0, 0, 8);
    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    host.appendChild(renderer.domElement);

    scene.add(new THREE.AmbientLight(0xffffff, 1.4));
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
    keyLight.position.set(-3, 4, 6);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0x8ed8ff, 1.1);
    fillLight.position.set(3, -2, 4);
    scene.add(fillLight);

    let logoMesh = null;
    let disposed = false;
    const loader = new STLLoader();
    loader.load(logoModelUrl, (geometry) => {
      if (disposed) {
        geometry.dispose();
        return;
      }
      geometry.computeBoundingBox();
      const bounds = geometry.boundingBox;
      const center = bounds.getCenter(new THREE.Vector3());
      const size = bounds.getSize(new THREE.Vector3());
      const largestDimension = Math.max(size.x, size.y, size.z) || 1;
      geometry.translate(-center.x, -center.y, -center.z);
      geometry.scale(1.65 / largestDimension, 1.65 / largestDimension, 1.65 / largestDimension);
      geometry.computeVertexNormals();

      const material = new THREE.MeshStandardMaterial({
        color: 0x3288ff,
        metalness: 0.42,
        roughness: 0.34,
        side: THREE.DoubleSide,
      });
      logoMesh = new THREE.Mesh(geometry, material);
      scene.add(logoMesh);
    }, undefined, (error) => {
      console.error("Could not load the 3D logo:", error);
    });

    const resize = () => {
      const width = host.clientWidth || 112;
      const height = host.clientHeight || 112;
      renderer.setSize(width, height, false);
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host);
    resize();

    let frameId;
    const clock = new THREE.Clock();
    const animate = () => {
      frameId = window.requestAnimationFrame(animate);
      if (logoMesh) logoMesh.rotation.y += clock.getDelta() * 0.7; // Pitch around the Y axis.
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
      if (logoMesh) {
        scene.remove(logoMesh);
        logoMesh.geometry.dispose();
        logoMesh.material.dispose();
      }
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return <div ref={hostRef} className="logo-3d-overlay" aria-hidden="true" />;
};

export default Logo3D;

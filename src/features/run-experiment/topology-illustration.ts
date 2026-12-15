import gpuIllustration from "../../assets/topology-nodes/gpu.png";
import switchIllustration from "../../assets/topology-nodes/switch.png";
import unknownIllustration from "../../assets/topology-nodes/unknown.png";

const topologyIllustrations = new Map([
  ["gpu", gpuIllustration],
  ["switch", switchIllustration],
]);

export function topologyIllustration(deviceType: unknown) {
  const key = typeof deviceType === "string" ? deviceType.trim().toLowerCase() : "";
  return topologyIllustrations.get(key) ?? unknownIllustration;
}

// Both canvases position links at the origin and device labels just below the hardware.
export const topologyIllustrationBounds = { x: -51, y: -33, width: 102, height: 49 };

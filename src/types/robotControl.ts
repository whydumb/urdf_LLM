export type JointInfo = {
  id: number;
  name: string;
  val: number; // 현재 각도 (rad)
  min: number; // 최소 한계
  max: number; // 최대 한계
};

export type SimState = "STOPPED" | "RUNNING" | "PAUSED";

// Iframe -> React로 보내는 메시지 타입
export type FromSimMessage = 
  | { type: "SYNC_STATE"; payload: { joints: Record<string, JointInfo>; time: number; fps: number } }
  | { type: "SCENE_LOADED"; }
  | { type: "ERROR"; error: string };

// React -> Iframe으로 보내는 메시지 타입
export type ToSimMessage =
  | { type: "CONTROL_JOINT"; jointName: string; value: number }
  | { type: "PAUSE_SIMULATION" }
  | { type: "RESUME_SIMULATION" }
  | { type: "RESET_POSE" }
  | { type: "GET_JOINT_INFO" };
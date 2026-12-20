// src/hooks/useLLMMotionDrive.ts
"use client";

import { useRef, useState, useCallback } from "react";
import { ReferenceMotion } from "@/utils/ReferenceMotion";
import type { VmdKeyframe } from "@/utils/VmdLoader";
import {
  MUJOCO_JOINT_ORDER,
  applyJointConstraints,
} from "@/constants/jointConfig";
import type { JointName } from "@/constants/jointConfig";

// ─── types ───
export interface LLMDriveConfig {
  apiKey: string;
  model?: string;
  kp?: number;
  kd?: number;
  fps?: number;
  driveFps?: number;
}

export interface DriveState {
  status: string;
  iteration: number;
  isRunning: boolean;
  lastKeyframeCount: number;
  failureCount: number;
}

// ─── LLM 응답 → VmdKeyframe[] 변환 ───
function parseKeyframesFromLLM(
  text: string,
): VmdKeyframe[] {
  // JSON 배열 추출 (코드 펜스 안에 있을 수도 있음)
  let jsonStr = text;

  // ```json ... ``` 또는 ``` ... ``` 제거
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenceMatch) {
    jsonStr = fenceMatch[1];
  }

  // [ ... ] 추출
  const arrayMatch = jsonStr.match(/\[[\s\S]*\]/);
  if (!arrayMatch) {
    throw new Error("LLM 응답에서 JSON 배열을 찾을 수 없습니다");
  }

  const raw: Array<{ frame: number; pose: Record<string, number> }> =
    JSON.parse(arrayMatch[0]);

  if (!Array.isArray(raw) || raw.length < 2) {
    throw new Error(`키프레임이 너무 적습니다: ${raw.length}개`);
  }

  // 제약 적용 + timeSec 계산
  return raw.map((k) => ({
    frame: k.frame,
    timeSec: k.frame / 30,
    pose: applyJointConstraints(k.pose) as Record<string, number>,
  }));
}

// ─── 단일 포즈 파싱 ───
export function parsePoseFromLLM(
  text: string,
): Record<JointName, number> {
  let jsonStr = text;
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenceMatch) jsonStr = fenceMatch[1];

  const objMatch = jsonStr.match(/\{[\s\S]*\}/);
  if (!objMatch) throw new Error("LLM 응답에서 JSON 객체를 찾을 수 없습니다");

  const raw: Record<string, number> = JSON.parse(objMatch[0]);
  return applyJointConstraints(raw);
}

// ─── Anthropic API 호출 ───
async function callAnthropic(
  apiKey: string,
  model: string,
  prompt: string,
  maxTokens: number = 4096,
): Promise<string> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      messages: [{ role: "user", content: prompt }],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Anthropic API error ${res.status}: ${errText}`);
  }

  const data = await res.json();
  const text = data?.content?.[0]?.text;
  if (!text) throw new Error("Anthropic API: 빈 응답");
  return text;
}

// ─── 메인 훅 ───
export function useLLMMotionDrive(
  sendToIframe: (msg: unknown) => void,
  getCurrentPose: () => Record<string, number> | null,
) {
  const runningRef = useRef(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const failureHistoryRef = useRef<string[]>([]);

  const [driveState, setDriveState] = useState<DriveState>({
    status: "idle",
    iteration: 0,
    isRunning: false,
    lastKeyframeCount: 0,
    failureCount: 0,
  });

  // ─── 60Hz drive 루프 (ReferenceMotion.sample 사용) ───
  const runDriveLoop = useCallback(
    (
      refMotion: ReferenceMotion,
      kp: number,
      kd: number,
    ): Promise<void> => {
      return new Promise((resolve) => {
        const startWall = performance.now();
        const duration = refMotion.durationSec();

        // 이전 루프 정리
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
        }

        intervalRef.current = setInterval(() => {
          // 중단 체크
          if (!runningRef.current) {
            if (intervalRef.current) clearInterval(intervalRef.current);
            intervalRef.current = null;
            resolve();
            return;
          }

          const elapsed = (performance.now() - startWall) / 1000;

          // 1사이클 완료
          if (elapsed >= duration) {
            if (intervalRef.current) clearInterval(intervalRef.current);
            intervalRef.current = null;
            resolve();
            return;
          }

          // sample → qRef → postMessage
          const { qRef } = refMotion.sample(elapsed);
          const targets: Record<string, number> = {};
          MUJOCO_JOINT_ORDER.forEach((name, i) => {
            targets[name] = qRef[i];
          });

          sendToIframe({
            type: "SET_JOINT_TARGETS_PD",
            enabled: true,
            targets,
            kp,
            kd,
          });
        }, 1000 / 60);
      });
    },
    [sendToIframe],
  );

  // ─── 연속 walk 루프 ───
  const startWalk = useCallback(
    async (config: LLMDriveConfig, task: string) => {
      const {
        apiKey,
        model = "claude-sonnet-4-20250514",
        kp = 200,
        kd = 20,
        fps = 30,
      } = config;

      runningRef.current = true;
      let iteration = 0;

      setDriveState((s) => ({ ...s, isRunning: true, status: "starting..." }));

      // 동적 import (번들 크기 최적화)
      const { buildMotorPrompt } = await import("@/utils/llmMotionPrompt");

      while (runningRef.current) {
        try {
          // 현재 포즈 읽기
          const currentPose = getCurrentPose();

          setDriveState((s) => ({
            ...s,
            iteration,
            status: `iteration ${iteration}: LLM 호출 중...`,
          }));

          // 1. LLM 호출
          const prompt = buildMotorPrompt(
            task,
            failureHistoryRef.current,
            currentPose,
          );
          const llmText = await callAnthropic(apiKey, model, prompt);

          // 중단 체크
          if (!runningRef.current) break;

          // 2. 키프레임 파싱
          const keyframes = parseKeyframesFromLLM(llmText);

          setDriveState((s) => ({
            ...s,
            lastKeyframeCount: keyframes.length,
            status: `iteration ${iteration}: ${keyframes.length}개 키프레임 재생 중...`,
          }));

          // 3. ReferenceMotion 생성
          const refMotion = new ReferenceMotion(
            [...MUJOCO_JOINT_ORDER],
            keyframes,
            fps,
            false, // loop=false — 1사이클 후 평가
          );

          // 4. 60Hz drive 실행
          await runDriveLoop(refMotion, kp, kd);

          // 중단 체크
          if (!runningRef.current) break;

          // 5. 사이클 완료 후 상태 평가
          const poseAfter = getCurrentPose();
          // TODO: torso height 기반 넘어짐 판정
          // 지금은 간이 판정: 모든 관절이 0에 가까우면 넘어진 것으로 추정
          const fell = false; // 나중에 구현

          if (fell) {
            failureHistoryRef.current.push(
              `iter${iteration}: FELL. ` +
                `keyframes=${keyframes.length}, ` +
                `duration=${refMotion.durationSec().toFixed(2)}s`,
            );
            if (failureHistoryRef.current.length > 10) {
              failureHistoryRef.current.shift();
            }

            setDriveState((s) => ({
              ...s,
              failureCount: s.failureCount + 1,
              status: `iteration ${iteration}: 넘어짐! 리셋 중...`,
            }));

            sendToIframe({ type: "RESET" });
            await new Promise((r) => setTimeout(r, 1000));
          } else {
            setDriveState((s) => ({
              ...s,
              status: `iteration ${iteration}: 완료. 다음 사이클...`,
            }));
          }

          // 다음 사이클 전 짧은 대기
          await new Promise((r) => setTimeout(r, 300));
          iteration++;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error("[LLM Walk]", err);

          failureHistoryRef.current.push(`iter${iteration}: ERROR: ${msg}`);
          if (failureHistoryRef.current.length > 10) {
            failureHistoryRef.current.shift();
          }

          setDriveState((s) => ({
            ...s,
            failureCount: s.failureCount + 1,
            status: `error: ${msg}`,
          }));

          await new Promise((r) => setTimeout(r, 2000));
          iteration++;
        }
      }

      setDriveState((s) => ({
        ...s,
        isRunning: false,
        status: "stopped",
      }));
    },
    [runDriveLoop, getCurrentPose, sendToIframe],
  );

  // ─── 단일 포즈 적용 ───
  const applyPose = useCallback(
    (pose: Record<string, number>, kp = 200, kd = 20) => {
      const constrained = applyJointConstraints(pose);
      sendToIframe({
        type: "SET_JOINT_TARGETS_PD",
        enabled: true,
        targets: constrained,
        kp,
        kd,
      });
    },
    [sendToIframe],
  );

  // ─── 정지 ───
  const stopWalk = useCallback(() => {
    runningRef.current = false;
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    sendToIframe({
      type: "SET_JOINT_TARGETS_PD",
      enabled: false,
      targets: {},
      kp: 0,
      kd: 0,
    });
    setDriveState((s) => ({
      ...s,
      isRunning: false,
      status: "stopped",
    }));
  }, [sendToIframe]);

  // ─── 히스토리 리셋 ───
  const resetHistory = useCallback(() => {
    failureHistoryRef.current = [];
    setDriveState((s) => ({
      ...s,
      failureCount: 0,
      iteration: 0,
      status: "history cleared",
    }));
  }, []);

  return {
    startWalk,
    stopWalk,
    applyPose,
    resetHistory,
    driveState,
    callAnthropic,
    parsePoseFromLLM,
  };
}
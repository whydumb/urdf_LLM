"use client";

import { useCallback, useRef } from "react";

export interface VisionFrame {
  dataUrl: string;      // base64 PNG
  width: number;
  height: number;
  timestamp: number;
}

export function useVisionCapture(
  iframeSelector: string = 'iframe[title="MuJoCo Viewer"]',
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const capture = useCallback((): VisionFrame | null => {
    try {
      const iframe = document.querySelector(iframeSelector) as HTMLIFrameElement | null;
      if (!iframe) return null;

      const rect = iframe.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return null;

      // canvas 재사용
      if (!canvasRef.current) {
        canvasRef.current = document.createElement("canvas");
      }
      const canvas = canvasRef.current;

      // 해상도 낮춰서 토큰 절약 (512px 기준)
      const scale = Math.min(1, 512 / Math.max(rect.width, rect.height));
      const w = Math.round(rect.width * scale);
      const h = Math.round(rect.height * scale);
      canvas.width = w;
      canvas.height = h;

      const ctx = canvas.getContext("2d");
      if (!ctx) return null;

      // iframe 내부 canvas 찾기 (MuJoCo는 <canvas>에 렌더링)
      let sourceCanvas: HTMLCanvasElement | null = null;
      try {
        sourceCanvas = iframe.contentDocument?.querySelector("canvas") ?? null;
      } catch {
        // cross-origin이면 접근 불가 → html2canvas fallback 필요
        // 같은 도메인이면 정상 작동
        return null;
      }

      if (!sourceCanvas) return null;

      ctx.drawImage(sourceCanvas, 0, 0, w, h);
      const dataUrl = canvas.toDataURL("image/png", 0.8);

      return {
        dataUrl,
        width: w,
        height: h,
        timestamp: Date.now(),
      };
    } catch (err) {
      console.error("[VisionCapture]", err);
      return null;
    }
  }, [iframeSelector]);

  return { capture };
}
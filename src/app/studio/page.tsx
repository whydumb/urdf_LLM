import type { Metadata } from "next";
import Studio from "./Studio";
import "./studio.css";

export const metadata: Metadata = {
  title: "Motion Studio · urdf_LLM",
  description: "3D 관절과 키프레임으로 휴머노이드 동작을 편집합니다.",
};
export default function Page() {
  return <Studio />;
}

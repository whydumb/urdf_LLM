# KickShift

[**3D 실험 시작하기**](https://kickshift.vercel.app/) · [**동작 136개 시뮬레이션**](https://kickshift.vercel.app/motions) · [오른발 패스 편집하기](https://kickshift.vercel.app/studio?soccer=touch-r) · [English](../README.md)

**공이 3cm 더 멀어지면 로봇은 패스를 놓칠까요?** DARwIn-OP의 오른발 짧은 패스를 기준으로 공을 115mm에서 145mm로 옮겼습니다. 기존 동작은 헛발질했고, 공 위치에 맞춰 발의 궤적을 바꾸자 공이 0.6초 동안 8.7cm 앞으로 굴러갔습니다.

[![같은 위치에서 두 패스를 비교하는 MuJoCo 시뮬레이션](kickshift.gif)](https://kickshift.vercel.app/)

## 직접 비교하기

1. **Short pass → Right → 145 mm**를 선택하세요. **Split** 화면에서 두 동작을 동시에 재생합니다.
2. **Side** 시점에서 **0.25×**로 속도를 낮추면 발과 공이 만나는 순간을 볼 수 있습니다. 공을 **115 mm**로 되돌리면 두 궤적이 일치합니다.
3. **Motion Studio**에서 선택한 킥의 115mm 기준 동작을 열고 관절 각도와 키프레임을 편집하세요. 수정한 동작은 브라우저에 별도로 저장되며 기록된 실험 결과는 유지됩니다.

## 실험 결과

짧은 패스, 강한 패스, 페인트 후 패스를 양발로 실험했습니다. 성공 기준은 동작 시작 0.6초 뒤 공이 앞으로 5cm 이상 이동하고 좌우 이동 거리가 3cm 이하인 것입니다. 로봇이 넘어지거나 신체 부위 간 겹침이 감지된 경우도 제외했습니다.

| MuJoCo 실험 | 기존 궤적 | 위치 보정 궤적 |
| --- | ---: | ---: |
| [공 위치 5개에서의 기본 실험](../public/agent-test/soccer-results.csv) | 26/30 | 30/30 |
| [위치 추정 오차와 좌우 편차를 포함한 실험](../public/agent-test/soccer-offsets.csv) | 40/48 | 48/48 |

각 조건을 한 번씩 실행해 얻은 시뮬레이션 결과입니다. 실물 로봇과 카메라 기반 위치 추정은 검증하지 않았습니다. [실험 방법과 재현 절차](../walk-lab/soccer/README.md)를 참고하세요.

[오프라인 3D 파일](https://github.com/whydumb/urdf_LLM/raw/refs/heads/main/public/agent-test/darwin-soccer.html)을 내려받아 WebGL 2 지원 브라우저에서 열면 기본 실험 60개를 다시 볼 수 있습니다.

## Motion Lab에서 동작 시뮬레이션하기

[YMCA](https://kickshift.vercel.app/motions?motion=doing_the_ymca_dance) · [마카레나](https://kickshift.vercel.app/motions?motion=dancing_the_macarena) · [두 손 흔들기](https://kickshift.vercel.app/motions?motion=waving_with_both_hands) · [걷다 서기](https://kickshift.vercel.app/motions?motion=walking_to_standing_idle)

[![Motion Lab에서 YMCA를 실행한 모습](motion-lab.png)](https://kickshift.vercel.app/motions)

1. 한글 동작명이나 영문 파일명으로 검색하고 동작을 누르세요. 기존에 DARwIn-OP용으로 변환한 동작 136개가 있습니다. 축구 6개는 [축구 실험실](https://kickshift.vercel.app/)에서 비교합니다.
2. **균형 보정**을 끄거나 50%, 100%로 바꾸면 브라우저에서 MuJoCo가 다시 계산합니다. 관절 PD 제어는 계속 동작합니다. 최대 기울기와 발 미끄러짐을 비교해 보세요.
3. 시점을 바꾸거나 재생 속도를 조절하세요. 전체 시간에는 준비 1초, 복귀 1초, 서 있기 1.5초가 포함됩니다. **링크 복사**로 동작과 보정 설정을 공유할 수 있습니다.
4. **동작 편집**을 누르면 선택한 원본이 Motion Studio에서 열립니다. 편집한 사본은 브라우저에 따로 저장됩니다. 물리 시뮬레이션은 원본을 사용합니다.

[로컬 Motion Lab](http://127.0.0.1:13685/motions)은 아래 개발 서버에서 열 수 있습니다. 브라우저에서 계산하므로 WebGL 2와 WebAssembly가 필요합니다.

## 로컬에서 Motion Studio 실행하기

![Unitree G1 손 흔들기 동작을 편집하는 화면](motion-studio.png)

Node.js 22와 WebGL 2 브라우저에서 확인했습니다. 편집기는 OpenAI API 키나 외부 계정 없이 동작합니다.

```bash
npm ci
npm run dev
```

- [Motion Studio](http://127.0.0.1:13685/studio)에서 G1의 손 흔들기 동작을 엽니다. 재생은 Space, 관절 선택은 로봇 부품 클릭, 각도 조절은 오른쪽 슬라이더 또는 숫자 입력입니다.
- 타임라인에서 시각을 고른 뒤 관절을 바꾸면 키프레임이 생성됩니다. 마름모를 드래그해 시각을 조정하세요. 선택한 키가 있을 때 **키프레임 추가**를 누르면 다음 구간에 같은 자세가 복제됩니다.
- 기본 동작은 첫 편집 시 별도 사본으로 보관됩니다. Ctrl/⌘+Z로 되돌리고 Shift를 함께 누르면 다시 실행합니다. 작업은 해당 브라우저와 주소에 저장됩니다. 다른 기기로 옮기거나 보관할 때 **내보내기 → 동작 JSON**을 사용하세요.
- **불러오기**에서 DARwIn-OP를 선택하면 [walk-lab](../walk-lab/README.md)의 기존 동작 136개와 축구 동작 6개를 검색하고 편집할 수 있습니다. 사용자 모델은 URDF 파일 한 개와 참조 메시를 함께 선택하거나 폴더를 드롭하세요. 로컬 모델은 다시 방문할 때 같은 파일을 다시 선택합니다.
- [기존 뷰어](http://127.0.0.1:13685/)에서는 기존 MJCF, URDF, USD 및 AI 관련 기능을 사용할 수 있습니다. 원래의 LLM 기능은 별도 환경 설정이 필요합니다.

## 구현 범위

| 모델 | 렌더링과 동작 |
| --- | --- |
| Unitree G1 | 저장소의 29자유도 MJCF, MuJoCo WASM 및 `mujocoUtils.js`를 이용한 순기구학. 예제 6개 |
| DARwIn-OP | 기본 URDF와 `public/agent-test/motions`의 관절 궤적을 이름으로 연결. 20개 관절 |
| 로컬 URDF | 기존 메시 로더 사용. revolute, continuous, prismatic 관절 편집. 고정 및 종속 관절은 직접 편집 대상에서 제외 |

편집기는 자세와 타이밍을 확인하는 용도입니다. 기본 모델의 높이를 지면에 맞추며, DARwIn의 동작은 저장된 관절값을 재생합니다. 자유 기저 이동, 물리 시뮬레이션의 접촉력, 균형, 토크 한계 또는 실제 로봇 구동을 검증하지 않습니다.

저장 형식 `urdf_LLM.motion/1`은 관절 이름과 순서, 시간(ms), 회전(rad), 직선 이동(m)을 기록합니다. JSON에 메시 자체는 포함되지 않습니다. 불러올 때 모델과 관절 순서, 각 프레임의 범위와 시간 순서를 확인합니다.

```bash
npx tsx --test tests/motion.test.ts tests/motion-lab.test.mjs tests/soccer.test.mjs
npx tsc --noEmit
npm run build
```

## Original viewer

It's a simple **Next.js** project, where rendering is supported by Three.js. We designed the viewer as a dispatch service making use of some great work by other open-source projects like:

- **[mujoco_wasm](https://github.com/zalo/mujoco_wasm)** - MuJoCo physics engine in the browser via WebAssembly
- **[usd-viewer](https://github.com/needle-tools/usd-viewer)** - OpenUSD viewer with rich USDStage support
- **[urdf-loaders](https://github.com/gkjohnson/urdf-loaders/)** - Robust URDF loading for Three.js

### Installation

Here we use **bun** but you can also use **npm** or **yarn**

1. **Clone the repository**
2. **Install dependencies** `bun install`
3. **Start the development server** `bun run dev`
4. **Open your browser** at `http://127.0.0.1:13685`

## ⚠️ Disclaimer

**Work in Progress**: Mechaverse is in active development. We appreciate your support and feedback to improve the quality of the simulators and identify any errors.

- **USD Display Issues**: USD files may not display properly on some mobile devices (tested on Safari and Chrome)
- **Performance**: Complex models may experience performance issues on lower-end devices
- **Browser Compatibility**: Some features may not work in older browsers

---

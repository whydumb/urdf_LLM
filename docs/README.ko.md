# urdf_LLM · Motion Studio

브라우저에서 로봇 관절을 조정하고 키프레임으로 동작을 만듭니다. 기존 뷰어의 **Motion Studio** 버튼이나 `/studio`에서 시작하세요.

![Unitree G1 손 흔들기 동작을 편집하는 화면](motion-studio.png)

## DARwIn-OP Soccer Lab

[3D 실험 열기](http://127.0.0.1:13685/agent-test/darwin-soccer.html) · [동작 편집](http://127.0.0.1:13685/studio?soccer=drive-r) · [English experiment notes](../walk-lab/soccer/README.md)

![DARwIn-OP passing experiment](darwin-soccer.jpg)

DARwIn-OP로 짧은 패스, 강한 패스, 페인트 후 패스를 좌우로 시도합니다. **Short pass → Right → 145**에서 **Fixed**와 **Adjusted** 막대를 번갈아 눌러 보세요. 같은 공 위치에서 기준 궤적은 공을 놓치고, 위치를 반영한 궤적은 공을 0.6초 동안 8.7cm 전진시킵니다.

- `public/agent-test/darwin-soccer.html` 한 파일을 복사하면 WebGL 2 지원 브라우저에서 서버 없이 열립니다. 60개 물리 시뮬레이션을 기록한 화면입니다.
- 로컬 서버에서 **Motion Studio**를 누르면 해당 동작의 기준 관절값을 편집합니다. 변경한 관절값은 녹화된 실험 결과에 반영되지 않습니다.
- [기본 실험 CSV](../public/agent-test/soccer-results.csv) · [위치 오차 실험 CSV](../public/agent-test/soccer-offsets.csv). 실물 로봇은 검증하지 않았습니다.

## 바로 실행하기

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
npx tsx --test tests/motion.test.ts tests/soccer.test.mjs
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

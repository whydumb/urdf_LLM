export class Joint {
  constructor(simulation, model, jointId) {
    this.simulation = simulation; // 물리 엔진 인스턴스 (메모리 접근용)
    this.model = model;           // 모델 데이터 (이름, 제한값 확인용)
    this.id = jointId;            // MuJoCo 상의 Joint ID

    // 1. 이름 가져오기 (WASM 메모리에서 스트링 변환 필요할 수 있음, 여기선 가칭)
    // this.name = ... 

    // 2. 이 관절이 qpos 배열에서 시작하는 인덱스 찾기
    this.qposIndex = model.jnt_qposadr[jointId];
    
    // 3. 제어(ctrl) 인덱스 찾기 (Actuator가 연결된 경우)
    // MuJoCo는 Joint와 Actuator가 분리되어 있어서 매핑이 필요합니다.
    this.ctrlIndex = -1; 
    // (Actuator 매핑 로직은 별도로 필요하지만, 일단 변수만 선언)
    
    // 4. 관절 제한 (Limits)
    this.limits = {
      min: model.jnt_range[2 * jointId],
      max: model.jnt_range[2 * jointId + 1]
    };
  }

  // ★ 핵심: 현재 각도 가져오기 (Getter)
  // 변수에 저장된 걸 읽는 게 아니라, 물리 엔진 메모리를 직접 읽습니다.
  get angle() {
    return this.simulation.qpos[this.qposIndex];
  }

  // ★ 핵심: 각도 강제 설정 (Setter - 텔레포트)
  // 물리 법칙 무시하고 강제로 꺾을 때 (예: 초기화, 드래그)
  set angle(value) {
    // 제한 범위 체크 (선택 사항)
    // value = Math.max(this.limits.min, Math.min(this.limits.max, value));
    
    this.simulation.qpos[this.qposIndex] = value;
  }

  // 모터로 힘을 줘서 움직일 때 (Torque/Position Control)
  setControl(value) {
    if (this.ctrlIndex !== -1) {
      this.simulation.ctrl[this.ctrlIndex] = value;
    } else {
      console.warn(`Joint ${this.id} has no actuator attached!`);
    }
  }
}
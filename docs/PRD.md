# Product Requirements Document (PRD): CloudProctor (AI 기반 실시간 감독 시스템)

## 1. 개요 (Introduction & Vision)
* **목표:** 복잡한 서버 구축 없이 Cloudflare 엣지 네트워크와 클라이언트 기기의 자원만을 활용하여, 초저지연·초저비용의 온라인 교육 감독 및 출석 검증 시스템을 구축한다.
* **타겟 사용자:** 비대면 온라인 시험 및 교육을 진행하는 교육 기관, 기업 HR 부서.
* **성공 지표 (Success Metrics):** * 동시 접속자 10,000명 기준 지연 시간(Latency) 50ms 이하 유지.
  * 서버리스 구조를 통한 기존 클라우드 비용 대비 70% 절감.
  * 얼굴 인식 및 본인 인증 정확도(Confidence Score) 98% 이상.

## 2. 시스템 아키텍처 (System Architecture)
전체 스택은 Cloudflare 네이티브 서비스로 구성됩니다.
| 계층 | 사용 기술 | 주요 역할 |
| :--- | :--- | :--- |
| **Frontend** | React.js / Cloudflare Pages | 사용자 UI 제공 및 MediaPipe 구동 |
| **Media Stream** | Cloudflare RealtimeKit | WebRTC 기반 초저지연 화상 스트리밍 처리 |
| **Edge AI (Client)**| MediaPipe JS (Face Mesh) | 브라우저 내 시선 추적, 집중도 감지 (서버 부하 제로) |
| **Backend API** | Cloudflare Workers | 데이터 라우팅, 인증 및 API 엔드포인트 제공 |
| **Edge AI (Server)**| Workers AI (ResNet) | 캡처된 이미지의 얼굴 특징 벡터(Embedding) 추출 |
| **Database** | D1 (SQL) & Vectorize | 사용자 정보/출석 로그 저장 (D1), 벡터 임베딩 저장 및 유사도 검색 (Vectorize) |
| **Storage** | Cloudflare R2 | 부정행위 적발 시 스냅샷 증거 보관 |

## 3. 핵심 기능 요구사항 (Functional Requirements)

### 3.1. 본인 인증 (Face Authentication)
* **흐름:** 사용자가 웹캠을 켜면 초기 프레임을 캡처하여 Workers API로 전송.
* **AI 로직:** Workers AI가 특징을 추출하고, Vectorize에 저장된 등록 학생의 벡터값과 코사인 유사도(Cosine Similarity)를 비교하여 90% 이상 일치 시 통과.

### 3.2. 집중도 및 부정행위 감지 (Edge AI Proctoring)
* **흐름:** 프론트엔드에서 MediaPipe를 구동해 초당 15프레임씩 사용자 모니터링.
* **규칙 정의:**
  * **자리 이탈:** 화면 내 얼굴 랜드마크가 5초 이상 감지되지 않음.
  * **시선 이탈:** Head Pose 롤/피치/요(Roll/Pitch/Yaw) 각도가 모니터 범위를 10초 이상 벗어남.
* **처리:** 위반 발생 시 해당 프레임을 R2에 업로드하고, D1 데이터베이스에 위반 로그(Timestamp, UserID, 위반 종류) 기록.

### 3.3. 실시간 대시보드 (Admin Dashboard)
* **흐름:** 관리자는 전체 학생의 상태(Focus / Distracted / Absent)를 실시간 뷰로 확인.
* **구현:** Cloudflare RealtimeKit의 데이터 채널을 활용해 상태 변경 이벤트를 실시간 브로드캐스팅.

## 4. 보안 및 제약 사항 (Constraints)
* 모든 화상 스트리밍과 데이터 통신은 HTTPS 기반으로 이루어져야 함.
* 생체 데이터(얼굴 사진 원본)는 학습 및 벡터화 후 즉시 파기하며, Vectorize에는 해시화된 벡터값만 보관.
* 브라우저 호환성: WebRTC 및 WebGL을 지원하는 Chrome, Safari, Edge 최신 버전.
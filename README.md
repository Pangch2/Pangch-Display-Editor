### 우리가게정상영업합니다(아마도?)
리드미 업데아트 언제하지 아아아아ㅏ아
---

## Pangch-Display-Editor

**Pangch-Display-Editor**는 Minecraft `display` 엔티티 기반 모델링 및 애니메이션 작업을 위한 도구입니다.

---

## 프로젝트 스크립트

| 명령어            | 설명          |
| -------------- | ----------- |
| `npm install`  | 프로젝트 의존성 설치 |
| `npm run dev`  | 개발 환경 실행    |
| `npm run dist` | 프로젝트 빌드     |

### 구글 드라이브 설정

구글 드라이브 로그인에는 OAuth 클라이언트 파일이 필요합니다. 없으면 로그인할 때 안내가 나오고 나머지 기능은 그대로 동작합니다.

1. [Google Cloud Console](https://console.cloud.google.com/)에서 프로젝트를 만들고 **Google Drive API**를 사용 설정합니다.
2. OAuth 동의 화면을 **외부**로 만들고 범위에 `.../auth/drive.file`을 추가한 뒤 **프로덕션으로 게시**합니다. 테스트 상태에서는 등록한 테스트 사용자만 로그인할 수 있고 7일마다 다시 로그인해야 합니다.
3. 사용자 인증 정보에서 **데스크톱 앱** OAuth 클라이언트를 만들고 JSON을 내려받아 `hardcoded/google-oauth.json`으로 저장합니다. 이 파일은 git에는 올라가지 않고 빌드에는 포함됩니다.

---

## 현재 구현된 기능

### 프로젝트 관리

* 프로젝트 불러오기
* 프로젝트 병합 (merge)

### Display 기능

* display 인스턴싱
* block_display
* item_display
* player_head

---

## 조작키 안내

### Gizmo 조작

* `T` — 이동 (Translate)
* `R` — 회전 (Rotate)
* `S` — 스케일 (Scale)

### 세부 조작 기능

* `Z` — Pivot Mode 변경 (origin / center)
* `X` — TransformControls Space 변경 (world / local)
  ※ scale gizmo도 world space 지원
* `V` — 객체 스케일의 Shear 제거
* `B` — Blockbench 스케일 모드 토글

### 피벗(Pivot) 관련

* `Alt` + 이동(Translate) — 커스텀 피벗 생성
* `Ctrl` + `Alt` — 커스텀 피벗 초기화

### 선택 / 그룹 관리

* `G` — 그룹 생성 / 그룹 해제
* `Ctrl` + `G` — 선택한 그룹 해제
* `Ctrl` + `A` — 전체 선택
* `Ctrl` + `Shift` + `A` — 그룹을 제외한 모든 오브젝트 선택
* `Ctrl` + 클릭 — 그룹을 무시하고 오브젝트 선택

### 오브젝트 편집

* `D` — 선택한 오브젝트 복사
* `Del` / `Backspace` — 선택한 오브젝트 삭제
